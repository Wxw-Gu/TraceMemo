import { app, safeStorage } from 'electron'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { AIProviderService } from '../services/ai-provider-service'
import {
  getChatDb,
  getSelfAccountInfo,
  isReady,
  listContacts,
  listMessagesAsync,
  resolveMd5,
  type FormattedMessage
} from '../services/chat-service'
import { imageInsightService } from '../services/image-insight-service'
import { ImageKeyConfigService } from '../services/image-key-config-service'
import { imageTextIndexService } from '../services/image-text-index-service'
import { personalWechatCapabilityService } from '../services/personal-wechat-capability-service'
import { htmlRenderService } from '../services/html-render-service'
import { loadSettings } from '../services/settings-store'
import { systemOcrService } from '../services/system-ocr-service'
import { TextToSpeechSettingsService } from '../services/text-to-speech-settings-service'
import { wechatActionGateway } from '../services/wechat-action-gateway'
import { ImageDecryptService } from '../image-decrypt-service'
import { VideoAssetService } from '../video-asset-service'
import { VoiceService } from '../voice-service'
import type { VoiceTranscriptionGateway } from '../voice-pipeline/voice-transcription-gateway'
import { ExtensionError } from '../../shared/extensions/errors'
import {
  decodeMessagesQueryCursor,
  type ExtensionMessageRef
} from '../../shared/extensions/media'
import type {
  ExtensionMessagesQueryRequest,
  ExtensionMessagesQueryResult,
  ExtensionQueriedMessage
} from '../../shared/extensions/rpc'
import { checkExtensionSendEntitlement } from './extension-entitlement'
import { ExtensionManager } from './extension-manager'
import {
  ExtensionMediaGateway,
  paginateQueriedMessages,
  type ResolvedExtensionMediaMessage
} from './extension-media-gateway'
import { ExtensionMessageRefSigner } from './extension-message-ref-signer'
import { getExtensionPaths } from './extension-paths'

let manager: ExtensionManager | null = null

/** 官方模板资源根目录；两者都不指向 `examples/extensions`——源码树不是运行时依赖。 */
function resolveTemplateRoot(): string {
  const override = process.env.TRACEMEMO_EXTENSION_TEMPLATES_DIR
  if (override && override.trim()) return path.resolve(override.trim())
  if (app.isPackaged) return path.join(process.resourcesPath, 'extension-templates')
  return path.join(app.getAppPath(), 'build', 'extension-templates')
}

export interface ExtensionSystemOptions {
  readMemory?: (id:string,account:string,req:import('../../shared/memory-profile').MemoryRead)=>unknown
  appVersion: string
  onChange: (extensionId: string, reason: string) => void
  getImageDecryptService?: () => ImageDecryptService | null
  voiceTranscriptionGateway?: Pick<VoiceTranscriptionGateway, 'transcribe' | 'snapshot'>
}

function decodeBase64DataUrl(value: string): { buffer: Buffer; mimeType: string } | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=]+)$/i.exec(value)
  if (!match) return null
  return { mimeType: match[1].toLowerCase(), buffer: Buffer.from(match[2], 'base64') }
}

/** 扩展系统的主进程接线。 */
export async function initExtensionSystem(options: ExtensionSystemOptions): Promise<void> {
  if (manager) return
  const ttsService = new TextToSpeechSettingsService()

  let fallbackImageService: ImageDecryptService | null = null
  let fallbackImageKey = ''
  let fallbackImageClient: ReturnType<
    NonNullable<ReturnType<typeof getChatDb>>['getWcdb4Client']
  > | null = null
  let cachedVoiceService: {
    client: ReturnType<NonNullable<ReturnType<typeof getChatDb>>['getWcdb4Client']>
    service: VoiceService
  } | null = null
  let cachedVideoService: {
    client: ReturnType<NonNullable<ReturnType<typeof getChatDb>>['getWcdb4Client']>
    service: VideoAssetService
  } | null = null

  const resolveImageDecryptService = (): ImageDecryptService | null => {
    const injected = options.getImageDecryptService?.()
    if (injected) return injected
    const imageConfig = new ImageKeyConfigService().getConfig()
    const aesKey = imageConfig.aesKey || ''
    const xorKey = imageConfig.xorKey || '0x40'
    if (!aesKey) return null
    const client = getChatDb()?.getWcdb4Client() || null
    const key = `${xorKey}:${aesKey}`
    if (
      !fallbackImageService ||
      fallbackImageKey !== key ||
      fallbackImageClient !== client
    ) {
      fallbackImageService = new ImageDecryptService(xorKey, aesKey, client, loadSettings().dbRoot)
      fallbackImageKey = key
      fallbackImageClient = client
    }
    return fallbackImageService
  }

  const resolveVoiceService = (): VoiceService | null => {
    const client = getChatDb()?.getWcdb4Client()
    if (!client) return null
    if (!cachedVoiceService || cachedVoiceService.client !== client) {
      cachedVoiceService = { client, service: new VoiceService(client) }
    }
    return cachedVoiceService.service
  }

  const resolveVideoService = (): VideoAssetService | null => {
    const client = getChatDb()?.getWcdb4Client()
    if (!client) return null
    if (!cachedVideoService || cachedVideoService.client !== client) {
      cachedVideoService = { client, service: new VideoAssetService(client) }
    }
    return cachedVideoService.service
  }

  const getAccountId = (): string => String(getSelfAccountInfo()?.wxid || '')
  const messageRefSigner = new ExtensionMessageRefSigner()

  manager = new ExtensionManager({
    paths: getExtensionPaths(),
    appVersion: options.appVersion,
    getCapability: () => personalWechatCapabilityService.getPersonalWechatSendCapability(),
    checkEntitlement: () => checkExtensionSendEntitlement(),
    executeAction: (request) => wechatActionGateway.execute(request),
    encodeMessageRef: (ref) => messageRefSigner.sign(ref),
    onAccountChanged: (accountId) => messageRefSigner.syncAccount(accountId),
    readMemory: options.readMemory,
    queryMessages: (request) =>
      queryConversationMessages(request, getAccountId(), (ref) => messageRefSigner.sign(ref)),
    createMediaGateway: ({ hasPermission, isConversationAllowed, getExtensionDataRoot }) =>
      new ExtensionMediaGateway({
        isDatabaseReady: () => {
          try {
            return isReady()
          } catch {
            return false
          }
        },
        getAccountId,
        getExtensionDataRoot,
        hasPermission,
        isConversationAllowed,
        verifySignedRef: (rawRef, expectedAccountId) =>
          messageRefSigner.verify(rawRef, expectedAccountId),
        resolveMessage: resolveMediaMessageByRef,
        readImageData: async (message, quality) => {
          const service = resolveImageDecryptService()
          if (!service) {
            throw new ExtensionError('CAPABILITY_UNAVAILABLE', '尚未配置图片解密密钥')
          }
          const primaryPath = await service.findImageFileAsync(
            message.image?.md5,
            message.image?.datName,
            {
              allowThumbnail: quality === 'thumbnail',
              sessionId: message.conversationId,
              createTime: message.createTimeSeconds
            }
          )
          const resolvedQuality: 'original' | 'thumbnail' = primaryPath
            ? quality
            : 'thumbnail'
          const filePath =
            primaryPath ||
            (quality === 'original'
              ? await service.findImageFileAsync(message.image?.md5, message.image?.datName, {
                  allowThumbnail: true,
                  sessionId: message.conversationId,
                  createTime: message.createTimeSeconds
                })
              : null)
          if (!filePath) return null
          const decoded = await service.decryptImageToBase64WithFallbackAsync(filePath, true)
          if (!decoded?.data) return null
          const parsed = decodeBase64DataUrl(decoded.data)
          if (!parsed) return null
          return {
            buffer: parsed.buffer,
            mimeType: parsed.mimeType,
            ...(message.image?.md5 ? { imageHash: message.image.md5.toLowerCase() } : {}),
            quality: resolvedQuality
          }
        },
        readVoiceData: async (message) => {
          const service = resolveVoiceService()
          if (!service) {
            throw new ExtensionError('DATABASE_NOT_READY', '微信数据库尚未连接')
          }
          const resolved = await service.resolveVoice(
            message.conversationId,
            message.localId ?? 0,
            message.createTimeSeconds,
            message.serverId
          )
          if (!resolved.success || !resolved.data) return null
          return {
            wavBuffer: Buffer.from(resolved.data, 'base64'),
            ...(message.voice?.durationSeconds
              ? { durationMs: Math.round(message.voice.durationSeconds * 1000) }
              : {})
          }
        },
        readVideoAsset: async (message) => {
          const service = resolveVideoService()
          if (!service) {
            throw new ExtensionError('DATABASE_NOT_READY', '微信数据库尚未连接')
          }
          const resolved = await service.resolve(message.video?.hashes ?? [], {
            createTime: message.createTimeSeconds,
            byteLength: message.video?.byteLength,
            duration: message.video?.duration,
            width: message.video?.width,
            height: message.video?.height
          })
          if (!resolved.success || !resolved.url) return null
          const filePath = service.pathForUrl(resolved.url)
          if (!filePath) return null
          const posterPath = resolved.poster ? service.pathForUrl(resolved.poster) : undefined
          return {
            filePath,
            ...(posterPath ? { posterPath } : {}),
            ...(message.video?.duration
              ? { durationMs: Math.round(message.video.duration * 1000) }
              : {}),
            ...(message.video?.width ? { width: message.video.width } : {}),
            ...(message.video?.height ? { height: message.video.height } : {})
          }
        },
        getCachedOcr: (conversationId, messageId) => {
          const entry = imageTextIndexService.getConversationOcr(conversationId).get(messageId)
          if (!entry) return null
          return { text: entry.text, language: null, engine: 'system-ocr' }
        },
        recognizeOcr: async (imageDataUrl, language) => {
          const result = await systemOcrService.recognize({
            imageDataUrl,
            ...(language ? { language } : {})
          })
          return {
            success: result.success,
            text: result.text,
            language: result.language,
            engine: result.engine,
            ...(result.error ? { error: result.error } : {})
          }
        },
        transcribeVoice: async (reference, opts) => {
          if (!options.voiceTranscriptionGateway) {
            throw new ExtensionError('CAPABILITY_UNAVAILABLE', '语音转写服务尚未初始化')
          }
          const outcomes = await options.voiceTranscriptionGateway.transcribe([reference], opts)
          if (!outcomes) return null
          return outcomes[0] ?? null
        },
        analyzeImage: async (input) => {
          const accountScope = createHash('sha256')
            .update(getAccountId() || 'unknown')
            .digest('hex')
            .slice(0, 12)
          if (!input.prompt) {
            const response = await imageInsightService.analyze({
              messageId: input.messageId,
              imageHash: `${accountScope}:${input.imageHash}`,
              imageDataUrl: input.imageDataUrl,
              sender: input.senderName,
              sentAt: input.sentAt,
              sessionId: input.conversationId,
              force: input.force
            })
            if (!response.success || !response.insight) {
              throw new ExtensionError(
                'CAPABILITY_UNAVAILABLE',
                response.error || 'AI 图片理解调用失败'
              )
            }
            return {
              description: response.insight.description,
              ...(response.insight.ocrText ? { ocrText: response.insight.ocrText } : {}),
              ...(response.insight.tags?.length ? { tags: response.insight.tags } : {}),
              ...(response.insight.category ? { category: response.insight.category } : {}),
              ...(response.insight.model ? { model: response.insight.model } : {}),
              cached: response.fromCache === true
            }
          }
          const provider = new AIProviderService()
          const runtime = provider.getVisionRuntimeConfig()
          if (!runtime.configured || !runtime.providerId || !runtime.model) {
            throw new ExtensionError('CAPABILITY_UNAVAILABLE', '尚未配置支持图片理解的 AI 模型')
          }
          const result = await provider.analyzeImage(
            [
              {
                role: 'user',
                content: [
                  { type: 'text', text: input.prompt },
                  { type: 'image', dataUrl: input.imageDataUrl }
                ]
              }
            ],
            { providerId: runtime.providerId, modelId: runtime.model }
          )
          if (!result.success || !result.data) {
            throw new ExtensionError('CAPABILITY_UNAVAILABLE', result.error || 'AI 图片理解调用失败')
          }
          return {
            description: result.data.trim(),
            model: runtime.modelName || runtime.model,
            cached: false
          }
        }
      }),
    renderHtmlToImage: (extensionId, extensionDataRoot, request) =>
      htmlRenderService.renderExtensionHtmlToPng({
        extensionId,
        html: request.html,
        css: request.css,
        extensionDataRoot,
        fileName: request.fileName,
        width: request.width,
        maxHeight: request.maxHeight,
        backgroundColor: request.backgroundColor,
        timeoutMs: request.timeoutMs
      }),
    listGroups: async () => {
      try {
        return listContacts()
          .filter((contact) => contact.type === 'group')
          .map((contact) => ({
            id: contact.m_nsUsrName,
            name: contact.m_nsNickName || contact.m_nsUsrName
          }))
      } catch {
        return []
      }
    },
    aiChat: chatWithConfiguredProvider,
    aiStatus: () => {
      // 只读「是否已配置 + 模型显示名」，不返回 key 或 endpoint。
      const config = new AIProviderService().getRuntimeConfig()
      return { configured: config.configured, modelName: config.modelName }
    },
    ttsStatus: async () => {
      const status = await ttsService.getVoiceStatus()
      return {
        configured: status.configured,
        model: status.model,
        selectedVoiceId: status.selectedVoiceId,
        selectedVoice: status.selectedVoice
          ? {
              id: status.selectedVoice.id,
              name: status.selectedVoice.name,
              description: status.selectedVoice.description,
              tags: status.selectedVoice.tags,
              languages: status.selectedVoice.languages,
              ...(status.selectedVoice.authorName
                ? { authorName: status.selectedVoice.authorName }
                : {}),
              ...(status.selectedVoice.previewUrl
                ? { previewUrl: status.selectedVoice.previewUrl }
                : {}),
              ...(status.selectedVoice.coverImage
                ? { coverImage: status.selectedVoice.coverImage }
                : {})
            }
          : null
      }
    },
    synthesizeVoice: async ({ text, voiceId }) => {
      const current = ttsService.get()
      const referenceId = String(voiceId || current.settings.selectedVoiceId || '').trim()
      if (!referenceId) {
        throw new ExtensionError('CAPABILITY_UNAVAILABLE', '请先在文字转语音设置中选择音色')
      }
      const synthesized = await ttsService.synthesize({ text, referenceId })
      if (!synthesized.success || !synthesized.filePath) {
        throw new ExtensionError(
          'CAPABILITY_UNAVAILABLE',
          synthesized.error || '文字转语音生成失败'
        )
      }
      return { filePath: synthesized.filePath }
    },
    cleanupVoice: (filePath) => {
      ttsService.removeGeneratedAudio(filePath)
    },
    getAccountId,
    getSelfUsernames: () => {
      try {
        return (getChatDb()?.getWcdb4Client()?.getMyUsernameCandidates?.() ?? []).filter(Boolean)
      } catch {
        return []
      }
    },
    isDatabaseReady: () => {
      try {
        return isReady()
      } catch {
        return false
      }
    },
    templatesRoot: resolveTemplateRoot(),
    secretCipher: {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plain: string) => safeStorage.encryptString(plain),
      decrypt: (payload: Buffer) => safeStorage.decryptString(payload)
    },
    onChange: (extensionId, reason) => options.onChange(extensionId, reason)
  })
  await manager.initialize()
}

export function getExtensionManager(): ExtensionManager {
  if (!manager) throw new Error('扩展系统尚未初始化')
  return manager
}

export function hasExtensionManager(): boolean {
  return manager !== null
}

export async function disposeExtensionSystem(): Promise<void> {
  const current = manager
  manager = null
  if (current) await current.dispose()
}

function normalizeQueriedMessageType(rawType: string | undefined): {
  type: string
  isTextLike: boolean
} {
  const value = String(rawType ?? '').trim()
  if (value === 'text' || value === '普通文本' || value === '1') {
    return { type: 'text', isTextLike: true }
  }
  if (value === '引用消息') {
    return { type: 'text', isTextLike: true }
  }
  if (value === '图片' || value === 'image') return { type: 'image', isTextLike: false }
  if (value === '语音' || value === 'voice') return { type: 'voice', isTextLike: false }
  if (value === '视频' || value === 'video') return { type: 'video', isTextLike: false }
  if (value === '表情包' || value === 'sticker') return { type: 'sticker', isTextLike: false }
  if (value === '系统消息' || value === 'system') return { type: 'system', isTextLike: false }
  return { type: value || 'other', isTextLike: false }
}

function toResolvedMediaMessage(
  conversationId: string,
  message: FormattedMessage
): ResolvedExtensionMediaMessage {
  const normalized = normalizeQueriedMessageType(message.type)
  const contentData = message.contentData
  const mediaType: ResolvedExtensionMediaMessage['type'] =
    normalized.type === 'image' || contentData?.type === 'image'
      ? 'image'
      : normalized.type === 'voice' || contentData?.type === 'voice'
        ? 'voice'
        : normalized.type === 'video' || contentData?.type === 'video'
          ? 'video'
          : 'other'

  const videoHashes =
    contentData?.type === 'video'
      ? [contentData.md5, contentData.newMd5, contentData.rawMd5]
          .map((item) => String(item || '').trim())
          .filter(Boolean)
      : []

  return {
    messageId: message.serverId || String(message.localId ?? message.id),
    ...(message.localId !== undefined ? { localId: message.localId } : {}),
    ...(message.serverId ? { serverId: message.serverId } : {}),
    conversationId,
    ...(message.name ? { senderName: message.name } : {}),
    type: mediaType,
    createTimeSeconds: message.createTime ?? 0,
    ...(contentData?.type === 'image'
      ? { image: { md5: contentData.md5, datName: contentData.datName } }
      : {}),
    ...(mediaType === 'voice'
      ? {
          voice: {
            durationSeconds:
              message.voiceDuration ??
              (contentData?.type === 'voice' ? contentData.duration : undefined)
          }
        }
      : {}),
    ...(contentData?.type === 'video'
      ? {
          video: {
            hashes: videoHashes,
            byteLength: contentData.byteLength,
            duration: contentData.duration,
            width: contentData.width,
            height: contentData.height
          }
        }
      : {})
  }
}

function matchesRef(message: FormattedMessage, ref: ExtensionMessageRef): boolean {
  const canonicalId = message.serverId || String(message.localId ?? message.id)
  if (canonicalId === ref.messageId) return true
  if (message.serverId && message.serverId === ref.messageId) return true
  if (ref.localId && message.localId !== undefined && String(message.localId) === ref.localId) {
    return true
  }
  if (message.localId !== undefined && String(message.localId) === ref.messageId) return true
  return message.id === ref.messageId
}

/** 结合 messageRef 的时间戳先查窄窗口，未命中再回退宽窗口，避免扫描整个会话。 */
async function resolveMediaMessageByRef(
  ref: ExtensionMessageRef
): Promise<ResolvedExtensionMediaMessage | null> {
  const contact = resolveMd5(ref.conversationId)
  if (!contact?.md5) return null
  const nowSec = Math.floor(Date.now() / 1000)
  const centerSec = ref.timestamp ? Math.floor(ref.timestamp / 1000) : nowSec
  const windows: Array<[number, number]> = ref.timestamp
    ? [
        [Math.max(0, centerSec - 15), centerSec + 15],
        [Math.max(0, centerSec - 300), centerSec + 300]
      ]
    : [[Math.max(0, nowSec - 86_400), nowSec + 60]]

  for (const [startSec, endSec] of windows) {
    const rows = await listMessagesAsync(contact.md5, startSec, endSec, undefined, '', 'unknown')
    const matched = rows.find((item) => matchesRef(item, ref))
    if (matched) return toResolvedMediaMessage(ref.conversationId, matched)
  }
  return null
}

async function fetchBoundedLatestMessages(
  md5: string,
  startSec: number,
  endSec: number,
  fetchLimit: number
): Promise<FormattedMessage[]> {
  if (endSec < 0 || startSec > endSec) return []
  if (endSec === 0) {
    const zeroRows = await listMessagesAsync(md5, 0, 1, undefined, '', 'unknown')
    return zeroRows.filter((msg) => Math.floor(msg.createTime ?? 0) === 0)
  }
  const latest = await listMessagesAsync(
    md5,
    startSec,
    endSec,
    { limit: fetchLimit },
    '',
    'unknown'
  )
  if (latest.length < fetchLimit) return latest

  const boundarySec = latest.reduce(
    (min, msg) => Math.min(min, Math.floor(msg.createTime ?? 0)),
    Number.POSITIVE_INFINITY
  )
  const strictlyNewer = latest.filter((msg) => Math.floor(msg.createTime ?? 0) > boundarySec)
  if (
    strictlyNewer.length >= fetchLimit ||
    !Number.isFinite(boundarySec) ||
    boundarySec < startSec
  ) {
    return latest
  }

  // Expand the full boundary second so (timestamp, messageId) ordering never
  // drops or skips same-second rows whose local_id order differs from messageId.
  const boundaryWindow =
    boundarySec > 0
      ? await listMessagesAsync(md5, boundarySec, boundarySec, undefined, '', 'unknown')
      : await listMessagesAsync(md5, 0, 1, undefined, '', 'unknown')
  const sameBoundary = boundaryWindow.filter(
    (msg) => Math.floor(msg.createTime ?? 0) === boundarySec
  )
  return [...sameBoundary, ...strictlyNewer]
}

export async function queryConversationMessages(
  request: ExtensionMessagesQueryRequest,
  accountId: string,
  encodeRef: (ref: ExtensionMessageRef) => string
): Promise<ExtensionMessagesQueryResult> {
  const contact = resolveMd5(request.conversationId)
  if (!contact?.md5) throw new ExtensionError('DATABASE_NOT_READY', '找不到该会话或数据库未连接')

  const decodedCursor = request.cursor ? decodeMessagesQueryCursor(request.cursor) : null
  if (
    (request.cursor && !decodedCursor) ||
    (decodedCursor && request.order && decodedCursor.order !== request.order) ||
    (decodedCursor && request.order === undefined && decodedCursor.order !== 'desc')
  ) {
    return paginateQueriedMessages([], request)
  }

  const nowMs = Date.now()
  const startSec =
    request.startTime !== undefined
      ? Math.max(0, Math.ceil(request.startTime / 1000))
      : Math.max(0, Math.floor((nowMs - 86_400_000) / 1000))
  const endSec =
    request.endTime !== undefined ? Math.floor(request.endTime / 1000) : Math.ceil(nowMs / 1000)

  if (endSec < 0 || startSec > endSec) {
    return paginateQueriedMessages([], request)
  }

  const hasTypeFilter =
    Array.isArray(request.types) && request.types.some((item) => String(item).trim().length > 0)
  const isReversePagination = request.order === undefined || request.order === 'desc'
  const effectiveLimit = Math.max(1, Math.min(Number(request.limit) || 50, 500))
  const fetchLimit = effectiveLimit + 1

  let rawMessages: FormattedMessage[]
  if (isReversePagination && !hasTypeFilter) {
    if (!decodedCursor) {
      rawMessages = await fetchBoundedLatestMessages(contact.md5, startSec, endSec, fetchLimit)
    } else {
      const cursorSec = Math.floor(decodedCursor.timestamp / 1000)
      if (cursorSec < startSec) {
        return paginateQueriedMessages([], request)
      }
      const cursorSecMessages =
        cursorSec <= endSec
          ? (cursorSec > 0
              ? await listMessagesAsync(contact.md5, cursorSec, cursorSec, undefined, '', 'unknown')
              : await listMessagesAsync(contact.md5, 0, 1, undefined, '', 'unknown')
            ).filter((msg) => Math.floor(msg.createTime ?? 0) === cursorSec)
          : []
      const qualifyingAtCursor = cursorSecMessages.filter((msg) => {
        const msgTimestamp = Math.round((msg.createTime ?? 0) * 1000)
        if (msgTimestamp !== decodedCursor.timestamp) return msgTimestamp < decodedCursor.timestamp
        const msgId = msg.serverId || String(msg.localId ?? msg.id)
        return msgId < decodedCursor.messageId
      }).length
      const remainingNeeded = fetchLimit - qualifyingAtCursor
      const olderEndSec = Math.min(endSec, cursorSec - 1)
      const olderMessages =
        remainingNeeded > 0 && olderEndSec >= startSec
          ? await fetchBoundedLatestMessages(contact.md5, startSec, olderEndSec, remainingNeeded)
          : []
      rawMessages = [...olderMessages, ...cursorSecMessages]
    }
  } else {
    rawMessages = await listMessagesAsync(
      contact.md5,
      startSec,
      Math.max(1, endSec),
      undefined,
      '',
      'unknown'
    )
  }
  const mapped: ExtensionQueriedMessage[] = rawMessages.map((message) => {
    const normalizedType = normalizeQueriedMessageType(message.type)
    const quoteText =
      message.contentData &&
      typeof message.contentData === 'object' &&
      message.contentData.type === 'quote' &&
      typeof message.contentData.content === 'string'
        ? message.contentData.content
        : ''
    const resolvedText = String(message.content || quoteText || '').trim()
    const messageId = message.serverId || String(message.localId ?? message.id)
    const timestamp = Math.round((message.createTime ?? 0) * 1000)
    const messageRef = encodeRef({
      accountId,
      conversationId: request.conversationId,
      messageId,
      ...(message.localId !== undefined ? { localId: String(message.localId) } : {}),
      timestamp
    })
    return {
      messageId,
      messageRef,
      conversationId: request.conversationId,
      ...(message.senderId ? { senderId: message.senderId } : {}),
      ...(message.name ? { senderName: message.name } : {}),
      isSelf: message.isSender === true,
      type: normalizedType.type,
      ...(normalizedType.isTextLike && resolvedText ? { text: resolvedText } : {}),
      timestamp
    }
  })
  return paginateQueriedMessages(mapped, request)
}

async function chatWithConfiguredProvider(
  messages: Array<{ role: string; content: string }>
): Promise<{ text: string }> {
  const result = await new AIProviderService().chat(messages)
  if (!result.success) {
    throw new ExtensionError('CAPABILITY_UNAVAILABLE', result.error || 'AI 调用失败')
  }
  return { text: result.data || '' }
}

export function extensionManagerForTests(value: ExtensionManager | null): void {
  manager = value
}
