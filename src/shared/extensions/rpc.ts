import type { ExtensionEventEnvelope } from './events'
import type { ExtensionErrorPayload } from './errors'

/** 主进程 ↔ 扩展后台进程的私有协议；扩展进程只能发 `call` / `register-action` / `log` / `action-result`。 */
export const EXTENSION_HOST_PROTOCOL_VERSION = 1

export type ExtensionHostCallMethod =
  | 'storage.get'
  | 'storage.set'
  | 'storage.remove'
  | 'storage.list'
  | 'memory.read'
  | 'messages.query'
  | 'media.readImage'
  | 'media.readVoice'
  | 'media.readVideo'
  | 'media.ocrImage'
  | 'media.transcribeVoice'
  | 'media.analyzeImage'
  | 'media.batch'
  | 'render.htmlToImage'
  | 'notifications.create'
  | 'notifications.list'
  | 'notifications.markRead'
  | 'wechat.send.text'
  | 'wechat.send.image'
  | 'wechat.send.video'
  | 'wechat.send.voice'
  | 'ai.chat'
  | 'capabilities.get'
  | 'secrets.get'
  | 'secrets.set'
  | 'secrets.delete'
  | 'secrets.has'

export interface ExtensionHostReady {
  type: 'ready'
  version: number
}

export interface ExtensionHostActivate {
  type: 'activate'
  version: number
  extensionId: string
  extensionDir: string
  /** 扩展私有数据目录（`extensions-data/<id>`）；媒体文件应落在这里。 */
  dataDir: string
  apiVersion: string
  permissions: string[]
}

export interface ExtensionHostActivated {
  type: 'activated'
  version: number
  ok: boolean
  error?: ExtensionErrorPayload
}

export interface ExtensionHostShutdown {
  type: 'shutdown'
  version: number
}

export type ExtensionHostInvocationSource =
  | 'route'
  | 'event'
  | 'page'
  | 'test'
  | 'action'
  | 'background'

export interface ExtensionHostCall {
  type: 'call'
  version: number
  callId: string
  method: ExtensionHostCallMethod
  params: Record<string, unknown>
  /** 由受信任的 host-runtime 标记本次调用来源，供宿主区分实时路由与页面手动触发。 */
  invocationSource?: ExtensionHostInvocationSource
}

export interface ExtensionHostCallResult {
  type: 'call-result'
  version: number
  callId: string
  ok: boolean
  result?: unknown
  error?: ExtensionErrorPayload
}

export interface ExtensionHostEvent {
  type: 'event'
  version: number
  envelope: ExtensionEventEnvelope
}

export interface ExtensionHostRegisterAction {
  type: 'register-action'
  version: number
  action: {
    id: string
    title: string
    description?: string
    /** 完整参数 Schema（未经校验的原始 JSON）。 */
    inputSchema?: unknown
    /** 兼容字段：旧宿主只认这个布尔值。新宿主用 `inputSchema`。 */
    hasInputSchema?: boolean
  }
}

export interface ExtensionHostInvokeAction {
  type: 'invoke-action'
  version: number
  requestId: string
  actionId: string
  input: Record<string, unknown>
  timeoutMs: number
}

export interface ExtensionHostActionResult {
  type: 'action-result'
  version: number
  requestId: string
  ok: boolean
  output?: ExtensionAutomationActionOutput
  error?: ExtensionErrorPayload
}

export interface ExtensionHostTestSend {
  type: 'test-send'
  version: number
  requestId: string
  params: Record<string, unknown>
}

export interface ExtensionHostTestResult {
  type: 'test-result'
  version: number
  requestId: string
  ok: boolean
  result?: unknown
  error?: ExtensionErrorPayload
}

export interface ExtensionHostLog {
  type: 'log'
  version: number
  level: 'info' | 'warn' | 'error'
  message: string
}

/** 扩展页面 → 同扩展后台的通用请求；宿主只做路由与限额：页面拿不到任意 Node 能力，后台必须显式注册处理器。 */
export interface ExtensionHostPageRequest {
  type: 'page-request'
  version: number
  requestId: string
  method: string
  params: Record<string, unknown>
  timeoutMs: number
}

export interface ExtensionHostPageResult {
  type: 'page-result'
  version: number
  requestId: string
  ok: boolean
  result?: unknown
  error?: { code: string; message: string }
}

/** 宿主 → 扩展：阶段一匹配。必须无副作用，宿主强制超时。 */
export interface ExtensionHostRoutingRegistered {
  type: 'routing-registered'
  version: number
  id: string
  modes: string[]
}

export interface ExtensionHostRoutingMatch {
  type: 'routing-match'
  version: number
  requestId: string
  event: import('./events').ExtensionMessageEvent
  timeoutMs: number
}

/** 宿主 → 扩展：阶段二执行。只有认领者会收到，context 由宿主签发。 */
export interface ExtensionHostRoutingExecute {
  type: 'routing-execute'
  version: number
  requestId: string
  event: import('./events').ExtensionMessageEvent
  context: import('./routing').ExtensionRouteContext
  timeoutMs: number
}

export interface ExtensionHostRoutingMatchResult {
  type: 'routing-match-result'
  version: number
  requestId: string
  ok: boolean
  claim?: boolean
  reason?: string
  error?: ExtensionErrorPayload
}

export interface ExtensionHostRoutingExecuteResult {
  type: 'routing-execute-result'
  version: number
  requestId: string
  ok: boolean
  error?: ExtensionErrorPayload
}

export type ExtensionHostOutboundMessage =
  | ExtensionHostReady
  | ExtensionHostActivated
  | ExtensionHostCall
  | ExtensionHostRegisterAction
  | ExtensionHostLog
  | ExtensionHostActionResult
  | ExtensionHostTestResult
  | ExtensionHostPageResult
  | ExtensionHostRoutingMatchResult
  | ExtensionHostRoutingExecuteResult
  | ExtensionHostRoutingRegistered

export type ExtensionHostInboundMessage =
  | ExtensionHostActivate
  | ExtensionHostShutdown
  | ExtensionHostCallResult
  | ExtensionHostEvent
  | ExtensionHostInvokeAction
  | ExtensionHostTestSend
  | ExtensionHostTestResult
  | ExtensionHostPageRequest
  | ExtensionHostRoutingMatch
  | ExtensionHostRoutingExecute

/** 自动化动作的返回值。 */
export interface ExtensionAutomationActionOutput {
  success: boolean
  output?: Record<string, unknown>
  reply?: {
    type: 'text'
    text: string
    /** 群聊里要 @ 的 wxid → 显示名；仅 `wechat.send.text` 被授予时生效。 */
    at?: Record<string, string>
  }
  /** 失败原因（用户可见的短句）。 */
  error?: string
}

export interface ExtensionMessagesQueryRequest {
  conversationId: string
  /** epoch **毫秒**。 */
  startTime?: number
  /** epoch **毫秒**。 */
  endTime?: number
  limit?: number
  /** 上一页返回的 opaque 游标；与 order 配合保证同时间戳消息不漏不重。 */
  cursor?: string
  order?: 'asc' | 'desc'
  types?: string[]
}

export interface ExtensionQueriedMessage {
  messageId: string
  /** 跨实时事件与历史查询统一的消息引用，可直接传给 tm.media.* 接口。 */
  messageRef?: string
  conversationId: string
  senderId?: string
  senderName?: string
  isSelf: boolean
  type: string
  text?: string
  /** epoch 毫秒。 */
  timestamp: number
}

export interface ExtensionMessagesQueryResult {
  messages: ExtensionQueriedMessage[]
  nextCursor?: string
  hasMore: boolean
}

export interface ExtensionSendTextRequest {
  /** 群为 `xxx@chatroom`，私聊为 wxid。 */
  to: string
  text: string
  at?: Record<string, string>
  /** 扩展自定义去重键；相同键的重复请求会被 Gateway 审计短路。 */
  dedupeKey?: string
  /**
   * 宿主在 routing handler 执行期间签发的认领令牌。
   *
   * 独占路由开启且本扩展注册了 routing handler 时，向会话发送必须携带令牌，
   * 否则宿主拒绝发送——否则未被认领的扩展仍能借广播路径抢发。
   */
  routeClaimToken?: string
}

/** 图片发送；图片与视频是两条独立通道：视频必须显式用 `type: 'video'`， 由原生 Host 的 `/SendMsg` 以 video 类型提交。 */
export interface ExtensionSendImageRequest {
  to: string
  /** 绝对路径；必须位于扩展数据目录或系统临时目录。 */
  path: string
  dedupeKey?: string
  /** 认领令牌；语义与 `ExtensionSendTextRequest.routeClaimToken` 相同。 */
  routeClaimToken?: string
}

export interface ExtensionSendVideoRequest {
  to: string
  /** 绝对路径；必须位于扩展数据目录或系统临时目录。 */
  path: string
  dedupeKey?: string
  /** 认领令牌；语义与 `ExtensionSendTextRequest.routeClaimToken` 相同。 */
  routeClaimToken?: string
}

/** 语音发送。 */
export interface ExtensionSendVoiceRequest {
  to: string
  path?: string
  text?: string
  /** 可选音色 ID；省略时使用 TraceMemo 设置页当前选定的音色。 */
  voiceId?: string
  dedupeKey?: string
  /** 认领令牌；语义与 `ExtensionSendTextRequest.routeClaimToken` 相同。 */
  routeClaimToken?: string
}

export interface ExtensionSendTextResult {
  actionId: string
  status: 'sent'
}

export interface ExtensionRenderHtmlToImageRequest {
  html: string
  css?: string
  /** 可选相对文件名（自动落盘至扩展私有目录的 rendered/ 下）。 */
  fileName?: string
  width?: number
  maxHeight?: number
  backgroundColor?: string
  timeoutMs?: number
}

export interface ExtensionRenderHtmlToImageResult {
  path: string
  /** 扩展沙箱页面可直接加载的受控只读预览地址（tm-extension://）。 */
  previewUrl?: string
  width: number
  height: number
  /** 页面真实内容高度；height < contentHeight 时说明图被高度上限裁掉了。 */
  contentHeight?: number
  /** 内容超过高度上限被截断时为 true，扩展应自行提示用户或拆图。 */
  truncated?: boolean
  pixelWidth?: number
  pixelHeight?: number
  deviceScaleFactor?: number
  bytes: number
  mimeType: 'image/png'
  sha256: string
}

export type ExtensionNotificationLevel = 'info' | 'success' | 'warning' | 'error'

export interface ExtensionNotificationCreateRequest {
  title: string
  body?: string
  level?: ExtensionNotificationLevel
  dedupeKey?: string
  pageId?: string
}

export interface ExtensionNotificationCreateResult {
  id: string
  deduped: boolean
  createdAt: number
}

export interface ExtensionNotificationMarkReadRequest {
  id?: string
  all?: boolean
}

export interface ExtensionNotificationMarkReadResult {
  changed: number
}
