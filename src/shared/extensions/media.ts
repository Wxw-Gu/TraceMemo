import type { ExtensionErrorPayload } from './errors'

const MESSAGE_REF_PREFIX = 'tmref1_'
const MESSAGE_REF_MAX_LENGTH = 1024
const CURSOR_PREFIX = 'tmcur1_'
const CURSOR_MAX_LENGTH = 512

export interface ExtensionMessageRef {
  accountId: string
  conversationId: string
  messageId: string
  localId?: string
  /** epoch 毫秒；用于缩小媒体回查窗口与按月目录定位。 */
  timestamp?: number
}

export interface ExtensionMessagesQueryCursor {
  order: 'asc' | 'desc'
  /** epoch 毫秒。 */
  timestamp: number
  messageId: string
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index])
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function base64UrlToBytes(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  try {
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }
    return bytes
  } catch {
    return null
  }
}

function isSafeToken(value: unknown, maxLength: number): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLength) return false
  for (let index = 0; index < trimmed.length; index += 1) {
    if (trimmed.charCodeAt(index) < 32) return false
  }
  return true
}

/** 生成跨实时事件与历史查询统一的 opaque messageRef。 */
export function encodeExtensionMessageRef(input: ExtensionMessageRef): string {
  const accountId = String(input.accountId || '').trim()
  const conversationId = String(input.conversationId || '').trim()
  const messageId = String(input.messageId || '').trim()
  if (!conversationId || !messageId) {
    throw new Error('消息引用缺少会话或消息标识')
  }
  const payload: Record<string, unknown> = {
    v: 1,
    a: accountId,
    c: conversationId,
    m: messageId
  }
  const localId = input.localId !== undefined ? String(input.localId).trim() : ''
  if (localId) payload.l = localId
  if (typeof input.timestamp === 'number' && Number.isFinite(input.timestamp) && input.timestamp > 0) {
    payload.t = Math.round(input.timestamp)
  }
  const encoded = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)))
  return `${MESSAGE_REF_PREFIX}${encoded}`
}

/** 还原 opaque messageRef；支持带宿主签名后缀的格式，篡改、超长或字段缺失一律返回 null。 */
export function decodeExtensionMessageRef(value: unknown): ExtensionMessageRef | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed.startsWith(MESSAGE_REF_PREFIX) || trimmed.length > MESSAGE_REF_MAX_LENGTH) {
    return null
  }
  const dotIndex = trimmed.indexOf('.')
  const body = dotIndex > 0 ? trimmed.slice(MESSAGE_REF_PREFIX.length, dotIndex) : trimmed.slice(MESSAGE_REF_PREFIX.length)
  if (dotIndex > 0) {
    const suffix = trimmed.slice(dotIndex + 1)
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(suffix)) return null
  }
  const bytes = base64UrlToBytes(body)
  if (!bytes) return null
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || parsed.v !== 1) return null
    if (!isSafeToken(parsed.c, 160) || !isSafeToken(parsed.m, 160)) return null
    const accountId = typeof parsed.a === 'string' ? parsed.a.trim() : ''
    if (accountId.length > 160) return null
    for (let index = 0; index < accountId.length; index += 1) {
      if (accountId.charCodeAt(index) < 32) return null
    }
    const localId = isSafeToken(parsed.l, 120) ? parsed.l.trim() : undefined
    const timestamp =
      typeof parsed.t === 'number' && Number.isFinite(parsed.t) && parsed.t > 0
        ? Math.round(parsed.t)
        : undefined
    return {
      accountId,
      conversationId: parsed.c.trim(),
      messageId: parsed.m.trim(),
      ...(localId ? { localId } : {}),
      ...(timestamp !== undefined ? { timestamp } : {})
    }
  } catch {
    return null
  }
}

/** 编码分页游标：以 (timestamp, messageId) 元组保证同秒多消息不漏不重。 */
export function encodeMessagesQueryCursor(cursor: ExtensionMessagesQueryCursor): string {
  const payload = {
    v: 1,
    o: cursor.order === 'desc' ? 'desc' : 'asc',
    t: Math.round(cursor.timestamp),
    m: cursor.messageId
  }
  return `${CURSOR_PREFIX}${bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)))}`
}

export function decodeMessagesQueryCursor(value: unknown): ExtensionMessagesQueryCursor | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed.startsWith(CURSOR_PREFIX) || trimmed.length > CURSOR_MAX_LENGTH) return null
  const bytes = base64UrlToBytes(trimmed.slice(CURSOR_PREFIX.length))
  if (!bytes) return null
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || parsed.v !== 1) return null
    if (parsed.o !== 'asc' && parsed.o !== 'desc') return null
    if (typeof parsed.t !== 'number' || !Number.isFinite(parsed.t)) return null
    if (!isSafeToken(parsed.m, 160)) return null
    return {
      order: parsed.o,
      timestamp: Math.round(parsed.t),
      messageId: parsed.m.trim()
    }
  } catch {
    return null
  }
}

export interface ExtensionMediaReadImageRequest {
  messageRef: string
  quality?: 'original' | 'thumbnail'
}

export interface ExtensionMediaReadImageResult {
  messageRef: string
  mimeType: string
  bytes: number
  sha256: string
  /** 位于扩展私有数据目录内的可读副本路径，不暴露原始微信目录。 */
  path: string
  /** 扩展沙箱页面可直接加载的受控只读预览地址（tm-extension://）。 */
  previewUrl?: string
  quality: 'original' | 'thumbnail'
  cached: boolean
}

export interface ExtensionMediaReadVoiceRequest {
  messageRef: string
}

export interface ExtensionMediaReadVoiceResult {
  messageRef: string
  mimeType: 'audio/wav'
  bytes: number
  sha256: string
  durationMs?: number
  /** 位于扩展私有数据目录内的 WAV 副本路径。 */
  path: string
  /** 扩展沙箱页面可直接加载的受控只读预览地址（tm-extension://）。 */
  previewUrl?: string
  cached: boolean
}

export interface ExtensionMediaReadVideoRequest {
  messageRef: string
}

export interface ExtensionMediaReadVideoResult {
  messageRef: string
  mimeType: 'video/mp4'
  bytes: number
  sha256: string
  /** 位于扩展私有数据目录内的视频副本路径。 */
  path: string
  /** 扩展沙箱页面可直接加载的受控只读预览地址（tm-extension://）。 */
  previewUrl?: string
  posterPath?: string
  posterPreviewUrl?: string
  durationMs?: number
  width?: number
  height?: number
  cached: boolean
}

export interface ExtensionMediaOcrImageRequest {
  messageRef: string
  language?: string
  force?: boolean
}

export interface ExtensionMediaOcrImageResult {
  messageRef: string
  text: string
  language: string | null
  engine: string
  cached: boolean
}

export interface ExtensionMediaTranscribeVoiceRequest {
  messageRef: string
  force?: boolean
  /** 最多同步等待毫秒数，超时仍未完成时返回 `state: 'pending'`。 */
  waitMs?: number
}

export interface ExtensionMediaTranscribeVoiceResult {
  messageRef: string
  state: 'transcribed' | 'pending' | 'failed'
  transcript?: string
  durationMs?: number
  cached: boolean
  error?: string
}

export interface ExtensionMediaAnalyzeImageRequest {
  messageRef: string
  prompt?: string
  force?: boolean
}

export interface ExtensionMediaAnalyzeImageResult {
  messageRef: string
  description: string
  ocrText?: string
  tags?: string[]
  category?: string
  model?: string
  cached: boolean
}

export type ExtensionMediaBatchOperation =
  | 'readImage'
  | 'readVoice'
  | 'readVideo'
  | 'ocrImage'
  | 'transcribeVoice'
  | 'analyzeImage'

export interface ExtensionMediaBatchItem {
  op: ExtensionMediaBatchOperation
  messageRef: string
  options?: Record<string, unknown>
}

export interface ExtensionMediaBatchRequest {
  items: ExtensionMediaBatchItem[]
  concurrency?: number
}

export interface ExtensionMediaBatchItemResult {
  index: number
  op: ExtensionMediaBatchOperation
  messageRef: string
  ok: boolean
  result?:
    | ExtensionMediaReadImageResult
    | ExtensionMediaReadVoiceResult
    | ExtensionMediaReadVideoResult
    | ExtensionMediaOcrImageResult
    | ExtensionMediaTranscribeVoiceResult
    | ExtensionMediaAnalyzeImageResult
  error?: ExtensionErrorPayload
}

export interface ExtensionMediaBatchResult {
  results: ExtensionMediaBatchItemResult[]
}
