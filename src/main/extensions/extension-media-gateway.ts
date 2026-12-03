import fs from 'fs-extra'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { ExtensionError, toExtensionErrorPayload } from '../../shared/extensions/errors'
import type { ExtensionPermission } from '../../shared/extensions/permissions'
import {
  decodeExtensionMessageRef,
  decodeMessagesQueryCursor,
  encodeMessagesQueryCursor,
  type ExtensionMediaAnalyzeImageRequest,
  type ExtensionMediaAnalyzeImageResult,
  type ExtensionMediaBatchItem,
  type ExtensionMediaBatchItemResult,
  type ExtensionMediaBatchOperation,
  type ExtensionMediaBatchRequest,
  type ExtensionMediaBatchResult,
  type ExtensionMediaOcrImageRequest,
  type ExtensionMediaOcrImageResult,
  type ExtensionMediaReadImageRequest,
  type ExtensionMediaReadImageResult,
  type ExtensionMediaReadVideoRequest,
  type ExtensionMediaReadVideoResult,
  type ExtensionMediaReadVoiceRequest,
  type ExtensionMediaReadVoiceResult,
  type ExtensionMediaTranscribeVoiceRequest,
  type ExtensionMediaTranscribeVoiceResult,
  type ExtensionMessageRef
} from '../../shared/extensions/media'
import type {
  ExtensionMessagesQueryRequest,
  ExtensionMessagesQueryResult,
  ExtensionQueriedMessage
} from '../../shared/extensions/rpc'
import type { VoiceMessageReference } from '../../shared/voice-recognition'
import type { VoiceTranscriptionOutcome } from '../voice-pipeline/voice-transcription-gateway'
import { isPathInside } from './extension-paths'
import { buildExtensionPrivateMediaPreviewUrl } from './extension-protocol'

const DEFAULT_GLOBAL_CONCURRENCY = 4
const DEFAULT_PER_EXTENSION_CONCURRENCY = 2
const DEFAULT_MAX_BATCH_ITEMS = 20
const DEFAULT_MAX_VIDEO_BYTES = 100 * 1024 * 1024
const DEFAULT_CACHE_ENTRIES = 128
const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000
const DEFAULT_TRANSCRIBE_WAIT_MS = 12_000
const MAX_TRANSCRIBE_WAIT_MS = 25_000

const DEFAULT_TIMEOUTS_MS: Record<ExtensionMediaBatchOperation, number> = {
  readImage: 15_000,
  readVoice: 20_000,
  readVideo: 30_000,
  ocrImage: 25_000,
  transcribeVoice: 30_000,
  analyzeImage: 60_000
}

const OP_REQUIRED_PERMISSION: Record<ExtensionMediaBatchOperation, ExtensionPermission> = {
  readImage: 'media.read',
  readVoice: 'media.read',
  readVideo: 'media.read',
  ocrImage: 'media.ocr',
  transcribeVoice: 'media.transcribe',
  analyzeImage: 'ai.vision'
}

export interface ResolvedExtensionMediaMessage {
  messageId: string
  localId?: number
  serverId?: string
  conversationId: string
  senderName?: string
  type: 'image' | 'voice' | 'video' | 'other'
  /** epoch 秒。 */
  createTimeSeconds: number
  image?: { md5?: string; datName?: string }
  voice?: { durationSeconds?: number }
  video?: {
    hashes: string[]
    byteLength?: number
    duration?: number
    width?: number
    height?: number
  }
}

export interface ExtensionMediaGatewayDependencies {
  isDatabaseReady: () => boolean
  getAccountId: () => string
  getExtensionDataRoot: (extensionId: string) => string
  hasPermission: (extensionId: string, permission: ExtensionPermission) => boolean
  /** 校验扩展是否允许访问目标会话（manifest.subscriptions.conversationIds 约束）。 */
  isConversationAllowed?: (extensionId: string, conversationId: string) => boolean
  /** messageRef 验签；不配置就退化为只解码不校验，伪造与切号前旧引用都会放行。 */
  verifySignedRef?: (rawRef: unknown, expectedAccountId: string) => ExtensionMessageRef | null
  resolveMessage: (ref: ExtensionMessageRef) => Promise<ResolvedExtensionMediaMessage | null>
  readImageData: (
    message: ResolvedExtensionMediaMessage,
    quality: 'original' | 'thumbnail'
  ) => Promise<{
    buffer: Buffer
    mimeType: string
    imageHash?: string
    quality: 'original' | 'thumbnail'
  } | null>
  readVoiceData: (
    message: ResolvedExtensionMediaMessage
  ) => Promise<{ wavBuffer: Buffer; durationMs?: number } | null>
  readVideoAsset: (message: ResolvedExtensionMediaMessage) => Promise<{
    filePath: string
    posterPath?: string
    durationMs?: number
    width?: number
    height?: number
  } | null>
  getCachedOcr?: (
    conversationId: string,
    messageId: string
  ) => { text: string; language?: string | null; engine?: string } | null
  recognizeOcr: (
    imageDataUrl: string,
    language?: string
  ) => Promise<{
    success: boolean
    text: string
    language: string | null
    engine: string
    error?: string
  }>
  transcribeVoice: (
    reference: VoiceMessageReference,
    options: { force?: boolean; waitMs: number }
  ) => Promise<VoiceTranscriptionOutcome | null>
  analyzeImage: (input: {
    messageId: string
    conversationId: string
    senderName: string
    sentAt: number
    imageHash: string
    imageDataUrl: string
    prompt?: string
    force?: boolean
  }) => Promise<{
    description: string
    ocrText?: string
    tags?: string[]
    category?: string
    model?: string
    cached?: boolean
  }>
  maxGlobalConcurrent?: number
  maxPerExtensionConcurrent?: number
  maxBatchItems?: number
  maxVideoBytes?: number
  cacheTtlMs?: number
  timeoutsMs?: Partial<Record<ExtensionMediaBatchOperation, number>>
  now?: () => number
}

interface CacheEntry<T> {
  value: T
  at: number
}

function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

function extensionForImageMime(mimeType: string): string {
  const normalized = mimeType.toLowerCase()
  if (normalized.includes('png')) return '.png'
  if (normalized.includes('webp')) return '.webp'
  if (normalized.includes('gif')) return '.gif'
  if (normalized.includes('bmp')) return '.bmp'
  return '.jpg'
}

/** 避免底层异常把本机目录或密钥原样回传给扩展。 */
function sanitizeMediaErrorMessage(message: string): string {
  return String(message || '媒体处理失败')
    .replace(/[A-Za-z]:\\[^\s'"]+/g, '<path>')
    .replace(/\/(?:Users|home|var|tmp|private|Library|Volumes)\/[^\s'"]+/g, '<path>')
    .replace(/\b(aesKey|xorKey|apiKey|token|secret)\s*[:=]\s*\S+/gi, '$1=***')
    .slice(0, 200)
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new ExtensionError('ACTION_TIMEOUT', '媒体处理超时'))
    }, timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

/**
 * 扩展媒体与按需解析入口：账号隔离、权限、缓存边界与并发上限一律在主进程校验，
 * 底层复用主程序已有的图片解密、语音转写、系统 OCR 与视觉模型。
 */
export class ExtensionMediaGateway {
  private readonly maxGlobal: number
  private readonly maxPerExtension: number
  private readonly maxBatchItems: number
  private readonly maxVideoBytes: number
  private readonly cacheTtlMs: number
  private readonly timeouts: Record<ExtensionMediaBatchOperation, number>
  private readonly now: () => number

  private activeGlobal = 0
  private readonly activeByExtension = new Map<string, number>()
  private readonly inFlight = new Map<string, Promise<unknown>>()
  private readonly ocrCache = new Map<string, CacheEntry<Omit<ExtensionMediaOcrImageResult, 'messageRef' | 'cached'>>>()
  private readonly visionCache = new Map<
    string,
    CacheEntry<Omit<ExtensionMediaAnalyzeImageResult, 'messageRef' | 'cached'>>
  >()
  private lastAccountId = ''

  constructor(private readonly deps: ExtensionMediaGatewayDependencies) {
    this.maxGlobal = Math.max(1, deps.maxGlobalConcurrent ?? DEFAULT_GLOBAL_CONCURRENCY)
    this.maxPerExtension = Math.max(
      1,
      deps.maxPerExtensionConcurrent ?? DEFAULT_PER_EXTENSION_CONCURRENCY
    )
    this.maxBatchItems = Math.max(1, deps.maxBatchItems ?? DEFAULT_MAX_BATCH_ITEMS)
    this.maxVideoBytes = Math.max(1024, deps.maxVideoBytes ?? DEFAULT_MAX_VIDEO_BYTES)
    this.cacheTtlMs = Math.max(1_000, deps.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS)
    this.timeouts = { ...DEFAULT_TIMEOUTS_MS, ...(deps.timeoutsMs ?? {}) }
    this.now = deps.now ?? (() => Date.now())
  }

  async readImage(
    extensionId: string,
    request: ExtensionMediaReadImageRequest
  ): Promise<ExtensionMediaReadImageResult> {
    this.assertPermission(extensionId, 'media.read')
    const { ref, accountId } = this.verifyRef(extensionId, request?.messageRef)
    const quality: 'original' | 'thumbnail' =
      request?.quality === 'thumbnail' ? 'thumbnail' : 'original'

    const dedupeKey = `${accountId}:${extensionId}:readImage:${ref.conversationId}:${ref.messageId}:${quality}`
    return this.runGuarded(extensionId, 'readImage', dedupeKey, async () => {
      const message = await this.requireTypedMessage(ref, 'image')
      const data = await this.deps.readImageData(message, quality)
      if (!data || data.buffer.length === 0) {
        throw new ExtensionError('MEDIA_NOT_FOUND', '找不到该图片消息的本地文件')
      }
      const sha256 = sha256Hex(data.buffer)
      const shortHash = sha256.slice(0, 32)
      const ext = extensionForImageMime(data.mimeType)
      const written = await this.writeCachedMediaFile(
        extensionId,
        accountId,
        'images',
        `${shortHash}_${data.quality}${ext}`,
        data.buffer
      )
      const previewUrl = buildExtensionPrivateMediaPreviewUrl(
        extensionId,
        this.deps.getExtensionDataRoot(extensionId),
        written.filePath
      )
      return {
        messageRef: request.messageRef,
        mimeType: data.mimeType,
        bytes: data.buffer.length,
        sha256,
        path: written.filePath,
        ...(previewUrl ? { previewUrl } : {}),
        quality: data.quality,
        cached: written.cached
      }
    })
  }

  async readVoice(
    extensionId: string,
    request: ExtensionMediaReadVoiceRequest
  ): Promise<ExtensionMediaReadVoiceResult> {
    this.assertPermission(extensionId, 'media.read')
    const { ref, accountId } = this.verifyRef(extensionId, request?.messageRef)
    const dedupeKey = `${accountId}:${extensionId}:readVoice:${ref.conversationId}:${ref.messageId}`
    return this.runGuarded(extensionId, 'readVoice', dedupeKey, async () => {
      const message = await this.requireTypedMessage(ref, 'voice')
      const voice = await this.deps.readVoiceData(message)
      if (!voice || voice.wavBuffer.length === 0) {
        throw new ExtensionError('MEDIA_NOT_FOUND', '找不到该语音消息的音频数据')
      }
      const sha256 = sha256Hex(voice.wavBuffer)
      const shortHash = sha256.slice(0, 32)
      const written = await this.writeCachedMediaFile(
        extensionId,
        accountId,
        'voices',
        `${shortHash}.wav`,
        voice.wavBuffer
      )
      const previewUrl = buildExtensionPrivateMediaPreviewUrl(
        extensionId,
        this.deps.getExtensionDataRoot(extensionId),
        written.filePath
      )
      const durationMs =
        voice.durationMs ??
        (message.voice?.durationSeconds ? Math.round(message.voice.durationSeconds * 1000) : undefined)
      return {
        messageRef: request.messageRef,
        mimeType: 'audio/wav',
        bytes: voice.wavBuffer.length,
        sha256,
        ...(durationMs !== undefined ? { durationMs } : {}),
        path: written.filePath,
        ...(previewUrl ? { previewUrl } : {}),
        cached: written.cached
      }
    })
  }

  async readVideo(
    extensionId: string,
    request: ExtensionMediaReadVideoRequest
  ): Promise<ExtensionMediaReadVideoResult> {
    this.assertPermission(extensionId, 'media.read')
    const { ref, accountId } = this.verifyRef(extensionId, request?.messageRef)
    const dedupeKey = `${accountId}:${extensionId}:readVideo:${ref.conversationId}:${ref.messageId}`
    return this.runGuarded(extensionId, 'readVideo', dedupeKey, async () => {
      const message = await this.requireTypedMessage(ref, 'video')
      const asset = await this.deps.readVideoAsset(message)
      if (!asset?.filePath || !(await fs.pathExists(asset.filePath))) {
        throw new ExtensionError('MEDIA_NOT_FOUND', '本地未找到该视频文件')
      }
      const stat = await fs.stat(asset.filePath)
      if (!stat.isFile() || stat.size <= 0) {
        throw new ExtensionError('MEDIA_NOT_FOUND', '本地视频文件无效')
      }
      if (stat.size > this.maxVideoBytes) {
        throw new ExtensionError('STORAGE_LIMIT_EXCEEDED', '视频体积超出单文件上限')
      }
      const videoBuffer = await fs.readFile(asset.filePath)
      const sha256 = sha256Hex(videoBuffer)
      const shortHash = sha256.slice(0, 32)
      const written = await this.writeCachedMediaFile(
        extensionId,
        accountId,
        'videos',
        `${shortHash}.mp4`,
        videoBuffer
      )
      const dataRoot = this.deps.getExtensionDataRoot(extensionId)
      const previewUrl = buildExtensionPrivateMediaPreviewUrl(extensionId, dataRoot, written.filePath)
      let posterPath: string | undefined
      let posterPreviewUrl: string | undefined
      if (asset.posterPath && (await fs.pathExists(asset.posterPath))) {
        try {
          const posterBuffer = await fs.readFile(asset.posterPath)
          if (posterBuffer.length > 0 && posterBuffer.length <= 10 * 1024 * 1024) {
            const posterWritten = await this.writeCachedMediaFile(
              extensionId,
              accountId,
              'videos',
              `${shortHash}_poster.jpg`,
              posterBuffer
            )
            posterPath = posterWritten.filePath
            posterPreviewUrl = buildExtensionPrivateMediaPreviewUrl(
              extensionId,
              dataRoot,
              posterWritten.filePath
            )
          }
        } catch {
          posterPath = undefined
          posterPreviewUrl = undefined
        }
      }
      const durationMs =
        asset.durationMs ??
        (message.video?.duration ? Math.round(message.video.duration * 1000) : undefined)
      return {
        messageRef: request.messageRef,
        mimeType: 'video/mp4',
        bytes: videoBuffer.length,
        sha256,
        path: written.filePath,
        ...(previewUrl ? { previewUrl } : {}),
        ...(posterPath ? { posterPath } : {}),
        ...(posterPreviewUrl ? { posterPreviewUrl } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(asset.width ?? message.video?.width ? { width: asset.width ?? message.video?.width } : {}),
        ...(asset.height ?? message.video?.height
          ? { height: asset.height ?? message.video?.height }
          : {}),
        cached: written.cached
      }
    })
  }

  async ocrImage(
    extensionId: string,
    request: ExtensionMediaOcrImageRequest
  ): Promise<ExtensionMediaOcrImageResult> {
    this.assertPermission(extensionId, 'media.ocr')
    const { ref, accountId } = this.verifyRef(extensionId, request?.messageRef)
    const language = typeof request?.language === 'string' ? request.language.trim().slice(0, 32) : ''
    const force = request?.force === true
    const cacheKey = `${accountId}:${ref.conversationId}:${ref.messageId}:${language || 'auto'}`

    if (!force) {
      const memHit = this.readCache(this.ocrCache, cacheKey)
      if (memHit) {
        return { messageRef: request.messageRef, ...memHit, cached: true }
      }
    }

    const dedupeKey = `${accountId}:ocrImage:${ref.conversationId}:${ref.messageId}:${language || 'auto'}:${force ? '1' : '0'}`
    return this.runGuarded(extensionId, 'ocrImage', dedupeKey, async () => {
      const message = await this.requireTypedMessage(ref, 'image')
      if (!force && !language && this.deps.getCachedOcr) {
        const indexed = this.deps.getCachedOcr(message.conversationId, message.messageId)
        if (indexed && typeof indexed.text === 'string') {
          const payload = {
            text: indexed.text,
            language: indexed.language ?? null,
            engine: indexed.engine || 'system-ocr'
          }
          this.writeCache(this.ocrCache, cacheKey, payload)
          return {
            messageRef: request.messageRef,
            ...payload,
            cached: true
          }
        }
      }
      const data = await this.deps.readImageData(message, 'original')
      if (!data || data.buffer.length === 0) {
        throw new ExtensionError('MEDIA_NOT_FOUND', '找不到该图片消息的本地文件')
      }
      const dataUrl = `data:${data.mimeType};base64,${data.buffer.toString('base64')}`
      const ocr = await this.deps.recognizeOcr(dataUrl, language || undefined)
      if (!ocr.success) {
        throw new ExtensionError(
          'CAPABILITY_UNAVAILABLE',
          sanitizeMediaErrorMessage(ocr.error || '本地图片文字识别失败')
        )
      }
      const payload = {
        text: ocr.text,
        language: ocr.language,
        engine: ocr.engine
      }
      this.writeCache(this.ocrCache, cacheKey, payload)
      return {
        messageRef: request.messageRef,
        ...payload,
        cached: false
      }
    })
  }

  async transcribeVoice(
    extensionId: string,
    request: ExtensionMediaTranscribeVoiceRequest
  ): Promise<ExtensionMediaTranscribeVoiceResult> {
    this.assertPermission(extensionId, 'media.transcribe')
    const { ref, accountId } = this.verifyRef(extensionId, request?.messageRef)
    const force = request?.force === true
    const waitMs = Math.max(
      0,
      Math.min(
        Number.isFinite(Number(request?.waitMs))
          ? Math.trunc(Number(request.waitMs))
          : DEFAULT_TRANSCRIBE_WAIT_MS,
        MAX_TRANSCRIBE_WAIT_MS
      )
    )
    const dedupeKey = `${accountId}:transcribeVoice:${ref.conversationId}:${ref.messageId}:${force ? '1' : '0'}`
    return this.runGuarded(extensionId, 'transcribeVoice', dedupeKey, async () => {
      const message = await this.requireTypedMessage(ref, 'voice')
      const localId =
        message.localId ?? (ref.localId && /^\d+$/.test(ref.localId) ? Number(ref.localId) : 0)
      const voiceRef: VoiceMessageReference = {
        sessionId: message.conversationId,
        localId,
        createTime: message.createTimeSeconds,
        ...(message.serverId ? { svrId: message.serverId } : {}),
        ...(message.voice?.durationSeconds
          ? { durationSeconds: message.voice.durationSeconds }
          : {})
      }
      const outcome = await this.deps.transcribeVoice(voiceRef, { force, waitMs })
      if (!outcome) {
        throw new ExtensionError('CONCURRENCY_LIMITED', '语音转写队列已满，请稍后再试')
      }
      if (outcome.state === 'transcribed') {
        return {
          messageRef: request.messageRef,
          state: 'transcribed',
          transcript: outcome.transcript,
          ...(outcome.durationMs !== undefined ? { durationMs: outcome.durationMs } : {}),
          cached: outcome.cached
        }
      }
      if (outcome.state === 'pending') {
        return {
          messageRef: request.messageRef,
          state: 'pending',
          cached: false
        }
      }
      return {
        messageRef: request.messageRef,
        state: 'failed',
        cached: false,
        error: sanitizeMediaErrorMessage(outcome.error)
      }
    })
  }

  async analyzeImage(
    extensionId: string,
    request: ExtensionMediaAnalyzeImageRequest
  ): Promise<ExtensionMediaAnalyzeImageResult> {
    this.assertPermission(extensionId, 'ai.vision')
    const { ref, accountId } = this.verifyRef(extensionId, request?.messageRef)
    const prompt = typeof request?.prompt === 'string' ? request.prompt.trim().slice(0, 1000) : ''
    const force = request?.force === true
    const promptHash = prompt ? createHash('sha256').update(prompt).digest('hex').slice(0, 16) : 'default'
    const cacheKey = `${accountId}:${ref.conversationId}:${ref.messageId}:${promptHash}`

    if (!force) {
      const memHit = this.readCache(this.visionCache, cacheKey)
      if (memHit) {
        return { messageRef: request.messageRef, ...memHit, cached: true }
      }
    }

    const dedupeKey = `${accountId}:analyzeImage:${ref.conversationId}:${ref.messageId}:${promptHash}:${force ? '1' : '0'}`
    return this.runGuarded(extensionId, 'analyzeImage', dedupeKey, async () => {
      const message = await this.requireTypedMessage(ref, 'image')
      const data = await this.deps.readImageData(message, 'original')
      if (!data || data.buffer.length === 0) {
        throw new ExtensionError('MEDIA_NOT_FOUND', '找不到该图片消息的本地文件')
      }
      const imageHash = data.imageHash || `sha256:${sha256Hex(data.buffer).slice(0, 32)}`
      const imageDataUrl = `data:${data.mimeType};base64,${data.buffer.toString('base64')}`
      const analyzed = await this.deps.analyzeImage({
        messageId: message.messageId,
        conversationId: message.conversationId,
        senderName: message.senderName || '联系人',
        sentAt: Math.round(message.createTimeSeconds * 1000),
        imageHash,
        imageDataUrl,
        ...(prompt ? { prompt } : {}),
        force
      })
      const payload = {
        description: analyzed.description,
        ...(analyzed.ocrText ? { ocrText: analyzed.ocrText } : {}),
        ...(analyzed.tags?.length ? { tags: analyzed.tags } : {}),
        ...(analyzed.category ? { category: analyzed.category } : {}),
        ...(analyzed.model ? { model: analyzed.model } : {})
      }
      this.writeCache(this.visionCache, cacheKey, payload)
      return {
        messageRef: request.messageRef,
        ...payload,
        cached: analyzed.cached === true
      }
    })
  }

  async batch(
    extensionId: string,
    request: ExtensionMediaBatchRequest
  ): Promise<ExtensionMediaBatchResult> {
    const items = Array.isArray(request?.items) ? request.items : null
    if (!items || items.length === 0) {
      throw new ExtensionError('INVALID_REQUEST', 'batch.items 不能为空')
    }
    if (items.length > this.maxBatchItems) {
      throw new ExtensionError(
        'INVALID_REQUEST',
        `单次批量处理最多支持 ${this.maxBatchItems} 项`
      )
    }
    const requestedConcurrency = Number(request?.concurrency)
    const workerLimit = Math.max(
      1,
      Math.min(
        Number.isFinite(requestedConcurrency) ? Math.trunc(requestedConcurrency) : 2,
        this.maxPerExtension,
        4
      )
    )

    const results: ExtensionMediaBatchItemResult[] = new Array(items.length)
    let cursor = 0

    const worker = async (): Promise<void> => {
      while (cursor < items.length) {
        const index = cursor
        cursor += 1
        const item = items[index]
        results[index] = await this.executeBatchItem(extensionId, index, item)
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(workerLimit, items.length) }, () => worker())
    )
    return { results }
  }

  private async executeBatchItem(
    extensionId: string,
    index: number,
    item: ExtensionMediaBatchItem
  ): Promise<ExtensionMediaBatchItemResult> {
    const op = item?.op
    const messageRef = typeof item?.messageRef === 'string' ? item.messageRef : ''
    const options =
      item?.options && typeof item.options === 'object' && !Array.isArray(item.options)
        ? item.options
        : {}

    if (!op || !(op in OP_REQUIRED_PERMISSION)) {
      return {
        index,
        op: (op || 'readImage') as ExtensionMediaBatchOperation,
        messageRef,
        ok: false,
        error: { code: 'INVALID_REQUEST', message: '不支持的批量媒体操作类型' }
      }
    }

    try {
      let result: ExtensionMediaBatchItemResult['result']
      switch (op) {
        case 'readImage':
          result = await this.readImage(extensionId, {
            messageRef,
            quality: options.quality === 'thumbnail' ? 'thumbnail' : 'original'
          })
          break
        case 'readVoice':
          result = await this.readVoice(extensionId, { messageRef })
          break
        case 'readVideo':
          result = await this.readVideo(extensionId, { messageRef })
          break
        case 'ocrImage':
          result = await this.ocrImage(extensionId, {
            messageRef,
            ...(typeof options.language === 'string' ? { language: options.language } : {}),
            force: options.force === true
          })
          break
        case 'transcribeVoice':
          result = await this.transcribeVoice(extensionId, {
            messageRef,
            force: options.force === true,
            ...(typeof options.waitMs === 'number' ? { waitMs: options.waitMs } : {})
          })
          break
        case 'analyzeImage':
          result = await this.analyzeImage(extensionId, {
            messageRef,
            ...(typeof options.prompt === 'string' ? { prompt: options.prompt } : {}),
            force: options.force === true
          })
          break
      }
      return { index, op, messageRef, ok: true, result }
    } catch (error) {
      return {
        index,
        op,
        messageRef,
        ok: false,
        error: toExtensionErrorPayload(error)
      }
    }
  }

  private assertPermission(extensionId: string, permission: ExtensionPermission): void {
    if (!this.deps.hasPermission(extensionId, permission)) {
      throw new ExtensionError('PERMISSION_DENIED', `扩展没有 ${permission} 权限`)
    }
  }

  private verifyRef(
    extensionId: string,
    rawRef: unknown
  ): { ref: ExtensionMessageRef; accountId: string } {
    if (!this.deps.isDatabaseReady()) {
      throw new ExtensionError('DATABASE_NOT_READY', '微信数据库尚未连接')
    }
    const accountId = String(this.deps.getAccountId() || '').trim()
    if (!accountId) {
      throw new ExtensionError('DATABASE_NOT_READY', '当前未连接到有效微信账号')
    }
    if (this.lastAccountId && this.lastAccountId !== accountId) {
      this.ocrCache.clear()
      this.visionCache.clear()
    }
    this.lastAccountId = accountId

    const ref = this.deps.verifySignedRef
      ? this.deps.verifySignedRef(rawRef, accountId)
      : decodeExtensionMessageRef(rawRef)
    if (!ref) {
      // 保留跨账号明确错误码：若结构有效但账号不匹配，返回 ACCOUNT_MISMATCH。
      const parsed = decodeExtensionMessageRef(rawRef)
      if (parsed && parsed.accountId && parsed.accountId !== accountId) {
        throw new ExtensionError('ACCOUNT_MISMATCH', '消息引用不属于当前已连接账号')
      }
      throw new ExtensionError('INVALID_REQUEST', 'messageRef 无效、未签名或已失效')
    }
    if (!ref.accountId || ref.accountId !== accountId) {
      throw new ExtensionError('ACCOUNT_MISMATCH', '消息引用不属于当前已连接账号')
    }
    if (this.deps.isConversationAllowed && !this.deps.isConversationAllowed(extensionId, ref.conversationId)) {
      throw new ExtensionError('PERMISSION_DENIED', '消息所属会话超出扩展声明的访问范围')
    }
    return { ref, accountId }
  }

  private async requireTypedMessage(
    ref: ExtensionMessageRef,
    expectedType: 'image' | 'voice' | 'video'
  ): Promise<ResolvedExtensionMediaMessage> {
    const resolved = await this.deps.resolveMessage(ref)
    if (!resolved) {
      throw new ExtensionError('MEDIA_NOT_FOUND', '找不到对应的消息记录')
    }
    if (resolved.conversationId !== ref.conversationId) {
      throw new ExtensionError('ACCOUNT_MISMATCH', '消息所属会话与引用不一致')
    }
    if (resolved.type !== expectedType) {
      throw new ExtensionError('MEDIA_UNSUPPORTED', `该消息类型为 ${resolved.type}，不支持此操作`)
    }
    return resolved
  }

  private async runGuarded<T>(
    extensionId: string,
    op: ExtensionMediaBatchOperation,
    dedupeKey: string,
    task: () => Promise<T>
  ): Promise<T> {
    const existing = this.inFlight.get(dedupeKey)
    if (existing) return (await existing) as T

    const extCount = this.activeByExtension.get(extensionId) ?? 0
    if (this.activeGlobal >= this.maxGlobal || extCount >= this.maxPerExtension) {
      throw new ExtensionError('CONCURRENCY_LIMITED', '媒体处理并发已达上限，请稍后再试')
    }

    this.activeGlobal += 1
    this.activeByExtension.set(extensionId, extCount + 1)

    const timeoutMs = this.timeouts[op]
    const promise = withTimeout(task(), timeoutMs)
      .catch((error) => {
        if (error instanceof ExtensionError) throw error
        throw new ExtensionError(
          'ACTION_FAILED',
          sanitizeMediaErrorMessage(error instanceof Error ? error.message : String(error))
        )
      })
      .finally(() => {
        this.inFlight.delete(dedupeKey)
        this.activeGlobal = Math.max(0, this.activeGlobal - 1)
        const current = this.activeByExtension.get(extensionId) ?? 1
        if (current <= 1) this.activeByExtension.delete(extensionId)
        else this.activeByExtension.set(extensionId, current - 1)
      })

    this.inFlight.set(dedupeKey, promise)
    return promise
  }

  /** 始终落盘到扩展私有数据目录且按账号哈希分桶，禁止跨扩展与跨账号共享缓存路径。 */
  private async writeCachedMediaFile(
    extensionId: string,
    accountId: string,
    bucket: 'images' | 'voices' | 'videos',
    fileName: string,
    data: Buffer
  ): Promise<{ filePath: string; cached: boolean }> {
    const dataRoot = path.resolve(this.deps.getExtensionDataRoot(extensionId))
    const accountScope = createHash('sha256').update(accountId).digest('hex').slice(0, 16)
    const cacheDir = path.join(dataRoot, 'media-cache', accountScope, bucket)
    const filePath = path.join(cacheDir, fileName)
    if (!isPathInside(dataRoot, filePath)) {
      throw new ExtensionError('EXTENSION_INVALID_PATH', '媒体缓存路径越界')
    }
    await fs.ensureDir(cacheDir)
    const realRoot = await fs.realpath(dataRoot)
    const realDir = await fs.realpath(cacheDir)
    if (!isPathInside(realRoot, realDir)) {
      throw new ExtensionError('EXTENSION_INVALID_PATH', '媒体缓存目录存在非法符号链接')
    }
    if (await fs.pathExists(filePath)) {
      const stat = await fs.lstat(filePath)
      if (!stat.isSymbolicLink() && stat.isFile() && stat.size === data.length) {
        return { filePath, cached: true }
      }
    }
    const tempPath = `${filePath}.${Date.now().toString(36)}.tmp`
    await fs.writeFile(tempPath, data)
    await fs.move(tempPath, filePath, { overwrite: true })
    return { filePath, cached: false }
  }

  private readCache<T>(map: Map<string, CacheEntry<T>>, key: string): T | null {
    const entry = map.get(key)
    if (!entry) return null
    if (this.now() - entry.at > this.cacheTtlMs) {
      map.delete(key)
      return null
    }
    return entry.value
  }

  private writeCache<T>(map: Map<string, CacheEntry<T>>, key: string, value: T): void {
    map.set(key, { value, at: this.now() })
    if (map.size > DEFAULT_CACHE_ENTRIES) {
      const oldest = map.keys().next().value
      if (oldest) map.delete(oldest)
    }
  }
}

function compareCodePoint(left: string, right: string): number {
  if (left === right) return 0
  return left < right ? -1 : 1
}

/** 确定性游标分页：按 (timestamp, messageId) 排序，同时间戳多条消息不漏不重。 */
export function paginateQueriedMessages(
  allMessages: ExtensionQueriedMessage[],
  request: ExtensionMessagesQueryRequest
): ExtensionMessagesQueryResult {
  const limit = Math.max(1, Math.min(Number(request.limit) || 50, 500))
  const cursor = request.cursor ? decodeMessagesQueryCursor(request.cursor) : null
  if (request.cursor && !cursor) {
    throw new ExtensionError('INVALID_REQUEST', '分页游标无效')
  }
  if (cursor && request.order && cursor.order !== request.order) {
    throw new ExtensionError('INVALID_REQUEST', '分页游标与排序方向不一致')
  }
  if (cursor && request.order === undefined && cursor.order !== 'desc') {
    throw new ExtensionError('INVALID_REQUEST', '默认分页模式仅接受向更早历史续页的游标')
  }

  const allowedTypes =
    Array.isArray(request.types) && request.types.length > 0
      ? new Set(request.types.map((item) => String(item).trim()).filter(Boolean))
      : null

  const filtered = allMessages.filter((item) => {
    if (allowedTypes && !allowedTypes.has(item.type)) return false
    if (request.startTime !== undefined && item.timestamp < request.startTime) return false
    if (request.endTime !== undefined && item.timestamp > request.endTime) return false
    return true
  })

  const ascSorted = [...filtered].sort((left, right) => {
    const timeDelta = left.timestamp - right.timestamp
    return timeDelta !== 0 ? timeDelta : compareCodePoint(left.messageId, right.messageId)
  })

  // 未显式指定 order 时保持 v1 默认语义（返回最新一页并按时间升序排列），同时支持向更早历史续页。
  if (request.order === undefined) {
    const olderPool = cursor
      ? ascSorted.filter((item) => {
          const timeDelta = item.timestamp - cursor.timestamp
          const cmp = timeDelta !== 0 ? timeDelta : compareCodePoint(item.messageId, cursor.messageId)
          return cmp < 0
        })
      : ascSorted
    const hasMore = olderPool.length > limit
    const page = olderPool.slice(-limit)
    const oldest = page[0]
    return {
      messages: page,
      ...(hasMore && oldest
        ? {
            nextCursor: encodeMessagesQueryCursor({
              order: 'desc',
              timestamp: oldest.timestamp,
              messageId: oldest.messageId
            })
          }
        : {}),
      hasMore
    }
  }

  const order: 'asc' | 'desc' = request.order === 'desc' ? 'desc' : 'asc'
  const sorted = order === 'desc' ? [...ascSorted].reverse() : ascSorted
  const afterCursor = cursor
    ? sorted.filter((item) => {
        const timeDelta = item.timestamp - cursor.timestamp
        const cmp = timeDelta !== 0 ? timeDelta : compareCodePoint(item.messageId, cursor.messageId)
        return order === 'desc' ? cmp < 0 : cmp > 0
      })
    : sorted

  const hasMore = afterCursor.length > limit
  const page = afterCursor.slice(0, limit)
  const last = page[page.length - 1]
  return {
    messages: page,
    ...(hasMore && last
      ? {
          nextCursor: encodeMessagesQueryCursor({
            order,
            timestamp: last.timestamp,
            messageId: last.messageId
          })
        }
      : {}),
    hasMore
  }
}
