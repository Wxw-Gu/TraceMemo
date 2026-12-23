import { randomUUID } from 'node:crypto'
import type { Contact, Message } from '../../shared/types'
import type {
  GroupDailyReport,
  GroupReportExportRequest,
  GroupReportExportResult,
  GroupReportMetadata
} from '../../shared/group-report'
import type {
  ScheduledReportExecutionStage,
  ScheduledReportMemberNameMode,
  ScheduledReportMessageType
} from '../../shared/scheduled-report'
import type { AIChatRequestOptions } from '../../shared/ai-provider'
import { isGroupSession } from '../../shared/wechat-identities'
import { resolveMemberName } from '../../shared/member-names'
import {
  buildFallbackReportV2FromText,
  buildSegmentExtractionUserPrompt,
  compileReportPrompts,
  estimatePromptTokens,
  getReportDensitySpec,
  getReportStrategy,
  hashPromptText,
  parseAndAssembleReportV2,
  projectV2ToLegacyReport,
  resolveEffectiveAllowedBlocks,
  SEGMENT_EXTRACT_SYSTEM_PROMPT,
  splitTranscriptIntoSegments,
  validateReportDocumentV2,
  type ReportDocumentV2,
  type ReportEngineErrorCode,
  type ReportEngineGenerateRequest,
  type ReportEngineGenerateResult,
  type ReportEngineMediaStats,
  type ReportEngineProgressEvent,
  type ReportEngineStageLog,
  type ReportEngineTelemetry,
  type ReportGenerationConfig,
  type ReportGenerationConfigSnapshot,
  type ReportMediaAnalysisConfig
} from '../../shared/report-v2'
import {
  getSummaryDateRange,
  GROUP_REPORT_JSON_REPAIR_SYSTEM_PROMPT,
  GROUP_REPORT_SYSTEM_PROMPT,
  isInternalName,
  parseGroupDailyReport
} from '../../renderer/src/utils/group-report'
import { exportGroupReport, exportReportDocumentV2 } from '../group-report-service'
import { getGroupSnapshot, listMessages, listMessagesAsync, resolveMd5 } from './chat-service'
import { AIProviderService } from './ai-provider-service'
import { imageInsightService } from './image-insight-service'
import { reportConfigStore, type ReportConfigStore } from './report-config-store'
import {
  preprocessMessagesForReport,
  type ImageDecryptAdapter,
  type ImageInsightAdapter,
  type VoiceRecognitionAdapter
} from './report-media-preprocessor'

const MESSAGE_TYPE_MAP: Record<ScheduledReportMessageType, string[]> = {
  text: ['普通文本'],
  image: ['图片'],
  sticker: ['表情包'],
  video: ['视频'],
  voice: ['语音'],
  share: ['分享消息', '名片', '位置', '通话'],
  system: ['系统消息']
}

export interface ReportAIChatResponse {
  success: boolean
  data?: string
  finishReason?: string
  usage?: { input?: number; output?: number; total?: number; estimated?: boolean }
  error?: string
  errorCode?: string
  errorStatus?: number
  errorType?: string
}

export interface ReportAIProviderAdapter {
  getRuntimeConfig: () => {
    providerId?: string
    model: string
    modelName: string
    configured: boolean
  }
  getVisionRuntimeConfig?: () => {
    providerId?: string
    model: string
    modelName: string
    configured: boolean
  }
  chat: (
    messages: Array<{ role: string; content: string }>,
    options?: AIChatRequestOptions,
    signal?: AbortSignal
  ) => Promise<ReportAIChatResponse>
}

export interface ReportGenerationEngineDependencies {
  resolveContact?: (query: string) => ReturnType<typeof resolveMd5>
  loadMessages?: (md5: string, startTime: number, endTime: number) => Promise<Message[]>
  getGroupSnapshot?: (md5: string) => ReturnType<typeof getGroupSnapshot>
  aiProvider?: ReportAIProviderAdapter
  configStore?: ReportConfigStore
  exportReport?: (request: GroupReportExportRequest) => Promise<GroupReportExportResult>
  voiceAdapter?: () => VoiceRecognitionAdapter | null
  imageInsightAdapter?: () => ImageInsightAdapter | null
  imageDecryptAdapter?: () => ImageDecryptAdapter | null
  maxConcurrent?: number
  now?: () => number
}

const emptyMediaStats = (): ReportEngineMediaStats => ({
  voiceTotal: 0,
  voiceCacheHits: 0,
  voiceTranscribed: 0,
  voiceFailed: 0,
  voiceSkipped: 0,
  imageCandidates: 0,
  imageCacheHits: 0,
  imageAnalyzed: 0,
  imageFailed: 0
})

const mergeTokenUsage = (
  first: ReportEngineTelemetry['tokenUsage'],
  second: ReportEngineTelemetry['tokenUsage']
): ReportEngineTelemetry['tokenUsage'] => {
  if (!first) return second
  if (!second) return first
  return {
    input: (first.input || 0) + (second.input || 0),
    output: (first.output || 0) + (second.output || 0),
    total: (first.total || 0) + (second.total || 0),
    estimated: Boolean(first.estimated || second.estimated)
  }
}

const estimateChatUsage = (
  messages: Array<{ role: string; content: string }>,
  output: string
): NonNullable<ReportEngineTelemetry['tokenUsage']> => {
  const input = estimatePromptTokens(messages.map((m) => m.content).join('\n'))
  const outputCount = estimatePromptTokens(output.replace(/\s+/g, ''))
  return { input, output: outputCount, total: input + outputCount, estimated: true }
}

/** 补全群成员头像与显示名：命中真实成员时始终补头像，名称仅在可读时替换。 */
export function hydrateGroupMemberIdentity(
  messages: Message[],
  members: ReadonlyArray<NonNullable<ReturnType<typeof getGroupSnapshot>>['members'][number]>,
  memberNameMode: ScheduledReportMemberNameMode
): Message[] {
  const index = new Map(
    members.map((member) => [
      member.wxid,
      { name: resolveMemberName(member, memberNameMode), avatar: member.avatar }
    ])
  )
  return messages.map((message) => {
    const member = index.get(String(message.senderId || message.name || ''))
    if (!member) return message
    const shouldFillAvatar = !message.img && Boolean(member.avatar)
    const resolvedName = member.name && !isInternalName(member.name) ? member.name : message.name
    if (!shouldFillAvatar && resolvedName === message.name) return message
    return {
      ...message,
      name: resolvedName,
      ...(shouldFillAvatar ? { img: member.avatar } : {})
    }
  })
}

const buildLegacyUserPrompt = (
  groupName: string,
  dateRange: string,
  messageCount: number,
  activeUsers: number,
  factsSummary: string,
  visionDescriptions: string,
  transcriptLines: Array<{ id: string; datetime: string; sender: string; content: string }>
): string => {
  const desiredTopicCount =
    messageCount >= 1000
      ? '建议提炼 6-8 个互不重复的主要话题'
      : messageCount >= 500
        ? '建议提炼 5-6 个互不重复的主要话题'
        : messageCount >= 200
          ? '建议提炼 4-5 个互不重复的主要话题'
          : '按实际内容提炼 1-4 个主要话题，不要为了凑数编造'
  const transcript = transcriptLines
    .map((row) => `[${row.id}] ${row.datetime} ${row.sender}：${row.content}`)
    .join('\n')
  const factsBlock = [factsSummary, visionDescriptions].filter(Boolean).join('\n')
  return `请为以下微信群聊记录生成日报 JSON。

会话名：${groupName}
时间范围：${dateRange}
消息数：${messageCount}
活跃人数：${activeUsers}
目标模式：完整版
话题覆盖：${desiredTopicCount}
完整性：仅基于当前应用已加载的记录。

媒体与结构化事实（可引用行为，不可猜测图片内容）：
${factsBlock || '无'}

聊天记录：
${transcript}`
}

const defaultLoadMessages = async (
  md5: string,
  startTime: number,
  endTime: number
): Promise<Message[]> => {
  const asyncRows = await listMessagesAsync(md5, startTime, endTime, undefined, '', 'unknown')
  if (asyncRows.length > 0) return asyncRows as Message[]
  return listMessages(md5, startTime, endTime) as Message[]
}

const isAbortError = (error: unknown): boolean =>
  Boolean(
    error &&
    typeof error === 'object' &&
    'name' in error &&
    (error as { name?: string }).name === 'AbortError'
  )

/**
 * 统一主进程日报生成引擎：收敛手动、定时、@我自动化与 Agent 四条入口，
 * 刻意不持有任何微信发送依赖，结构上不可能在生成阶段触发发消息副作用。
 */
export class ReportGenerationEngine {
  private readonly defaultAiProvider = new AIProviderService()
  private deps: ReportGenerationEngineDependencies
  private readonly activeRuns = new Map<string, { controller: AbortController; groupKey: string }>()

  constructor(deps: ReportGenerationEngineDependencies = {}) {
    this.deps = { ...deps }
  }

  /** 由主进程启动时注入真实语音、图片解密与 AI 依赖，不强制顶层初始化。 */
  bind(deps: Partial<ReportGenerationEngineDependencies>): void {
    this.deps = { ...this.deps, ...deps }
  }

  getActiveRunCount(): number {
    return this.activeRuns.size
  }

  cancel(runId: string): boolean {
    const entry = this.activeRuns.get(runId)
    if (!entry) return false
    entry.controller.abort(new Error('USER_CANCELLED'))
    return true
  }

  async generate(
    request: ReportEngineGenerateRequest,
    options: {
      signal?: AbortSignal
      onProgress?: (event: ReportEngineProgressEvent) => void
    } = {}
  ): Promise<ReportEngineGenerateResult> {
    const now = this.deps.now || (() => Date.now())
    const startedAt = now()
    const runId = request.runId?.trim() || `rep_run_${randomUUID().slice(0, 10)}`
    const protocolVersion = request.protocolVersion === 2 ? 2 : 1
    const stageLogs: ReportEngineStageLog[] = []
    let mediaStats = emptyMediaStats()
    let modelCallCount = 0
    let segmentedAnalysis = false
    let segmentCount = 1
    let estimatedInputTokens = 0
    let tokenUsage: ReportEngineTelemetry['tokenUsage']

    const buildTelemetry = (): ReportEngineTelemetry => ({
      runId,
      triggerSource: request.triggerSource,
      protocolVersion,
      durationMs: Math.max(0, now() - startedAt),
      modelCallCount,
      segmentedAnalysis,
      segmentCount,
      estimatedInputTokens,
      ...(tokenUsage ? { tokenUsage } : {}),
      media: mediaStats,
      stageLogs: [...stageLogs]
    })

    const fail = (
      error: string,
      errorStage: ScheduledReportExecutionStage,
      errorCode?: ReportEngineErrorCode | string,
      extra?: { errorStatus?: number; errorType?: string }
    ): ReportEngineGenerateResult => ({
      success: false,
      runId,
      protocolVersion,
      error,
      errorStage,
      ...(errorCode ? { errorCode } : {}),
      ...(extra?.errorStatus !== undefined ? { errorStatus: extra.errorStatus } : {}),
      ...(extra?.errorType ? { errorType: extra.errorType } : {}),
      telemetry: buildTelemetry()
    })

    const trackStage = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
      const s = now()
      try {
        return await fn()
      } finally {
        const e = now()
        stageLogs.push({
          label,
          startedAt: new Date(s).toISOString(),
          endedAt: new Date(e).toISOString(),
          duration: Math.max(0, e - s)
        })
      }
    }

    const query = String(request.group || '')
      .trim()
      .replace(/群聊?$/, '')
      .trim()
    if (!query) return fail('缺少群聊名称', 'data', 'CHAT_NOT_FOUND')

    const resolveContact = this.deps.resolveContact || resolveMd5
    const contact = resolveContact(query)
    if (!contact) return fail(`没有找到群聊“${query}”`, 'data', 'CHAT_NOT_FOUND')
    if (contact.type !== 'group' && !isGroupSession(contact.m_nsUsrName)) {
      return fail(`“${query}”不是群聊`, 'data', 'CHAT_NOT_FOUND')
    }

    const maxConcurrent = Math.max(1, this.deps.maxConcurrent ?? 2)
    const groupKey = contact.md5 || contact.m_nsUsrName
    if (this.activeRuns.size >= maxConcurrent) {
      return fail('当前日报生成任务并发已达上限，请稍后再试', 'precheck', 'CONCURRENCY_LIMITED')
    }
    for (const active of this.activeRuns.values()) {
      if (active.groupKey === groupKey) {
        return fail('该群聊正在生成日报，请等待当前任务完成', 'precheck', 'CONCURRENCY_LIMITED')
      }
    }

    const controller = new AbortController()
    const timeoutSeconds = Math.max(1, Math.min(1800, request.timeoutSeconds || 300))
    let timedOut = false
    const timeoutTimer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error('TIMEOUT'))
    }, timeoutSeconds * 1000)

    const onExternalAbort = (): void => {
      controller.abort(options.signal?.reason || new Error('CANCELLED'))
    }
    if (options.signal) {
      if (options.signal.aborted) {
        clearTimeout(timeoutTimer)
        return fail('日报生成已取消', 'precheck', 'CANCELLED')
      }
      options.signal.addEventListener('abort', onExternalAbort, { once: true })
    }

    this.activeRuns.set(runId, { controller, groupKey })

    const checkCancelled = (): void => {
      if (controller.signal.aborted) {
        const err = new Error(timedOut ? '日报生成超时' : '日报生成已取消')
        err.name = 'AbortError'
        throw err
      }
    }

    try {
      const store = this.deps.configStore || reportConfigStore
      const effectiveConfig: ReportGenerationConfig = await store.resolveEffectiveConfig({
        groupId: contact.md5 || contact.m_nsUsrName,
        presetId: request.presetId,
        override: request.config
      })
      const densitySpec = getReportDensitySpec(effectiveConfig.density)
      const strategy = getReportStrategy(effectiveConfig.strategyId)

      const mediaConfig: ReportMediaAnalysisConfig = {
        enableVoiceTranscription:
          request.mediaAnalysis?.enableVoiceTranscription ??
          effectiveConfig.mediaAnalysis?.enableVoiceTranscription ??
          true,
        enableImageUnderstanding:
          request.mediaAnalysis?.enableImageUnderstanding ??
          effectiveConfig.mediaAnalysis?.enableImageUnderstanding ??
          true,
        maxVoiceCount:
          request.mediaAnalysis?.maxVoiceCount ??
          effectiveConfig.mediaAnalysis?.maxVoiceCount ??
          densitySpec.maxVoices,
        maxImageCount:
          request.mediaAnalysis?.maxImageCount ??
          effectiveConfig.mediaAnalysis?.maxImageCount ??
          densitySpec.maxImages
      }

      // ---- 1. 读取与过滤消息 ----
      options.onProgress?.({ runId, stage: 'loadingMessages', label: '读取并筛选聊天记录' })
      const range =
        request.range === 'yesterday' || request.range === '7days' || request.range === 'recent24h'
          ? request.range
          : 'today'
      const { startTime, endTime } =
        range === 'recent24h'
          ? (() => {
              const nowSec = Math.floor(now() / 1000)
              return { startTime: nowSec - 86_400, endTime: nowSec }
            })()
          : getSummaryDateRange(range)

      const loadMessages = this.deps.loadMessages || defaultLoadMessages
      let messages = await trackStage('读取聊天记录', () =>
        loadMessages(contact.md5, startTime, endTime)
      )
      checkCancelled()
      if (!messages.length) return fail('所选时间范围没有可总结的消息', 'data', 'NO_MESSAGES')

      const selectedTypes = new Set(
        (request.messageTypes?.length
          ? request.messageTypes
          : (Object.keys(MESSAGE_TYPE_MAP) as ScheduledReportMessageType[])
        ).flatMap((type) => MESSAGE_TYPE_MAP[type] || [])
      )
      messages = messages.filter((message) => selectedTypes.has(message.type))
      if (!messages.length) return fail('所选时间范围没有可总结的消息', 'data', 'NO_MESSAGES')

      const snapshotFn = this.deps.getGroupSnapshot || getGroupSnapshot
      const snapshot = snapshotFn(contact.md5)
      if (snapshot) {
        messages = hydrateGroupMemberIdentity(
          messages,
          snapshot.members,
          request.memberNameMode || 'groupNickname'
        )
      }

      // ---- 2. 统一预处理（语音转写 + 热点图片理解 + 确定性事实统计）----
      const effectiveMediaConfig: ReportMediaAnalysisConfig = {
        ...mediaConfig,
        enableVoiceTranscription: mediaConfig.enableVoiceTranscription && selectedTypes.has('语音'),
        enableImageUnderstanding: mediaConfig.enableImageUnderstanding && selectedTypes.has('图片')
      }
      const imageDecryptFallback = (): ImageDecryptAdapter | null =>
        (globalThis as { __imageDecrypt?: ImageDecryptAdapter }).__imageDecrypt || null

      const prepared = await trackStage('消息与媒体预处理', () =>
        preprocessMessagesForReport({
          runId,
          messages,
          contact: contact as Contact,
          isGroup: true,
          mediaConfig: effectiveMediaConfig,
          defaultMaxImages: densitySpec.maxImages,
          defaultMaxVoices: densitySpec.maxVoices,
          visionModel: request.visionModel,
          voiceAdapter: this.deps.voiceAdapter ? this.deps.voiceAdapter() : null,
          imageInsightAdapter: this.deps.imageInsightAdapter
            ? this.deps.imageInsightAdapter()
            : imageInsightService,
          imageDecryptAdapter: this.deps.imageDecryptAdapter
            ? this.deps.imageDecryptAdapter()
            : imageDecryptFallback(),
          signal: controller.signal,
          onProgress: options.onProgress
        })
      )
      mediaStats = prepared.mediaStats
      checkCancelled()

      // ---- 3. 调用 AI 模型生成结构化内容 ----
      const aiProvider = this.deps.aiProvider || this.defaultAiProvider
      const runtime = aiProvider.getRuntimeConfig()
      const visionRuntime = aiProvider.getVisionRuntimeConfig?.()
      if (!runtime.configured && !request.textModel?.providerId) {
        return fail('尚未配置可用的 AI 模型', 'ai', 'AI_NOT_CONFIGURED')
      }

      const sessionId = randomUUID()
      const chatOptions: AIChatRequestOptions = {
        sessionId,
        ...(request.textModel?.providerId ? { providerId: request.textModel.providerId } : {}),
        ...(request.textModel?.modelId ? { modelId: request.textModel.modelId } : {}),
        timeoutMs: timeoutSeconds * 1000
      }

      const runChat = async (
        label: string,
        chatMessages: Array<{ role: string; content: string }>
      ): Promise<ReportAIChatResponse> => {
        checkCancelled()
        modelCallCount += 1
        const res = await trackStage(label, () =>
          aiProvider.chat(chatMessages, chatOptions, controller.signal)
        )
        checkCancelled()
        if (res.success && res.data) {
          const usage = res.usage?.total ? res.usage : estimateChatUsage(chatMessages, res.data)
          tokenUsage = mergeTokenUsage(tokenUsage, usage)
        }
        return res
      }

      const modelDisplayName = request.textModel?.modelId || runtime.modelName || runtime.model
      const visionDisplayName =
        request.visionModel?.modelId || visionRuntime?.modelName || visionRuntime?.model

      let legacyReport: GroupDailyReport
      let legacyMetadata: GroupReportMetadata = prepared.metadata
      let documentV2: ReportDocumentV2 | undefined

      if (protocolVersion === 1) {
        // V1 兼容分支：严格保留既有提示词与输出结构，确保 V1 默认生成效果零漂移。
        options.onProgress?.({ runId, stage: 'requestingModel', label: '调用模型生成日报' })
        const visionDesc = prepared.media.visionGallery?.length
          ? `AI 图片识别摘要：${prepared.media.visionGallery
              .map(
                (it) =>
                  `[${it.time} ${it.sender}] ${it.description}${it.ocrText ? `（OCR: ${it.ocrText}）` : ''}`
              )
              .join('；')}`
          : ''
        const userPrompt = buildLegacyUserPrompt(
          prepared.metadata.groupName,
          prepared.metadata.dateRange,
          prepared.metadata.messageCount,
          prepared.metadata.activeUsers,
          prepared.factsSummary,
          visionDesc,
          prepared.transcriptLines
        )
        estimatedInputTokens =
          estimatePromptTokens(GROUP_REPORT_SYSTEM_PROMPT) + estimatePromptTokens(userPrompt)

        const aiRes = await runChat(`AI 生成（${modelDisplayName}）`, [
          { role: 'system', content: GROUP_REPORT_SYSTEM_PROMPT },
          { role: 'user', content: userPrompt }
        ])
        if (!aiRes.success || !aiRes.data) {
          return fail(aiRes.error || 'AI 总结失败', 'ai', aiRes.errorCode || 'AI_FAILED', {
            errorStatus: aiRes.errorStatus,
            errorType: aiRes.errorType
          })
        }

        const parseV1 = (raw: string): GroupDailyReport =>
          parseGroupDailyReport(
            raw,
            prepared.facts.topSpeakers,
            prepared.facts.activeTimeline,
            prepared.facts.voiceLeaderboard,
            prepared.metadata,
            prepared.media
          )
        try {
          legacyReport = parseV1(aiRes.data)
        } catch (parseErr) {
          options.onProgress?.({ runId, stage: 'repairingJson', label: '自动修复日报格式' })
          const repaired = await runChat(`AI 修复 JSON（${modelDisplayName}）`, [
            { role: 'system', content: GROUP_REPORT_JSON_REPAIR_SYSTEM_PROMPT },
            { role: 'user', content: aiRes.data }
          ])
          if (!repaired.success || !repaired.data) {
            const cause = parseErr instanceof Error ? parseErr.message : String(parseErr)
            return fail(
              `${repaired.error || 'AI 修复日报 JSON 失败'}（原始错误：${cause}）`,
              'ai',
              repaired.errorCode || 'AI_FAILED',
              { errorStatus: repaired.errorStatus, errorType: repaired.errorType }
            )
          }
          try {
            legacyReport = parseV1(repaired.data)
          } catch (repairErr) {
            return fail(
              repairErr instanceof Error ? repairErr.message : String(repairErr),
              'report',
              'REPORT_GENERATION_FAILED'
            )
          }
        }
      } else {
        // V2 协议分支：三层隔离 Prompt + 动态模块白名单 + 密度驱动 + 大群自动分段。
        let compiled = compileReportPrompts({
          config: effectiveConfig,
          groupName: prepared.metadata.groupName,
          dateRange: prepared.metadata.dateRange,
          messageCount: prepared.metadata.messageCount,
          activeUsers: prepared.metadata.activeUsers,
          factsSummary: prepared.factsSummary,
          images: prepared.evidenceIndex.images,
          transcriptLines: prepared.transcriptLines
        })
        estimatedInputTokens = compiled.estimatedInputTokens

        if (compiled.needsSegmentation) {
          const segments = splitTranscriptIntoSegments(
            prepared.transcriptLines,
            Math.max(4_000, Math.floor(densitySpec.maxInputTokens * 0.45)),
            6
          )
          if (segments.length > 1) {
            segmentedAnalysis = true
            segmentCount = segments.length
            const segmentSummaries: string[] = []
            const focusHint =
              effectiveConfig.customContentPrompt?.trim() || strategy.defaultContentPrompt
            for (let i = 0; i < segments.length; i += 1) {
              checkCancelled()
              options.onProgress?.({
                runId,
                stage: 'analyzingSegments',
                label: `分段分析长群聊（${i + 1}/${segments.length}）`,
                completed: i,
                total: segments.length
              })
              const segUserPrompt = buildSegmentExtractionUserPrompt(
                i,
                segments.length,
                prepared.metadata.groupName,
                focusHint,
                segments[i]
              )
              const segRes = await runChat(`分段提炼 ${i + 1}/${segments.length}`, [
                { role: 'system', content: SEGMENT_EXTRACT_SYSTEM_PROMPT },
                { role: 'user', content: segUserPrompt }
              ])
              if (segRes.success && segRes.data) {
                segmentSummaries.push(segRes.data.trim())
              } else {
                prepared.warnings.push(`第 ${i + 1} 段提炼失败，已跳过该段摘要`)
              }
            }
            if (segmentSummaries.length > 0) {
              compiled = compileReportPrompts({
                config: effectiveConfig,
                groupName: prepared.metadata.groupName,
                dateRange: prepared.metadata.dateRange,
                messageCount: prepared.metadata.messageCount,
                activeUsers: prepared.metadata.activeUsers,
                factsSummary: prepared.factsSummary,
                images: prepared.evidenceIndex.images,
                segmentSummaries
              })
            }
          }
        }

        options.onProgress?.({ runId, stage: 'requestingModel', label: '调用模型生成 V2 日报' })
        const aiRes = await runChat(`AI 生成 V2（${modelDisplayName}）`, [
          { role: 'system', content: compiled.systemPrompt },
          { role: 'user', content: compiled.userPrompt }
        ])
        if (!aiRes.success || !aiRes.data) {
          return fail(aiRes.error || 'AI 生成失败', 'ai', aiRes.errorCode || 'AI_FAILED', {
            errorStatus: aiRes.errorStatus,
            errorType: aiRes.errorType
          })
        }

        const effectivePromptText =
          effectiveConfig.customContentPrompt?.trim() || strategy.defaultContentPrompt
        const configSnapshot: ReportGenerationConfigSnapshot = {
          strategyId: effectiveConfig.strategyId,
          strategyName: strategy.name,
          ...(effectiveConfig.presetId ? { presetId: effectiveConfig.presetId } : {}),
          ...(effectiveConfig.presetName ? { presetName: effectiveConfig.presetName } : {}),
          density: effectiveConfig.density,
          moduleMode: effectiveConfig.moduleMode,
          selectedModules: effectiveConfig.modules,
          effectiveAllowedBlocks: resolveEffectiveAllowedBlocks(effectiveConfig),
          contentPromptSnapshot: effectivePromptText,
          contentPromptHash: hashPromptText(effectivePromptText),
          themeId: effectiveConfig.themeId,
          textModelName: modelDisplayName,
          ...(visionDisplayName ? { visionModelName: visionDisplayName } : {}),
          segmentedAnalysis,
          segmentCount,
          showRepoUrlInFooter: effectiveConfig.showRepoUrlInFooter !== false
        }

        const assembleBase = {
          id: `doc_v2_${runId}`,
          config: effectiveConfig,
          configSnapshot,
          metaBase: {
            groupName: prepared.metadata.groupName,
            talker: prepared.metadata.talker,
            reportDate: prepared.metadata.reportDate,
            dateRange: prepared.metadata.dateRange,
            timeSpan: prepared.metadata.timeSpan,
            generatedAt: prepared.metadata.generatedAt,
            messageCount: prepared.metadata.messageCount,
            activeUsers: prepared.metadata.activeUsers,
            imageCount: prepared.metadata.imageCount || 0,
            voiceCount: prepared.metadata.voiceCount || 0,
            stickerCount: prepared.metadata.stickerCount || 0,
            recordNote: prepared.metadata.recordNote,
            footerNote: prepared.metadata.footerNote,
            heroParticipants: prepared.metadata.heroParticipants,
            ...(prepared.warnings.length ? { warnings: prepared.warnings } : {})
          },
          facts: prepared.facts,
          evidenceIndex: prepared.evidenceIndex
        }

        try {
          documentV2 = parseAndAssembleReportV2({
            ...assembleBase,
            rawLlmOutput: aiRes.data
          })
        } catch {
          options.onProgress?.({ runId, stage: 'repairingJson', label: '自动修复 V2 结构化格式' })
          const repaired = await runChat(`AI 修复 V2 JSON（${modelDisplayName}）`, [
            { role: 'system', content: compiled.repairSystemPrompt },
            { role: 'user', content: aiRes.data }
          ])
          if (repaired.success && repaired.data) {
            try {
              documentV2 = parseAndAssembleReportV2({
                ...assembleBase,
                rawLlmOutput: repaired.data
              })
            } catch {
              documentV2 = buildFallbackReportV2FromText(assembleBase, repaired.data)
            }
          } else {
            documentV2 = buildFallbackReportV2FromText(assembleBase, aiRes.data)
          }
        }

        const validation = validateReportDocumentV2(documentV2)
        if (!validation.valid) {
          return fail(
            `V2 日报结构校验失败：${validation.errors.join('；')}`,
            'report',
            'REPORT_GENERATION_FAILED'
          )
        }

        const projected = projectV2ToLegacyReport(documentV2)
        legacyReport = projected.report
        legacyMetadata = projected.metadata
      }

      // ---- 4. 可选兼容导出（失败时不覆盖已存在有效历史文件）----
      let htmlPath: string | undefined
      let pngPath: string | undefined
      let imageDataUrl: string | undefined
      if (!request.skipExport) {
        checkCancelled()
        options.onProgress?.({ runId, stage: 'exportingReport', label: '导出 HTML 与 PNG' })
        const exported = await trackStage('导出 HTML 与 PNG', () => {
          if (protocolVersion === 2 && documentV2 && !this.deps.exportReport) {
            return exportReportDocumentV2(documentV2, {
              themeId: documentV2.meta.generationConfig.themeId,
              showRepoUrlInFooter: documentV2.meta.generationConfig.showRepoUrlInFooter
            })
          }
          const exportFn = this.deps.exportReport || exportGroupReport
          return exportFn({
            report: legacyReport,
            metadata: legacyMetadata,
            ...(request.templateRef
              ? { templateRef: request.templateRef }
              : { templateId: request.templateId })
          })
        })
        checkCancelled()
        if (!exported.success || !exported.pngPath) {
          return fail(exported.error || '总结图片生成失败', 'report', 'REPORT_GENERATION_FAILED')
        }
        htmlPath = exported.htmlPath
        pngPath = exported.pngPath
        imageDataUrl = exported.imageDataUrl
      }

      options.onProgress?.({ runId, stage: 'completed', label: '日报生成完成' })
      return {
        success: true,
        runId,
        protocolVersion,
        groupName: legacyMetadata.groupName,
        contactId: contact.md5,
        htmlPath,
        pngPath,
        imageDataUrl,
        messageCount: messages.length,
        reportSnapshot: legacyReport,
        reportMetadata: legacyMetadata,
        ...(documentV2 ? { documentV2, digestMeta: documentV2.digestMeta } : {}),
        modelName: modelDisplayName,
        ...(visionDisplayName ? { imageModelName: visionDisplayName } : {}),
        tokenUsage,
        duration: Math.max(0, now() - startedAt),
        ...(prepared.warnings.length ? { warnings: prepared.warnings } : {}),
        telemetry: buildTelemetry()
      }
    } catch (error) {
      if (isAbortError(error) || controller.signal.aborted) {
        return fail(
          timedOut ? '日报生成超时' : '日报生成已取消',
          'ai',
          timedOut ? 'TIMEOUT' : 'CANCELLED'
        )
      }
      return fail(
        error instanceof Error ? error.message : String(error),
        'report',
        'REPORT_GENERATION_FAILED'
      )
    } finally {
      clearTimeout(timeoutTimer)
      if (options.signal) options.signal.removeEventListener('abort', onExternalAbort)
      this.activeRuns.delete(runId)
    }
  }
}

export const reportGenerationEngine = new ReportGenerationEngine()
