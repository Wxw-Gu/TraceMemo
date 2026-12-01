/** TraceMemo 扩展 SDK v1（兼容扩展）：仅类型定义，运行期由宿主注入全局 tm。 */

export type ExtensionMessageType =
  | 'text'
  | 'image'
  | 'voice'
  | 'video'
  | 'sticker'
  | 'file'
  | 'link'
  | 'system'
  | 'other'

export type ExtensionNavigationIcon =
  | 'spark'
  | 'bot'
  | 'digest'
  | 'bell'
  | 'media'
  | 'puzzle'
  | 'compass'
  | 'message'

export type ExtensionNotificationLevel = 'info' | 'success' | 'warning' | 'error'

export interface TraceMemoMessageEvent {
  /** 同一条微信消息稳定不变：`message:<sha1(sessionId:localId)>`。 */
  eventId: string
  /** 跨实时事件与历史查询统一的不透明消息引用，可直接传给 tm.media.* 接口。 */
  messageRef: string
  accountId: string
  conversationId: string
  messageId: string
  senderId?: string
  senderName?: string
  isGroup: boolean
  isSelf: boolean
  type: ExtensionMessageType
  text?: string
  /** 真正 @ 到当前登录账号，不是正文里的 `@昵称`。 */
  mentionsMe: boolean
  /** epoch 毫秒。 */
  timestamp: number
}

export interface TraceMemoQueriedMessage {
  messageId: string
  /** 跨实时事件与历史查询统一的不透明消息引用，可直接传给 tm.media.* 接口。 */
  messageRef: string
  conversationId: string
  senderId?: string
  senderName?: string
  isSelf: boolean
  type: string
  text?: string
  /** epoch 毫秒。 */
  timestamp: number
}

export interface TraceMemoMessagesQueryRequest {
  conversationId: string
  /** epoch 毫秒；默认最近 24 小时。 */
  startTime?: number
  /** epoch 毫秒；默认现在。 */
  endTime?: number
  limit?: number
  /** 上一页返回的 opaque 游标；同时间戳多条消息不漏不重。 */
  cursor?: string
  order?: 'asc' | 'desc'
  types?: ExtensionMessageType[]
}

export interface TraceMemoMessagesQueryResult {
  messages: TraceMemoQueriedMessage[]
  nextCursor?: string
  hasMore: boolean
}

export interface TraceMemoMediaReadImageResult {
  messageRef: string
  mimeType: string
  bytes: number
  sha256: string
  /** 扩展私有数据目录内的可读副本路径。 */
  path: string
  /** 扩展沙箱页面可直接加载的受控只读预览 URL。 */
  previewUrl?: string
  quality: 'original' | 'thumbnail'
  cached: boolean
}

export interface TraceMemoMediaReadVoiceResult {
  messageRef: string
  mimeType: 'audio/wav'
  bytes: number
  sha256: string
  durationMs?: number
  path: string
  previewUrl?: string
  cached: boolean
}

export interface TraceMemoMediaReadVideoResult {
  messageRef: string
  mimeType: 'video/mp4'
  bytes: number
  sha256: string
  path: string
  previewUrl?: string
  posterPath?: string
  posterPreviewUrl?: string
  durationMs?: number
  width?: number
  height?: number
  cached: boolean
}

export interface TraceMemoMediaOcrImageResult {
  messageRef: string
  text: string
  language: string | null
  engine: string
  cached: boolean
}

export interface TraceMemoMediaTranscribeVoiceResult {
  messageRef: string
  state: 'transcribed' | 'pending' | 'failed'
  transcript?: string
  durationMs?: number
  cached: boolean
  error?: string
}

export interface TraceMemoMediaAnalyzeImageResult {
  messageRef: string
  description: string
  ocrText?: string
  tags?: string[]
  category?: string
  model?: string
  cached: boolean
}

export type TraceMemoMediaBatchOperation =
  | 'readImage'
  | 'readVoice'
  | 'readVideo'
  | 'ocrImage'
  | 'transcribeVoice'
  | 'analyzeImage'

export interface TraceMemoMediaBatchItem {
  op: TraceMemoMediaBatchOperation
  messageRef: string
  options?: Record<string, unknown>
}

export interface TraceMemoMediaBatchItemResult {
  index: number
  op: TraceMemoMediaBatchOperation
  messageRef: string
  ok: boolean
  result?:
    | TraceMemoMediaReadImageResult
    | TraceMemoMediaReadVoiceResult
    | TraceMemoMediaReadVideoResult
    | TraceMemoMediaOcrImageResult
    | TraceMemoMediaTranscribeVoiceResult
    | TraceMemoMediaAnalyzeImageResult
  error?: { code: string; message: string }
}

export interface TraceMemoRenderHtmlRequest {
  html: string
  css?: string
  /** 可选相对文件名（输出到扩展私有目录的 rendered/ 下）。 */
  fileName?: string
  width?: number
  maxHeight?: number
  backgroundColor?: string
  timeoutMs?: number
}

export interface TraceMemoRenderHtmlResult {
  path: string
  /** 扩展沙箱页面可直接加载的受控只读预览 URL。 */
  previewUrl?: string
  width: number
  height: number
  pixelWidth?: number
  pixelHeight?: number
  deviceScaleFactor?: number
  bytes: number
  mimeType: 'image/png'
  sha256: string
}

export interface TraceMemoNotificationCreateRequest {
  title: string
  body?: string
  level?: ExtensionNotificationLevel
  /** 扩展内去重键；相同键更新既有通知而不重复叠加未读数。 */
  dedupeKey?: string
  /** 点击通知后跳转的本扩展页面 id。 */
  pageId?: string
}

export interface TraceMemoNotificationCreateResult {
  id: string
  deduped: boolean
  createdAt: number
}

export interface TraceMemoNotificationItem {
  id: string
  extensionId: string
  extensionName: string
  title: string
  body?: string
  level: ExtensionNotificationLevel
  dedupeKey?: string
  pageId?: string
  read: boolean
  createdAt: number
  updatedAt: number
}

export interface TraceMemoSendTextRequest {
  /** 缺省为 text。 */
  type?: 'text'
  /** 群为 `xxx@chatroom`，私聊为 wxid。 */
  to: string
  text: string
  at?: Record<string, string>
  /** 相同键的重复请求会被 Gateway 审计短路。 */
  dedupeKey?: string
}

/** 图片发送。 */
export interface TraceMemoSendImageRequest {
  type: 'image'
  to: string
  path: string
  dedupeKey?: string
}

/** 视频发送。原生 Host 以 `{toWxid, type:'video', msg:<路径>}` 提交；路径必须位于扩展数据目录或系统临时目录。 */
export interface TraceMemoSendVideoRequest {
  type: 'video'
  to: string
  path: string
  dedupeKey?: string
}

export interface TraceMemoSendVoiceRequest {
  type: 'voice'
  to: string
  /** 传 `text` 时由宿主使用已配置的文字转语音服务合成并发送。 */
  text?: string
  /** 传 `path` 时发送扩展数据目录或系统临时目录中的音频文件。 */
  path?: string
  /** 可选音色 ID；省略时使用 TraceMemo 设置页选定的默认音色。 */
  voiceId?: string
  dedupeKey?: string
}

export type TraceMemoSendRequest =
  | TraceMemoSendTextRequest
  | TraceMemoSendImageRequest
  | TraceMemoSendVideoRequest
  | TraceMemoSendVoiceRequest

export interface TraceMemoAutomationActionDefinition {
  id: string
  title: string
  description?: string
  inputSchema?: {
    type: 'object'
    properties?: Record<string, { type?: 'string' | 'number' | 'boolean'; description?: string }>
    required?: string[]
  }
  handler: (input: Record<string, unknown>) => unknown | Promise<unknown>
}

export interface TraceMemoAutomationActionOutput {
  success: boolean
  output?: Record<string, unknown>
  /** 宿主经 Gateway 发回原会话；扩展自己不发消息。 */
  reply?: { type: 'text'; text: string; at?: Record<string, string> }
  error?: string
}

export interface TraceMemoCapabilities {
  extensionId: string
  enabled: boolean
  permissions: string[]
  platform: string
  databaseReady: boolean
  send: {
    supported: boolean
    ready: boolean
    canSendText: boolean
    canSendImage: boolean
    canSendVideo: boolean
    canSendVoice?: boolean
    licensed: boolean
    message: string
  }
  ai: { configured: boolean; modelName: string }
  tts?: {
    configured: boolean
    model: string
    selectedVoiceId: string
    selectedVoice: {
      id: string
      name: string
      description: string
      tags: string[]
      languages: string[]
      authorName?: string
      previewUrl?: string
      coverImage?: string
    } | null
  }
}

export interface TraceMemoApi {
  extension: {
    readonly id: string
    /** 扩展私有数据目录；下载与生成的文件应放在这里。 */
    readonly dataDir: string
    readonly permissions: string[]
  }
  page: {
    onRequest(
      method: string,
      handler: (params: Record<string, unknown>) => unknown | Promise<unknown>
    ): void
  }
  secrets: {
    get(key: string): Promise<string | null>
    set(key: string, value: string): Promise<void>
    delete(key: string): Promise<void>
    has(key: string): Promise<boolean>
  }
  events: {
    on(
      name: 'message.received',
      handler: (event: TraceMemoMessageEvent) => void | Promise<void>
    ): () => void
    off(
      name: 'message.received',
      handler: (event: TraceMemoMessageEvent) => void | Promise<void>
    ): void
  }
  messages: {
    query(request: TraceMemoMessagesQueryRequest): Promise<TraceMemoMessagesQueryResult>
  }
  media: {
    readImage(request: {
      messageRef: string
      quality?: 'original' | 'thumbnail'
    }): Promise<TraceMemoMediaReadImageResult>
    readVoice(request: { messageRef: string }): Promise<TraceMemoMediaReadVoiceResult>
    readVideo(request: { messageRef: string }): Promise<TraceMemoMediaReadVideoResult>
    ocrImage(request: {
      messageRef: string
      language?: string
      force?: boolean
    }): Promise<TraceMemoMediaOcrImageResult>
    transcribeVoice(request: {
      messageRef: string
      force?: boolean
      waitMs?: number
    }): Promise<TraceMemoMediaTranscribeVoiceResult>
    analyzeImage(request: {
      messageRef: string
      prompt?: string
      force?: boolean
    }): Promise<TraceMemoMediaAnalyzeImageResult>
    batch(request: {
      items: TraceMemoMediaBatchItem[]
      concurrency?: number
    }): Promise<{ results: TraceMemoMediaBatchItemResult[] }>
  }
  render: {
    htmlToImage(request: TraceMemoRenderHtmlRequest): Promise<TraceMemoRenderHtmlResult>
  }
  notifications: {
    create(request: TraceMemoNotificationCreateRequest): Promise<TraceMemoNotificationCreateResult>
    list(): Promise<TraceMemoNotificationItem[]>
    markRead(request?: { id?: string; all?: boolean }): Promise<{ changed: number }>
  }
  wechat: {
    send(request: TraceMemoSendRequest): Promise<{ actionId: string; status: 'sent' }>
  }
  ai: {
    chat(messages: Array<{ role: string; content: string }>): Promise<{ text: string }>
    analyzeImage(request: {
      messageRef: string
      prompt?: string
      force?: boolean
    }): Promise<TraceMemoMediaAnalyzeImageResult>
  }
  storage: {
    get(key: string): Promise<unknown>
    set(key: string, value: unknown): Promise<void>
    remove(key: string): Promise<boolean>
    list(): Promise<Array<{ key: string; value: unknown }>>
  }
  automation: {
    registerAction(definition: TraceMemoAutomationActionDefinition): void
  }
  capabilities: {
    get(): Promise<TraceMemoCapabilities>
  }
  log: {
    info(message: unknown): void
    warn(message: unknown): void
    error(message: unknown): void
  }
}

/** 后台入口签名。 */
export type TraceMemoActivate = (tm: TraceMemoApi) => void | Promise<void>

declare global {
  var tm: TraceMemoApi
}
