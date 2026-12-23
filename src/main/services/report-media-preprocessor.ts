import type { Contact, Message } from '../../shared/types'
import type {
  GroupDailyReport,
  GroupReportMetadata,
  ReportFunBadge,
  ReportSpeakerRank,
  ReportVisionGalleryItem,
  ReportVoiceHighlight,
  ReportVoiceLeaderboardItem
} from '../../shared/group-report'
import { calculateImageHeatScore, isHotImageCandidate } from '../../shared/image-insight'
import type {
  ImageAnalysisRequest,
  ImageAnalysisResponse,
  ImageCandidate,
  ImageCandidateQuery
} from '../../shared/image-insight'
import type {
  VoiceMessageReference,
  VoiceModelStatus,
  VoiceRecognitionResult,
  VoiceTranscriptSnapshot
} from '../../shared/voice-recognition'
import type {
  ReportDocumentFacts,
  ReportEngineMediaStats,
  ReportEngineProgressEvent,
  ReportEvidenceImage,
  ReportEvidenceMessage,
  ReportMediaAnalysisConfig,
  TranscriptLineForReport
} from '../../shared/report-v2'
import {
  isInternalIdentifier,
  localDate,
  localTime,
  parseTimestamp,
  resolveVoiceDuration,
  summaryContent,
  summarySender
} from '../../renderer/src/utils/group-report-facts'
import type { ImageCandidateInput } from './image-insight-service'

export interface VoiceRecognitionAdapter {
  getModelStatus: () => Promise<VoiceModelStatus>
  getTranscriptSnapshot: (reference: VoiceMessageReference) => VoiceTranscriptSnapshot
  recognize: (reference: VoiceMessageReference) => Promise<VoiceRecognitionResult>
}

export interface ImageDecryptAdapter {
  findImageFile: (
    md5?: string,
    datName?: string,
    options?: { allowThumbnail?: boolean }
  ) => string | null
  decryptImageToBase64: (filePath: string) => string | null
}

export interface ImageInsightAdapter {
  listTopHotImages: (
    query: ImageCandidateQuery,
    inputs: ImageCandidateInput[]
  ) => Promise<ImageCandidate[]>
  analyze: (request: ImageAnalysisRequest) => Promise<ImageAnalysisResponse>
}

export interface PreprocessedReportInput {
  messages: Message[]
  metadata: GroupReportMetadata
  transcriptLines: TranscriptLineForReport[]
  facts: ReportDocumentFacts
  factsSummary: string
  media: GroupDailyReport['media']
  evidenceIndex: {
    avatars: Record<string, string | undefined>
    images: Record<string, ReportEvidenceImage>
    messages: Record<string, ReportEvidenceMessage>
  }
  mediaStats: ReportEngineMediaStats
  warnings: string[]
}

const isSystemMessage = (message: Message): boolean =>
  message.from === 'system' || message.type === '系统消息' || message.contentData?.type === 'system'

const truncate = (value: string, max = 48): string =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value

const toVoiceRef = (message: Message): VoiceMessageReference | null => {
  if (
    (message.type !== '语音' && message.contentData?.type !== 'voice') ||
    !message.sessionId ||
    message.localId === undefined ||
    !message.createTime
  ) {
    return null
  }
  return {
    sessionId: message.sessionId,
    localId: message.localId,
    createTime: message.createTime,
    svrId: message.serverId
  }
}

const throwIfAborted = (signal?: AbortSignal): void => {
  if (signal?.aborted) {
    const error = new Error('日报生成已取消')
    error.name = 'AbortError'
    throw error
  }
}

const buildImageFollowupStats = (
  messages: Message[],
  index: number,
  contact: Contact | null,
  isGroup: boolean
): { responseCount: number; participantCount: number; interactionCount: number } => {
  const baseTime = parseTimestamp(messages[index])
  const baseSender = summarySender(messages[index], contact, isGroup)
  const participants = new Set<string>()
  let responseCount = 0
  let interactionCount = 0

  for (let offset = index + 1; offset < messages.length && offset <= index + 8; offset += 1) {
    const candidate = messages[offset]
    const candidateTime = parseTimestamp(candidate)
    if (baseTime && candidateTime && candidateTime - baseTime > 20 * 60 * 1000) break
    if (isSystemMessage(candidate)) continue
    const sender = summarySender(candidate, contact, isGroup)
    if (sender !== baseSender) {
      responseCount += 1
      participants.add(sender)
    }
    if (candidate.contentData?.type === 'sticker' || candidate.contentData?.type === 'voice') {
      interactionCount += 1
    }
  }
  return { responseCount, participantCount: participants.size, interactionCount }
}

export async function preprocessMessagesForReport(args: {
  runId: string
  messages: Message[]
  contact: Contact | null
  isGroup: boolean
  mediaConfig: ReportMediaAnalysisConfig
  defaultMaxImages: number
  defaultMaxVoices: number
  visionModel?: { providerId?: string; modelId?: string }
  voiceAdapter?: VoiceRecognitionAdapter | null
  imageInsightAdapter?: ImageInsightAdapter | null
  imageDecryptAdapter?: ImageDecryptAdapter | null
  signal?: AbortSignal
  onProgress?: (event: ReportEngineProgressEvent) => void
}): Promise<PreprocessedReportInput> {
  const warnings: string[] = []
  const mediaStats: ReportEngineMediaStats = {
    voiceTotal: 0,
    voiceCacheHits: 0,
    voiceTranscribed: 0,
    voiceFailed: 0,
    voiceSkipped: 0,
    imageCandidates: 0,
    imageCacheHits: 0,
    imageAnalyzed: 0,
    imageFailed: 0
  }

  const processedMessages = args.messages.map((m) => ({ ...m }))

  // ---- 1. 主进程统一本地语音转写（支持独立开关、缓存复用、条数预算与失败降级）----
  const voiceItems = processedMessages
    .map((message, index) => ({ message, index, ref: toVoiceRef(message) }))
    .filter((item) => item.message.type === '语音' || item.message.contentData?.type === 'voice')
  mediaStats.voiceTotal = voiceItems.length

  const maxVoices = args.mediaConfig.maxVoiceCount ?? args.defaultMaxVoices
  if (voiceItems.length > 0 && args.mediaConfig.enableVoiceTranscription && maxVoices > 0) {
    if (!args.voiceAdapter) {
      mediaStats.voiceSkipped = voiceItems.length
      warnings.push('语音识别服务未初始化，已跳过语音转写并降级为时长统计')
    } else {
      const pending: typeof voiceItems = []
      let budgetUsed = 0
      args.onProgress?.({
        runId: args.runId,
        stage: 'transcribingVoice',
        label: '检查语音转写缓存',
        completed: 0,
        total: Math.min(voiceItems.length, maxVoices)
      })
      for (const item of voiceItems) {
        throwIfAborted(args.signal)
        const existing = item.message.voiceTranscript?.trim()
        if (existing) {
          mediaStats.voiceCacheHits += 1
          continue
        }
        if (!item.ref) {
          mediaStats.voiceFailed += 1
          continue
        }
        const cached = args.voiceAdapter.getTranscriptSnapshot(item.ref)
        if (cached?.state === 'transcribed' && cached.transcript?.trim()) {
          processedMessages[item.index].voiceTranscript = cached.transcript.trim()
          mediaStats.voiceCacheHits += 1
          continue
        }
        if (budgetUsed < maxVoices) {
          pending.push(item)
          budgetUsed += 1
        } else {
          mediaStats.voiceSkipped += 1
        }
      }

      if (pending.length > 0) {
        try {
          const status = await args.voiceAdapter.getModelStatus()
          if (status.state !== 'ready') {
            mediaStats.voiceSkipped += pending.length
            warnings.push('离线语音模型尚未就绪，未缓存的语音消息已降级跳过')
          } else {
            let done = 0
            for (const item of pending) {
              throwIfAborted(args.signal)
              try {
                const res = await args.voiceAdapter.recognize(item.ref!)
                const text = res.transcript?.trim()
                if (res.success && text) {
                  processedMessages[item.index].voiceTranscript = text
                  mediaStats.voiceTranscribed += 1
                } else {
                  mediaStats.voiceFailed += 1
                }
              } catch {
                mediaStats.voiceFailed += 1
              }
              done += 1
              args.onProgress?.({
                runId: args.runId,
                stage: 'transcribingVoice',
                label: '离线转写语音消息',
                completed: done,
                total: pending.length
              })
            }
          }
        } catch (error) {
          mediaStats.voiceSkipped += pending.length
          warnings.push(
            `语音模型状态检查失败，已降级跳过语音转写：${error instanceof Error ? error.message : String(error)}`
          )
        }
      }
    }
  } else if (voiceItems.length > 0) {
    mediaStats.voiceSkipped = voiceItems.length
  }

  // ---- 2. 确定性统计与消息证据提取 ----
  throwIfAborted(args.signal)
  const transcriptLines: TranscriptLineForReport[] = []
  const evidenceMessages: Record<string, ReportEvidenceMessage> = {}
  const speakerCounts = new Map<string, number>()
  const hourCounts = new Map<number, number>()
  const avatars: Record<string, string | undefined> = {}
  const voiceTotals = new Map<string, { count: number; duration: number }>()
  let imageCount = 0
  let stickerCount = 0
  let voiceCount = 0
  let voiceDurationSec = 0
  let firstTimestamp = Number.POSITIVE_INFINITY
  let lastTimestamp = Number.NEGATIVE_INFINITY

  for (const message of processedMessages) {
    const sender = summarySender(message, args.contact, args.isGroup)
    const content = summaryContent(message)
    const timestamp = parseTimestamp(message)
    if (Number.isFinite(timestamp) && timestamp > 0) {
      firstTimestamp = Math.min(firstTimestamp, timestamp)
      lastTimestamp = Math.max(lastTimestamp, timestamp)
      const hour = new Date(timestamp).getHours()
      hourCounts.set(hour, (hourCounts.get(hour) || 0) + 1)
    }
    transcriptLines.push({
      id: message.id,
      datetime: message.datetime,
      timestamp,
      sender,
      content
    })
    if (Object.keys(evidenceMessages).length < 500) {
      evidenceMessages[message.id] = {
        sender,
        time: timestamp ? localTime(timestamp) : message.datetime,
        excerpt: truncate(content, 120),
        messageType: message.type
      }
    }
    if (!isSystemMessage(message)) {
      speakerCounts.set(sender, (speakerCounts.get(sender) || 0) + 1)
      if (message.img && !avatars[sender]) avatars[sender] = message.img
    }
    if (message.contentData?.type === 'image') imageCount += 1
    if (message.contentData?.type === 'sticker') stickerCount += 1
    if (message.contentData?.type === 'voice' || message.type === '语音') {
      const duration = resolveVoiceDuration(message)
      voiceCount += 1
      voiceDurationSec += duration
      if (!isSystemMessage(message)) {
        const cur = voiceTotals.get(sender) || { count: 0, duration: 0 }
        cur.count += 1
        cur.duration += duration
        voiceTotals.set(sender, cur)
      }
    }
  }

  if (!Number.isFinite(firstTimestamp)) firstTimestamp = Date.now()
  if (!Number.isFinite(lastTimestamp)) lastTimestamp = firstTimestamp

  const topSpeakers: ReportSpeakerRank[] = Array.from(speakerCounts, ([name, count]) => ({
    name,
    count
  }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8)

  const hourlyActivity = Array.from(hourCounts, ([hour, count]) => ({ hour, count })).sort(
    (a, b) => a.hour - b.hour
  )

  const activeTimeline = [...hourlyActivity]
    .sort((a, b) => b.count - a.count)
    .slice(0, 4)
    .sort((a, b) => a.hour - b.hour)
    .map(
      ({ hour, count }) =>
        `${String(hour).padStart(2, '0')}:00-${String(hour).padStart(2, '0')}:59（${count}条）`
    )
    .join('、')

  const voiceLeaderboard: ReportVoiceLeaderboardItem[] = Array.from(
    voiceTotals,
    ([sender, value]) => ({
      sender,
      count: value.count,
      durationSec: value.duration
    })
  )
    .sort((a, b) => b.durationSec - a.durationSec || b.count - a.count)
    .slice(0, 5)

  // ---- 3. 主进程统一 AI 图片理解（独立开关、缓存复用、密度预算、失败降级）----
  const evidenceImages: Record<string, ReportEvidenceImage> = {}
  const visionGallery: ReportVisionGalleryItem[] = []
  const maxImages = args.mediaConfig.maxImageCount ?? args.defaultMaxImages

  if (
    imageCount > 0 &&
    args.mediaConfig.enableImageUnderstanding &&
    maxImages > 0 &&
    args.imageInsightAdapter
  ) {
    throwIfAborted(args.signal)
    args.onProgress?.({
      runId: args.runId,
      stage: 'selectingImages',
      label: '筛选热点图片'
    })
    const sessionId =
      processedMessages.find((m) => m.sessionId)?.sessionId || args.contact?.md5 || ''
    const rawInputs: ImageCandidateInput[] = processedMessages
      .map((message, index) => {
        if (message.contentData?.type !== 'image') return null
        const stats = buildImageFollowupStats(processedMessages, index, args.contact, args.isGroup)
        if (
          !isHotImageCandidate({
            responseCount: stats.responseCount,
            interactionCount: stats.participantCount
          })
        ) {
          return null
        }
        return {
          messageId: message.id,
          md5: message.contentData.md5,
          datName: message.contentData.datName,
          sessionId: message.sessionId || sessionId,
          sender: summarySender(message, args.contact, args.isGroup),
          sentAt: parseTimestamp(message),
          responseCount: stats.responseCount,
          interactionCount: stats.interactionCount,
          heatScore: calculateImageHeatScore({
            responseCount: stats.responseCount,
            interactionCount: stats.interactionCount
          })
        }
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item))
      .sort((a, b) => b.heatScore - a.heatScore)
      .slice(0, Math.max(6, maxImages * 2))

    try {
      const candidates = await args.imageInsightAdapter.listTopHotImages(
        {
          sessionId,
          startTime: firstTimestamp,
          endTime: lastTimestamp,
          limit: maxImages
        },
        rawInputs
      )
      mediaStats.imageCandidates = candidates.length

      if (candidates.length > 0) {
        let completed = 0
        args.onProgress?.({
          runId: args.runId,
          stage: 'recognizingImages',
          label: '识别热点图片',
          completed: 0,
          total: candidates.length
        })

        for (let idx = 0; idx < candidates.length; idx += 1) {
          throwIfAborted(args.signal)
          const candidate = candidates[idx]
          let insight = candidate.insight
          let imageDataUrl: string | undefined

          const loadDataUrl = (): string | undefined => {
            if (imageDataUrl) return imageDataUrl
            if (!args.imageDecryptAdapter) return undefined
            const filePath = args.imageDecryptAdapter.findImageFile(
              candidate.md5,
              candidate.datName,
              { allowThumbnail: true }
            )
            if (!filePath) return undefined
            imageDataUrl = args.imageDecryptAdapter.decryptImageToBase64(filePath) || undefined
            return imageDataUrl
          }

          if (insight) {
            mediaStats.imageCacheHits += 1
            loadDataUrl()
          } else {
            const dataUrl = loadDataUrl()
            if (!dataUrl) {
              mediaStats.imageFailed += 1
              warnings.push(
                `${candidate.sender} ${localTime(candidate.sentAt)} 的图片本机不可读，已跳过`
              )
            } else {
              const res = await args.imageInsightAdapter.analyze({
                imageHash: candidate.imageHash,
                imageDataUrl: dataUrl,
                messageId: candidate.messageId,
                sender: candidate.sender,
                sentAt: candidate.sentAt,
                sessionId: candidate.sessionId,
                providerId: args.visionModel?.providerId,
                modelId: args.visionModel?.modelId,
                force: false
              })
              if (res.success && res.insight) {
                insight = res.insight
                if (res.fromCache) mediaStats.imageCacheHits += 1
                else mediaStats.imageAnalyzed += 1
              } else {
                mediaStats.imageFailed += 1
                warnings.push(
                  `${candidate.sender} ${localTime(candidate.sentAt)} 图片识别失败：${res.error || '未返回结果'}`
                )
              }
            }
          }

          if (insight) {
            const ref = `img_${idx + 1}`
            evidenceImages[ref] = {
              imageHash: insight.imageHash,
              md5: candidate.md5,
              datName: candidate.datName,
              sender: insight.sender,
              time: localTime(insight.sentAt),
              aiDescription: insight.description,
              ocrText: insight.ocrText,
              tags: insight.tags || [],
              category: insight.category || 'other',
              importance: insight.importance || 'medium',
              ...(imageDataUrl ? { dataUrl: imageDataUrl } : {})
            }
            visionGallery.push({
              messageId: insight.messageId,
              imageHash: insight.imageHash,
              sender: insight.sender,
              time: localTime(insight.sentAt),
              description: insight.description,
              ocrText: insight.ocrText,
              tags: insight.tags || [],
              category: insight.category || 'other',
              importance: insight.importance || 'medium',
              sourceMessageIds: [insight.messageId],
              ...(imageDataUrl ? { imageUrl: imageDataUrl } : {})
            })
          }

          completed += 1
          args.onProgress?.({
            runId: args.runId,
            stage: 'recognizingImages',
            label: '识别热点图片',
            completed,
            total: candidates.length
          })
        }
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error
      warnings.push(
        `图片筛选与识别异常，已降级仅保留文字总结：${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  // ---- 4. 元数据与辅助媒体摘要 ----
  const startDate = localDate(firstTimestamp)
  const endDate = localDate(lastTimestamp)
  const sameDay = startDate === endDate
  const dateRange = sameDay
    ? `${startDate} ${localTime(firstTimestamp)}-${localTime(lastTimestamp)}`
    : `${startDate} ${localTime(firstTimestamp)} 至 ${endDate} ${localTime(lastTimestamp)}`
  const durationMs = Math.max(0, lastTimestamp - firstTimestamp)
  const durationHours = durationMs / 3_600_000
  const timeSpan = sameDay
    ? durationHours < 1
      ? `${Math.max(1, Math.round(durationMs / 60_000))} min`
      : `${Math.max(1, Math.ceil(durationHours))} h`
    : `${Math.max(1, Math.ceil(durationMs / 86_400_000))} d`

  const contactName = args.contact?.m_nsNickName || ''
  const groupName = contactName && !isInternalIdentifier(contactName) ? contactName : '未命名会话'

  const voiceHighlights: ReportVoiceHighlight[] = []
  if (voiceLeaderboard[0]) {
    voiceHighlights.push({
      title: '语音输出王',
      sender: voiceLeaderboard[0].sender,
      note: `共发送 ${voiceLeaderboard[0].count} 条语音，累计 ${Math.round(voiceLeaderboard[0].durationSec)} 秒。`
    })
  }
  const funBadges: ReportFunBadge[] = []
  if (topSpeakers[0]) {
    funBadges.push({
      title: '高能输出王',
      owner: topSpeakers[0].name,
      note: `共发送 ${topSpeakers[0].count} 条消息。`
    })
  }
  if (visionGallery[0]) {
    funBadges.push({
      title: '图片话题王',
      owner: visionGallery[0].sender,
      note: `${visionGallery[0].time} 的热点图片进入 AI 识别精选。`
    })
  }

  const footerNote = visionGallery.length
    ? `基于已读取聊天记录生成；其中 ${visionGallery.length} 张热点图片已由视觉模型识别。`
    : '基于已读取聊天记录生成；未识别的图片与表情仅按类型与上下文统计。'

  const metadata: GroupReportMetadata = {
    groupName,
    reportDate: sameDay ? startDate : `${startDate}_to_${endDate}`,
    dateRange,
    messageCount: transcriptLines.length,
    activeUsers: speakerCounts.size,
    imageCount,
    voiceCount,
    stickerCount,
    mediaMessageCount: imageCount + voiceCount + stickerCount,
    timeSpan,
    generatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    recordNote: `基于 TraceMemo 已加载的 ${transcriptLines.length} 条记录`,
    footerNote,
    heroParticipants: topSpeakers.slice(0, 4).map((s) => s.name),
    avatars,
    reportMode: 'full',
    ...(args.contact?.m_nsUsrName ? { talker: args.contact.m_nsUsrName } : {}),
    ...(warnings.length ? { warnings } : {})
  }

  const factsSummary = [
    `消息统计：共 ${transcriptLines.length} 条，活跃成员 ${speakerCounts.size} 人，图片 ${imageCount} 张，表情 ${stickerCount} 条，语音 ${voiceCount} 条（累计 ${Math.round(voiceDurationSec)} 秒）。`,
    activeTimeline ? `活跃时段：${activeTimeline}` : '',
    topSpeakers.length
      ? `发言排行：${topSpeakers
          .slice(0, 5)
          .map((s) => `${s.name} ${s.count} 条`)
          .join('；')}`
      : '',
    voiceLeaderboard.length
      ? `语音榜：${voiceLeaderboard
          .slice(0, 3)
          .map((v) => `${v.sender} ${v.count} 条 / ${Math.round(v.durationSec)} 秒`)
          .join('；')}`
      : ''
  ]
    .filter(Boolean)
    .join('\n')

  return {
    messages: processedMessages,
    metadata,
    transcriptLines,
    facts: {
      topSpeakers: topSpeakers.slice(0, 5),
      hourlyActivity,
      activeTimeline,
      voiceLeaderboard
    },
    factsSummary,
    media: {
      gallery: [],
      visionGallery,
      voiceHighlights,
      funBadges
    },
    evidenceIndex: {
      avatars,
      images: evidenceImages,
      messages: evidenceMessages
    },
    mediaStats,
    warnings
  }
}
