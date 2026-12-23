import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Contact, Message } from '../../../shared/types'
import {
  buildGroupReportInput,
  getSummaryDateRange,
  GROUP_REPORT_JSON_REPAIR_SYSTEM_PROMPT,
  GROUP_REPORT_SYSTEM_PROMPT,
  isInternalName,
  parseGroupDailyReport,
  SUMMARY_TYPE_OPTIONS,
  SummaryDateRange,
  SummaryMessageType
} from '../utils/group-report'
import type { GroupDailyReport, GroupReportMetadata } from '../../../shared/group-report'
import type {
  ReportImageInsightSummary,
  ReportPreparationProgress
} from '../utils/group-report-facts'
import {
  decodeExternalReportTemplateId,
  type ReportTemplateRequestId,
  type ReportTemplateSelectionId,
  type SelectableReportTemplateId
} from '../../../shared/report-templates'
import {
  createDefaultReportGenerationConfig,
  normalizeReportGenerationConfig,
  type ReportDigestMeta,
  type ReportDocumentV2,
  type ReportEngineProgressEvent,
  type ReportGenerationConfig,
  type ReportPreset,
  type ReportProtocolVersion,
  type ReportUserConfigStoreData
} from '../../../shared/report-v2'
import {
  transcribeVoiceMessages as transcribeReportVoiceMessages,
  type VoiceTranscriptionProgress
} from '../utils/voice-message-reference'
import type { VoiceModelStatus } from '../../../shared/voice-recognition'
import { resolveMemberName } from '../../../shared/member-names'
import type { ReportModelChoice } from '../../../shared/ai-provider'

export type { VoiceTranscriptionProgress } from '../utils/voice-message-reference'

const REPORT_STEP_TIMEOUT_MS = 90_000
const REPORT_MODEL_TIMEOUT_BUFFER_MS = 10_000

export type ReportGenerationPhase =
  | 'idle'
  | 'loadingMessages'
  | 'transcribingVoice'
  | 'preparingInput'
  | 'awaitingImageDecision'
  | 'requestingModel'
  | 'exportingReport'
  | 'success'
  | 'error'

export interface AiModelConfig {
  providerId?: string
  providerName: string
  model: string
  modelName: string
  configured: boolean
  status: 'untested' | 'connected' | 'error'
  timeoutMs?: number
}

export type ReportMemberNamePreference = 'groupNickname' | 'wechatNickname' | 'remark'

export interface ReportPaths {
  htmlPath: string
  pngPath: string
}

export interface ReportGenerationResult {
  imageDataUrl: string
  paths: ReportPaths
}

export interface ReportGenerationLog {
  label: string
  startedAt: string
  endedAt: string
  duration: number
}

export interface ReportGenerationMetadata {
  durationMs?: number
  modelName?: string
  tokenUsage?: {
    input?: number
    output?: number
    total?: number
    estimated?: boolean
  }
  generationLogs: ReportGenerationLog[]
}

interface UseGroupReportGenerationArgs {
  sourceContact: Contact | null
  summaryDateRange: SummaryDateRange
  summaryMessageTypes: SummaryMessageType[]
  modelConfig: AiModelConfig
  visionModelConfig?: ReportModelChoice
}

interface PreparedReportContext {
  sessionId: string
  input: Awaited<ReturnType<typeof buildGroupReportInput>>
  startedAt: number
  logs: ReportGenerationLog[]
}

export interface ReportTaskStep {
  id: Exclude<ReportGenerationPhase, 'idle' | 'success' | 'error'>
  label: string
}

export const REPORT_TASK_STEPS: ReportTaskStep[] = [
  { id: 'loadingMessages', label: '读取并筛选聊天记录' },
  { id: 'transcribingVoice', label: '转写语音消息' },
  { id: 'preparingInput', label: '整理日报输入' },
  { id: 'requestingModel', label: '调用模型生成内容' },
  { id: 'exportingReport', label: '导出 HTML 与 PNG' }
]

export interface RangeMessageState {
  status: 'idle' | 'loading' | 'success' | 'error'
  error: string
}

const EMPTY_IMAGE_INSIGHT_SUMMARY: ReportImageInsightSummary = {
  total: 0,
  succeeded: 0,
  failed: 0,
  items: [],
  failures: []
}

const createStepLog = (label: string, startedAt: Date, endedAt: Date): ReportGenerationLog => ({
  label,
  startedAt: startedAt.toISOString(),
  endedAt: endedAt.toISOString(),
  duration: endedAt.getTime() - startedAt.getTime()
})

const withTimeout = async <T>(
  promise: Promise<T>,
  label: string,
  timeoutMs = REPORT_STEP_TIMEOUT_MS
): Promise<T> => {
  let timer: number | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new Error(`${label} 超时`)), timeoutMs)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    if (timer) window.clearTimeout(timer)
  }
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const writeReportLog = (
  level: 'info' | 'warn' | 'error',
  message: string,
  details?: Record<string, unknown>
): void => {
  void window.api
    .writeAppLog({ level, scope: 'group-report', message, details })
    .catch(() => undefined)
}

const jsonErrorContext = (raw: string, error: unknown): Record<string, unknown> => {
  const message = errorMessage(error)
  const position = Number(/\bposition\s+(\d+)/i.exec(message)?.[1])
  const safePosition = Number.isFinite(position) ? Math.max(0, Math.min(raw.length, position)) : 0
  return {
    error: message,
    outputLength: raw.length,
    position: Number.isFinite(position) ? position : undefined,
    context:
      raw.length && Number.isFinite(position)
        ? raw.slice(Math.max(0, safePosition - 300), Math.min(raw.length, safePosition + 300))
        : raw.slice(0, 600)
  }
}

const isGroupContact = (contact: Contact | null): boolean =>
  Boolean(contact?.type === 'group' || contact?.m_nsUsrName?.endsWith('@chatroom'))

const selectedMessageTypeSet = (types: SummaryMessageType[]): Set<string> =>
  new Set(
    SUMMARY_TYPE_OPTIONS.filter((option) => types.includes(option.value)).flatMap(
      (option) => option.messageTypes
    )
  )

const estimateTokenCount = (length: number): number => Math.max(1, Math.ceil(length / 1.6))

const estimateTokenUsage = (
  inputMessages: { role: string; content: string }[],
  output: string
): NonNullable<ReportGenerationMetadata['tokenUsage']> => {
  const inputLength = inputMessages.reduce((total, message) => total + message.content.length, 0)
  const outputLength = output.replace(/\s+/g, '').length
  const input = estimateTokenCount(inputLength)
  const outputCount = estimateTokenCount(outputLength)
  return {
    input,
    output: outputCount,
    total: input + outputCount,
    estimated: true
  }
}

const mergeTokenUsage = (
  first: NonNullable<ReportGenerationMetadata['tokenUsage']>,
  second: NonNullable<ReportGenerationMetadata['tokenUsage']>
): NonNullable<ReportGenerationMetadata['tokenUsage']> => ({
  input: (first.input || 0) + (second.input || 0),
  output: (first.output || 0) + (second.output || 0),
  total: (first.total || 0) + (second.total || 0),
  estimated: Boolean(first.estimated || second.estimated)
})

const applyGroupMemberNames = async (
  contact: Contact,
  messages: Message[],
  preference: ReportMemberNamePreference
): Promise<Message[]> => {
  let memberMap = new Map<
    string,
    {
      nickname: string
      groupNickname: string
      wechatNickname: string
      remark: string
      avatar: string
    }
  >()
  try {
    const snapshot = await withTimeout(window.api.getGroupSnapshot(contact.md5), '读取群成员')
    memberMap = new Map(
      (snapshot?.members || []).map((member) => [
        member.wxid,
        {
          nickname: member.nickname || member.wxid,
          groupNickname: member.groupNickname || '',
          wechatNickname: member.wechatNickname || '',
          remark: member.remark || '',
          avatar: member.avatar || ''
        }
      ])
    )
  } catch (error) {
    console.warn('[GroupReport] member snapshot failed:', error)
  }

  if (!memberMap.size) return messages
  return messages.map((message) => {
    const senderId = String(message.senderId || message.name || '')
    const member = memberMap.get(senderId)
    if (!member) return message
    const name = resolveMemberName({ ...member, wxid: senderId }, preference)
    return {
      ...message,
      name: !isInternalName(name) ? name : preference === 'remark' ? message.name : '',
      img: message.img || member.avatar
    }
  })
}

export function useGroupReportGeneration({
  sourceContact,
  summaryDateRange,
  summaryMessageTypes,
  modelConfig,
  visionModelConfig
}: UseGroupReportGenerationArgs): {
  phase: ReportGenerationPhase
  error: string
  rangeMessages: Message[]
  reportMessages: Message[]
  messageTypeCounts: Record<SummaryMessageType, number>
  rangeState: RangeMessageState
  voiceTranscriptionProgress: VoiceTranscriptionProgress | null
  preparationProgress: ReportPreparationProgress | null
  imageInsightSummary: ReportImageInsightSummary
  generatedImage: string | null
  reportPaths: ReportPaths | null
  reportSnapshot: GroupDailyReport | null
  reportMetadata: GroupReportMetadata | null
  generationMetadata: ReportGenerationMetadata
  isGenerating: boolean
  generate: () => Promise<void>
  retry: (modelOverride?: AiModelConfig) => Promise<void>
  continueAfterImageFailures: () => Promise<void>
  cancelAfterImageFailures: () => void
  canRetryModelStep: boolean
  failedAt: string
  resetGenerationStatus: () => void
  clearError: () => void
  closeResult: () => void
  copyImage: () => Promise<{ success: boolean; error?: string }>
  revealReport: () => Promise<{ success: boolean; error?: string }>
  templateId: ReportTemplateSelectionId
  setTemplateId: (value: ReportTemplateSelectionId) => void
  memberNamePreference: ReportMemberNamePreference
  setMemberNamePreference: (value: ReportMemberNamePreference) => void
  reportTimeoutSeconds: number
  setReportTimeoutSeconds: (value: number) => void
  protocolVersion: ReportProtocolVersion
  setProtocolVersion: (version: ReportProtocolVersion) => void
  reportConfig: ReportGenerationConfig
  updateReportConfig: (patch: Partial<ReportGenerationConfig>) => void
  reportPresets: ReportPreset[]
  boundPresetId?: string
  saveReportPreset: (name: string) => Promise<void>
  applyReportPreset: (preset: ReportPreset) => void
  deleteReportPreset: (presetId: string) => Promise<void>
  bindConfigToCurrentGroup: () => Promise<void>
  documentV2: ReportDocumentV2 | null
  digestMeta: ReportDigestMeta | null
} {
  const [phase, setPhase] = useState<ReportGenerationPhase>('idle')
  const [error, setError] = useState('')
  const [rangeMessages, setRangeMessages] = useState<Message[]>([])
  const [rangeState, setRangeState] = useState<RangeMessageState>({ status: 'idle', error: '' })
  const [voiceTranscriptionProgress, setVoiceTranscriptionProgress] =
    useState<VoiceTranscriptionProgress | null>(null)
  const [preparationProgress, setPreparationProgress] = useState<ReportPreparationProgress | null>(
    null
  )
  const [imageInsightSummary, setImageInsightSummary] = useState<ReportImageInsightSummary>(
    EMPTY_IMAGE_INSIGHT_SUMMARY
  )
  const [failedAt, setFailedAt] = useState('')
  const [generatedImage, setGeneratedImage] = useState<string | null>(null)
  const [reportPaths, setReportPaths] = useState<ReportPaths | null>(null)
  const [reportSnapshot, setReportSnapshot] = useState<GroupDailyReport | null>(null)
  const [reportMetadata, setReportMetadata] = useState<GroupReportMetadata | null>(null)
  const [documentV2, setDocumentV2] = useState<ReportDocumentV2 | null>(null)
  const [digestMeta, setDigestMeta] = useState<ReportDigestMeta | null>(null)
  const [protocolVersion, setProtocolVersion] = useState<ReportProtocolVersion>(2)
  const [reportConfig, setReportConfig] = useState<ReportGenerationConfig>(() =>
    createDefaultReportGenerationConfig('general')
  )
  const [configStoreData, setConfigStoreData] = useState<ReportUserConfigStoreData | null>(null)
  const [templateId, setTemplateIdState] = useState<ReportTemplateSelectionId>('v1')
  const [memberNamePreference, setMemberNamePreferenceState] = useState<ReportMemberNamePreference>(
    () => {
      const saved = localStorage.getItem('group_report_member_name_preference')
      return saved === 'wechatNickname' || saved === 'remark' ? saved : 'groupNickname'
    }
  )
  const [reportTimeoutSeconds, setReportTimeoutSecondsState] = useState<number>(() => {
    const saved = Number(localStorage.getItem('group_report_timeout_seconds'))
    return Number.isFinite(saved) && saved >= 30 ? saved : 300
  })
  const [generationMetadata, setGenerationMetadata] = useState<ReportGenerationMetadata>({
    generationLogs: []
  })
  const rangeRequestIdRef = useRef(0)
  const preparedContextRef = useRef<PreparedReportContext | null>(null)
  const activeRunIdRef = useRef<string | null>(null)

  const setMemberNamePreference = useCallback((value: ReportMemberNamePreference): void => {
    localStorage.setItem('group_report_member_name_preference', value)
    setMemberNamePreferenceState(value)
  }, [])
  const setTemplateId = useCallback((value: ReportTemplateSelectionId): void => {
    setTemplateIdState(value)
  }, [])
  const setReportTimeoutSeconds = useCallback((value: number): void => {
    const normalized = Math.max(30, Math.min(1800, Math.round(Number(value) || 300)))
    localStorage.setItem('group_report_timeout_seconds', String(normalized))
    setReportTimeoutSecondsState(normalized)
  }, [])

  // 启动时加载持久化日报配置与预设列表。
  useEffect(() => {
    if (typeof window === 'undefined' || !window.api?.getReportConfigStore) return
    let active = true
    void window.api
      .getReportConfigStore()
      .then((res) => {
        if (!active || !res.success || !res.data) return
        setConfigStoreData(res.data)
        setReportConfig(normalizeReportGenerationConfig(res.data.lastUsed))
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])

  // 切换群聊时自动套用该群已绑定的生成配置或预设。
  const currentGroupKey = sourceContact?.m_nsUsrName || sourceContact?.md5 || ''
  useEffect(() => {
    if (!configStoreData || !currentGroupKey) return
    const binding = configStoreData.groupBindings[currentGroupKey]
    if (!binding) return
    if (binding.presetId) {
      const preset = configStoreData.presets.find((item) => item.id === binding.presetId)
      if (preset) {
        setReportConfig(normalizeReportGenerationConfig(preset.config))
        return
      }
    }
    if (binding.config) {
      setReportConfig(normalizeReportGenerationConfig(binding.config))
    }
  }, [configStoreData, currentGroupKey])

  const updateReportConfig = useCallback((patch: Partial<ReportGenerationConfig>): void => {
    setReportConfig((prev) => {
      const next = normalizeReportGenerationConfig({
        ...prev,
        ...patch,
        mediaAnalysis: patch.mediaAnalysis
          ? {
              enableVoiceTranscription:
                patch.mediaAnalysis.enableVoiceTranscription ??
                prev.mediaAnalysis?.enableVoiceTranscription ??
                true,
              enableImageUnderstanding:
                patch.mediaAnalysis.enableImageUnderstanding ??
                prev.mediaAnalysis?.enableImageUnderstanding ??
                true,
              maxVoiceCount: patch.mediaAnalysis.maxVoiceCount ?? prev.mediaAnalysis?.maxVoiceCount,
              maxImageCount: patch.mediaAnalysis.maxImageCount ?? prev.mediaAnalysis?.maxImageCount
            }
          : prev.mediaAnalysis
      })
      void window.api?.saveLastUsedReportConfig?.(next).then((res) => {
        if (res?.success && res.data) setConfigStoreData(res.data)
      })
      return next
    })
  }, [])

  const saveReportPreset = useCallback(
    async (name: string): Promise<void> => {
      const res = await window.api?.saveReportPreset?.({ name, config: reportConfig })
      if (res?.success && res.data) {
        setConfigStoreData(res.data)
        if (res.preset) setReportConfig(normalizeReportGenerationConfig(res.preset.config))
      }
    },
    [reportConfig]
  )

  const applyReportPreset = useCallback((preset: ReportPreset): void => {
    const next = normalizeReportGenerationConfig(preset.config)
    setReportConfig(next)
    void window.api?.saveLastUsedReportConfig?.(next).then((res) => {
      if (res?.success && res.data) setConfigStoreData(res.data)
    })
  }, [])

  const deleteReportPreset = useCallback(async (presetId: string): Promise<void> => {
    const res = await window.api?.deleteReportPreset?.(presetId)
    if (res?.success && res.data) setConfigStoreData(res.data)
  }, [])

  const bindConfigToCurrentGroup = useCallback(async (): Promise<void> => {
    if (!currentGroupKey) return
    const res = await window.api?.setReportGroupBinding?.({
      groupId: currentGroupKey,
      groupName: sourceContact?.m_nsNickName || currentGroupKey,
      ...(reportConfig.presetId ? { presetId: reportConfig.presetId } : { config: reportConfig })
    })
    if (res?.success && res.data) setConfigStoreData(res.data)
  }, [currentGroupKey, reportConfig, sourceContact?.m_nsNickName])

  const isGenerating =
    phase === 'loadingMessages' ||
    phase === 'transcribingVoice' ||
    phase === 'preparingInput' ||
    phase === 'awaitingImageDecision' ||
    phase === 'requestingModel' ||
    phase === 'exportingReport'

  const loadRangeMessages = useCallback(
    async (markAsTaskPhase: boolean): Promise<Message[]> => {
      if (!sourceContact) return []
      const requestId = ++rangeRequestIdRef.current
      const { startTime, endTime } = getSummaryDateRange(summaryDateRange)
      setRangeState({ status: 'loading', error: '' })
      if (markAsTaskPhase) setPhase('loadingMessages')
      try {
        const messages = await withTimeout(
          window.api.getMessages(sourceContact.md5, startTime, endTime),
          '读取聊天记录'
        )
        if (requestId === rangeRequestIdRef.current) {
          setRangeMessages(messages)
          setRangeState({ status: 'success', error: '' })
        }
        return messages
      } catch (loadError) {
        const message = errorMessage(loadError)
        if (requestId === rangeRequestIdRef.current) {
          setRangeMessages([])
          setRangeState({ status: 'error', error: message })
        }
        throw loadError
      }
    },
    [sourceContact, summaryDateRange]
  )

  useEffect(() => {
    if (!sourceContact || !isGroupContact(sourceContact)) {
      rangeRequestIdRef.current += 1
      setRangeMessages([])
      setRangeState({ status: 'idle', error: '' })
      return
    }

    let active = true
    void loadRangeMessages(false).catch((loadError) => {
      if (!active) return
      console.warn('[GroupReport] range messages load failed:', loadError)
    })
    return () => {
      active = false
    }
  }, [sourceContact, summaryDateRange, loadRangeMessages])

  const allowedTypes = useMemo(
    () => selectedMessageTypeSet(summaryMessageTypes),
    [summaryMessageTypes]
  )

  const messageTypeCounts = useMemo(() => {
    const counts = Object.fromEntries(
      SUMMARY_TYPE_OPTIONS.map((option) => [option.value, 0])
    ) as Record<SummaryMessageType, number>
    for (const message of rangeMessages) {
      const option = SUMMARY_TYPE_OPTIONS.find((item) => item.messageTypes.includes(message.type))
      if (option) counts[option.value] += 1
    }
    return counts
  }, [rangeMessages])

  const reportMessages = useMemo(
    () => rangeMessages.filter((message) => allowedTypes.has(message.type)),
    [allowedTypes, rangeMessages]
  )

  const resetGenerationStatus = useCallback((): void => {
    setPhase('idle')
    setError('')
    setGeneratedImage(null)
    setReportPaths(null)
    setReportSnapshot(null)
    setReportMetadata(null)
    setVoiceTranscriptionProgress(null)
    setPreparationProgress(null)
    setImageInsightSummary(EMPTY_IMAGE_INSIGHT_SUMMARY)
    setFailedAt('')
    preparedContextRef.current = null
    setGenerationMetadata({ generationLogs: [] })
  }, [])

  const transcribeSelectedVoiceMessages = useCallback(
    async (messages: Message[]): Promise<Message[]> => {
      setVoiceTranscriptionProgress(null)
      return transcribeReportVoiceMessages(messages, {
        getModelStatus: () =>
          withTimeout(
            window.api.getVoiceModelStatus(),
            '检查语音模型'
          ) as Promise<VoiceModelStatus>,
        getCachedTranscript: (reference) =>
          withTimeout(window.api.getVoiceTranscriptSnapshot(reference), '读取语音缓存'),
        recognize: (reference) => withTimeout(window.api.recognizeVoice(reference), '语音转写'),
        onProgress: setVoiceTranscriptionProgress
      })
    },
    []
  )

  const runPreparedReport = useCallback(
    async (context: PreparedReportContext, selectedModel: AiModelConfig): Promise<void> => {
      if (!selectedModel.configured || !selectedModel.model) {
        setFailedAt('调用模型生成内容')
        setError('请选择一个已配置的 AI 模型')
        setPhase('error')
        return
      }

      let currentFailedAt = '调用模型生成内容'
      const pushLog = (log: ReportGenerationLog): void => {
        context.logs.push(log)
        setGenerationMetadata({
          modelName: selectedModel.modelName || selectedModel.model,
          generationLogs: [...context.logs]
        })
      }
      const trackStep = async <T>(label: string, task: () => Promise<T>): Promise<T> => {
        const startedAt = new Date()
        try {
          return await task()
        } finally {
          pushLog(createStepLog(label, startedAt, new Date()))
        }
      }

      setError('')
      setFailedAt('')
      setPhase('requestingModel')
      setPreparationProgress({ stage: 'summarizingInput', label: '整理总结中' })
      setGenerationMetadata({
        modelName: selectedModel.modelName || selectedModel.model,
        generationLogs: [...context.logs]
      })
      writeReportLog('info', '调用模型生成日报内容', {
        providerName: selectedModel.providerName,
        model: selectedModel.model,
        reusedPreparedInput: true,
        imageInsights: context.input.imageInsightSummary.succeeded
      })

      try {
        const aiMessages = [
          { role: 'system', content: GROUP_REPORT_SYSTEM_PROMPT },
          { role: 'user', content: context.input.prompt }
        ]
        const result = await trackStep(`AI 生成（${selectedModel.model}）`, () =>
          withTimeout(
            window.api.aiChat(aiMessages, {
              sessionId: context.sessionId,
              providerId: selectedModel.providerId,
              modelId: selectedModel.model,
              timeoutMs: reportTimeoutSeconds * 1000
            }),
            'AI 生成日报',
            reportTimeoutSeconds * 1000 + REPORT_MODEL_TIMEOUT_BUFFER_MS
          )
        )
        if (
          result.finishReason &&
          result.finishReason !== 'stop' &&
          result.finishReason !== 'end_turn'
        ) {
          let errMsg = `当前模型\`异常结束生成\`，原因：${result.finishReason}`
          if (result.finishReason === 'length' || result.finishReason === 'max_tokens') {
            errMsg += '，请尝试在`设置-AI 模型-新增/编辑供应商-模型配置/高级设置`中调高`Max Tokens`'
          }
          throw new Error(errMsg)
        }
        if (!result.success || !result.data)
          throw new Error(result.error || 'AI 请求失败，未返回有效内容')
        writeReportLog('info', '模型响应完成', {
          outputLength: result.data.length,
          usage: result.usage
        })

        let tokenUsage =
          result.usage && result.usage.total
            ? result.usage
            : estimateTokenUsage(aiMessages, result.data)

        let report: ReturnType<typeof parseGroupDailyReport>
        try {
          report = parseGroupDailyReport(
            result.data,
            context.input.topSpeakers,
            context.input.activeTimeline,
            context.input.voiceLeaderboard || [],
            context.input.metadata,
            context.input.media
          )
        } catch (parseError) {
          writeReportLog('warn', '本地修复日报 JSON 失败，尝试由模型纠正', {
            ...jsonErrorContext(result.data, parseError),
            retry: 1
          })
          const repairMessages = [
            { role: 'system', content: GROUP_REPORT_JSON_REPAIR_SYSTEM_PROMPT },
            { role: 'user', content: result.data }
          ]
          const repairResult = await trackStep(`AI 修复 JSON（${selectedModel.model}）`, () =>
            withTimeout(
              window.api.aiChat(repairMessages, {
                sessionId: context.sessionId,
                providerId: selectedModel.providerId,
                modelId: selectedModel.model,
                timeoutMs: reportTimeoutSeconds * 1000
              }),
              'AI 修复日报 JSON',
              reportTimeoutSeconds * 1000 + REPORT_MODEL_TIMEOUT_BUFFER_MS
            )
          )
          if (
            repairResult.finishReason &&
            repairResult.finishReason !== 'stop' &&
            repairResult.finishReason !== 'end_turn'
          ) {
            let errMsg = `当前模型\`异常结束生成\`，原因：${repairResult.finishReason}`
            if (
              repairResult.finishReason === 'length' ||
              repairResult.finishReason === 'max_tokens'
            ) {
              errMsg +=
                '，请尝试在`设置-AI 模型-新增/编辑供应商-模型配置/高级设置`中调高`Max Tokens`'
            }
            throw new Error(errMsg)
          }
          if (!repairResult.success || !repairResult.data) {
            throw new Error(repairResult.error || 'AI 修复日报 JSON 失败，未返回有效内容', {
              cause: parseError
            })
          }
          const repairUsage =
            repairResult.usage && repairResult.usage.total
              ? repairResult.usage
              : estimateTokenUsage(repairMessages, repairResult.data)
          tokenUsage = mergeTokenUsage(tokenUsage, repairUsage)
          try {
            report = parseGroupDailyReport(
              repairResult.data,
              context.input.topSpeakers,
              context.input.activeTimeline,
              context.input.voiceLeaderboard || [],
              context.input.metadata,
              context.input.media
            )
            writeReportLog('info', '模型已纠正日报 JSON', {
              retry: 1,
              outputLength: repairResult.data.length
            })
          } catch (retryParseError) {
            writeReportLog(
              'error',
              '日报 JSON 重试后仍解析失败',
              jsonErrorContext(repairResult.data, retryParseError)
            )
            throw retryParseError
          }
        }

        setPhase('exportingReport')
        currentFailedAt = '导出 HTML 与 PNG'
        const externalTemplateRef = decodeExternalReportTemplateId(templateId)
        const exported = await withTimeout(
          window.api.exportGroupReport({
            report,
            metadata: context.input.metadata,
            ...(externalTemplateRef
              ? { templateRef: externalTemplateRef }
              : { templateId: templateId as ReportTemplateRequestId })
          }),
          '日报图片导出'
        )
        if (
          !exported.success ||
          !exported.imageDataUrl ||
          !exported.htmlPath ||
          !exported.pngPath
        ) {
          throw new Error(exported.error || '日报文件生成失败')
        }
        if (exported.exportTimings?.html) {
          pushLog({ label: 'HTML 导出', ...exported.exportTimings.html })
        }
        if (exported.exportTimings?.png) {
          pushLog({ label: 'PNG 导出', ...exported.exportTimings.png })
        }
        const exportFinishedAt =
          exported.exportTimings?.png?.endedAt || exported.exportTimings?.html?.endedAt
        const exportFinishTime = exportFinishedAt ? Date.parse(exportFinishedAt) : Date.now()

        setGeneratedImage(exported.imageDataUrl)
        setReportPaths({ htmlPath: exported.htmlPath, pngPath: exported.pngPath })
        setReportSnapshot(report)
        setReportMetadata(context.input.metadata)
        setGenerationMetadata({
          durationMs:
            Number.isFinite(exportFinishTime) && exportFinishTime > context.startedAt
              ? exportFinishTime - context.startedAt
              : Date.now() - context.startedAt,
          modelName: selectedModel.modelName || selectedModel.model,
          tokenUsage,
          generationLogs: [...context.logs]
        })
        preparedContextRef.current = null
        setPreparationProgress(null)
        setPhase('success')
        writeReportLog('info', '群聊日报生成成功', {
          durationMs: Date.now() - context.startedAt,
          htmlPath: exported.htmlPath,
          pngPath: exported.pngPath,
          providerName: selectedModel.providerName,
          model: selectedModel.model
        })
      } catch (generateError) {
        const message = errorMessage(generateError)
        writeReportLog('error', '群聊日报生成失败', {
          error: message,
          failedAt: currentFailedAt,
          durationMs: Date.now() - context.startedAt,
          reusablePreparedInput: currentFailedAt === '调用模型生成内容'
        })
        setFailedAt(currentFailedAt)
        setError(message)
        setPhase('error')
      }
    },
    [reportTimeoutSeconds, templateId]
  )

  const generate = useCallback(async (): Promise<void> => {
    if (isGenerating) return
    if (!sourceContact) {
      setFailedAt('初始化')
      setPhase('error')
      setError('请先选择一个群聊')
      return
    }
    if (!isGroupContact(sourceContact)) {
      setFailedAt('初始化')
      setPhase('error')
      setError('AI 群聊日报仅支持群聊')
      return
    }
    if (!modelConfig.configured) {
      setFailedAt('调用模型生成内容')
      setPhase('error')
      setError('尚未配置可用的默认 AI 模型')
      return
    }
    if (!summaryMessageTypes.length) {
      setFailedAt('初始化')
      setPhase('error')
      setError('请至少选择一种消息类型')
      return
    }

    const startGenerateTime = Date.now()
    let currentFailedAt = '初始化'
    const logs: ReportGenerationLog[] = []
    const pushLog = (log: ReportGenerationLog): void => {
      logs.push(log)
      setGenerationMetadata({
        modelName: modelConfig.modelName || modelConfig.model,
        generationLogs: [...logs]
      })
    }
    const trackStep = async <T>(label: string, task: () => Promise<T>): Promise<T> => {
      const startedAt = new Date()
      try {
        return await task()
      } finally {
        pushLog(createStepLog(label, startedAt, new Date()))
      }
    }

    preparedContextRef.current = null
    setError('')
    setFailedAt('')
    setGeneratedImage(null)
    setReportPaths(null)
    setReportSnapshot(null)
    setReportMetadata(null)
    setVoiceTranscriptionProgress(null)
    setPreparationProgress(null)
    setImageInsightSummary(EMPTY_IMAGE_INSIGHT_SUMMARY)
    setGenerationMetadata({
      modelName: modelConfig.modelName || modelConfig.model,
      generationLogs: []
    })
    writeReportLog('info', '开始生成群聊日报', {
      groupName: sourceContact.m_nsNickName || sourceContact.m_nsUsrName,
      dateRange: summaryDateRange,
      selectedMessageTypes: summaryMessageTypes,
      providerName: modelConfig.providerName,
      model: modelConfig.model,
      templateId
    })

    try {
      // 主进程统一生成引擎可用时优先走统一链路，保证与定时/自动化/Agent 共享同一套引擎实现。
      if (typeof window.api.generateReportViaEngine === 'function') {
        const runId = crypto.randomUUID()
        activeRunIdRef.current = runId
        const externalTemplateRef = decodeExternalReportTemplateId(templateId)
        const unsubscribe = window.api.onReportGenerationProgress?.(
          (progress: ReportEngineProgressEvent) => {
            if (progress.runId !== runId) return
            if (progress.stage === 'loadingMessages') {
              currentFailedAt = '读取聊天记录'
              setPhase('loadingMessages')
            } else if (progress.stage === 'transcribingVoice') {
              currentFailedAt = '整理日报输入'
              setPhase('transcribingVoice')
            } else if (
              progress.stage === 'selectingImages' ||
              progress.stage === 'recognizingImages'
            ) {
              currentFailedAt = '整理日报输入'
              setPhase('preparingInput')
              setPreparationProgress({
                stage: progress.stage,
                label: progress.label,
                completed: progress.completed,
                total: progress.total
              })
            } else if (
              progress.stage === 'analyzingSegments' ||
              progress.stage === 'requestingModel' ||
              progress.stage === 'repairingJson'
            ) {
              currentFailedAt = '调用模型生成内容'
              setPhase('requestingModel')
              setPreparationProgress({ stage: 'summarizingInput', label: progress.label })
            } else if (progress.stage === 'exportingReport') {
              currentFailedAt = '导出 HTML 与 PNG'
              setPhase('exportingReport')
            }
          }
        )
        try {
          const engineResult = await window.api.generateReportViaEngine({
            runId,
            triggerSource: 'manual',
            group: sourceContact.m_nsUsrName || sourceContact.md5,
            range: summaryDateRange,
            messageTypes: summaryMessageTypes,
            memberNameMode: memberNamePreference,
            timeoutSeconds: reportTimeoutSeconds,
            protocolVersion,
            config: reportConfig,
            mediaAnalysis: reportConfig.mediaAnalysis,
            textModel: { providerId: modelConfig.providerId, modelId: modelConfig.model },
            ...(visionModelConfig
              ? {
                  visionModel: {
                    providerId: visionModelConfig.providerId,
                    modelId: visionModelConfig.model
                  }
                }
              : {}),
            ...(externalTemplateRef
              ? { templateRef: externalTemplateRef }
              : { templateId: templateId as SelectableReportTemplateId })
          })
          if (
            !engineResult.success ||
            !engineResult.imageDataUrl ||
            !engineResult.htmlPath ||
            !engineResult.pngPath ||
            !engineResult.reportSnapshot ||
            !engineResult.reportMetadata
          ) {
            throw new Error(engineResult.error || '日报生成失败')
          }
          setGeneratedImage(engineResult.imageDataUrl)
          setReportPaths({ htmlPath: engineResult.htmlPath, pngPath: engineResult.pngPath })
          setReportSnapshot(engineResult.reportSnapshot)
          setReportMetadata(engineResult.reportMetadata)
          setDocumentV2(engineResult.documentV2 || null)
          setDigestMeta(engineResult.digestMeta || null)
          setGenerationMetadata({
            durationMs: engineResult.duration ?? Date.now() - startGenerateTime,
            modelName: engineResult.modelName || modelConfig.modelName || modelConfig.model,
            tokenUsage: engineResult.tokenUsage,
            generationLogs: engineResult.telemetry?.stageLogs || []
          })
          setPreparationProgress(null)
          setPhase('success')
          return
        } finally {
          unsubscribe?.()
          if (activeRunIdRef.current === runId) activeRunIdRef.current = null
        }
      }

      currentFailedAt = '读取聊天记录'
      const sourceMessages = await trackStep('读取聊天记录', () => loadRangeMessages(true))
      const selectedTypes = selectedMessageTypeSet(summaryMessageTypes)
      const filteredMessages = sourceMessages.filter((message) => selectedTypes.has(message.type))
      if (!filteredMessages.length) throw new Error('当前范围没有可总结消息')
      writeReportLog('info', '聊天记录读取完成', {
        sourceMessageCount: sourceMessages.length,
        filteredMessageCount: filteredMessages.length
      })

      setPhase(selectedTypes.has('语音') ? 'transcribingVoice' : 'preparingInput')
      currentFailedAt = '整理日报输入'
      const input = await trackStep('整理输入', async () => {
        const messagesWithTranscripts = selectedTypes.has('语音')
          ? await transcribeSelectedVoiceMessages(filteredMessages)
          : filteredMessages
        setPhase('preparingInput')
        const namedReportMessages = await applyGroupMemberNames(
          sourceContact,
          messagesWithTranscripts,
          memberNamePreference
        )
        return buildGroupReportInput(namedReportMessages, sourceContact, true, 'full', {
          onProgress: setPreparationProgress,
          visionModel: visionModelConfig
        })
      })

      setImageInsightSummary(input.imageInsightSummary)
      writeReportLog('info', '日报输入整理完成', {
        imageCandidates: input.imageInsightSummary.total,
        imageInsightSucceeded: input.imageInsightSummary.succeeded,
        imageInsightFailed: input.imageInsightSummary.failed,
        imageInsightsInjectedIntoPrompt:
          input.imageInsightSummary.succeeded > 0 && input.prompt.includes('AI 图片识别摘要：')
      })
      const context: PreparedReportContext = {
        sessionId: crypto.randomUUID(),
        input,
        startedAt: startGenerateTime,
        logs
      }
      preparedContextRef.current = context
      if (input.imageInsightSummary.failed > 0) {
        setPreparationProgress({
          stage: 'summarizingInput',
          label: '等待确认是否继续文字总结',
          completed: input.imageInsightSummary.succeeded,
          total: input.imageInsightSummary.total
        })
        setPhase('awaitingImageDecision')
        return
      }
      await runPreparedReport(context, modelConfig)
    } catch (generateError) {
      const message = errorMessage(generateError)
      writeReportLog('error', '群聊日报生成失败', {
        error: message,
        failedAt: currentFailedAt,
        durationMs: Date.now() - startGenerateTime
      })
      setFailedAt(currentFailedAt)
      setError(message)
      setPhase('error')
    }
  }, [
    isGenerating,
    loadRangeMessages,
    memberNamePreference,
    modelConfig,
    protocolVersion,
    reportConfig,
    reportTimeoutSeconds,
    runPreparedReport,
    sourceContact,
    summaryDateRange,
    summaryMessageTypes,
    templateId,
    transcribeSelectedVoiceMessages,
    visionModelConfig
  ])

  const retry = useCallback(
    async (modelOverride?: AiModelConfig): Promise<void> => {
      const context = preparedContextRef.current
      if (failedAt === '调用模型生成内容' && context) {
        await runPreparedReport(context, modelOverride || modelConfig)
        return
      }
      await generate()
    },
    [failedAt, generate, modelConfig, runPreparedReport]
  )

  const continueAfterImageFailures = useCallback(async (): Promise<void> => {
    const context = preparedContextRef.current
    if (!context || phase !== 'awaitingImageDecision') return
    writeReportLog('warn', '用户选择忽略图片识别失败并继续文字总结', {
      imageInsightSucceeded: context.input.imageInsightSummary.succeeded,
      imageInsightFailed: context.input.imageInsightSummary.failed
    })
    await runPreparedReport(context, modelConfig)
  }, [modelConfig, phase, runPreparedReport])

  const cancelAfterImageFailures = useCallback((): void => {
    const summary = preparedContextRef.current?.input.imageInsightSummary
    preparedContextRef.current = null
    setError('')
    setFailedAt('')
    setPreparationProgress(null)
    setPhase('idle')
    writeReportLog('warn', '用户因图片识别失败停止本次日报生成', {
      imageInsightSucceeded: summary?.succeeded || 0,
      imageInsightFailed: summary?.failed || 0
    })
  }, [])

  const canRetryModelStep =
    phase === 'error' && failedAt === '调用模型生成内容' && Boolean(preparedContextRef.current)

  const clearError = useCallback((): void => {
    setError('')
    setFailedAt('')
    preparedContextRef.current = null
    setPhase('idle')
  }, [])

  const closeResult = useCallback((): void => {
    setGeneratedImage(null)
  }, [])

  const copyImage = useCallback(async (): Promise<{ success: boolean; error?: string }> => {
    if (!generatedImage) return { success: false, error: '没有可复制的日报图片' }
    return window.api.copyImage(generatedImage)
  }, [generatedImage])

  const revealReport = useCallback(async (): Promise<{ success: boolean; error?: string }> => {
    if (!reportPaths) return { success: false, error: '没有可显示的日报文件' }
    return window.api.revealGroupReport(reportPaths.pngPath)
  }, [reportPaths])

  return {
    phase,
    error,
    rangeMessages,
    reportMessages,
    messageTypeCounts,
    rangeState,
    voiceTranscriptionProgress,
    preparationProgress,
    imageInsightSummary,
    generatedImage,
    reportPaths,
    reportSnapshot,
    reportMetadata,
    generationMetadata,
    isGenerating,
    generate,
    retry,
    continueAfterImageFailures,
    cancelAfterImageFailures,
    canRetryModelStep,
    failedAt,
    resetGenerationStatus,
    clearError,
    closeResult,
    copyImage,
    revealReport,
    templateId,
    setTemplateId,
    memberNamePreference,
    setMemberNamePreference,
    reportTimeoutSeconds,
    setReportTimeoutSeconds,
    protocolVersion,
    setProtocolVersion,
    reportConfig,
    updateReportConfig,
    reportPresets: configStoreData?.presets || [],
    boundPresetId: currentGroupKey ? configStoreData?.groupBindings[currentGroupKey]?.presetId : undefined,
    saveReportPreset,
    applyReportPreset,
    deleteReportPreset,
    bindConfigToCurrentGroup,
    documentV2,
    digestMeta
  }
}
