import type { ExtensionMessageType, ExtensionSubscriptions } from './manifest'
import { encodeExtensionMessageRef, type ExtensionMessageRef } from './media'

/**
 * 投递给扩展的规范化消息事件。
 *
 * **字段契约**
 * - `timestamp` 是 **epoch 毫秒**（MessageListener 内部是 epoch 秒，换算只在主进程做一次）。
 * - `eventId` 对同一条微信消息稳定：`message:<sha1(sessionId:localId)>`，
 *   扩展重启、后台补投都拿到同一个值，可直接用于幂等。
 * - `text` 只在可安全还原为纯文本时出现；图片 / 语音 / 视频等不带正文。
 */
export interface ExtensionMessageEvent {
  eventId: string
  /** 跨实时事件与历史查询统一的消息引用，用于按需读取媒体与解析接口。 */
  messageRef?: string
  accountId: string
  conversationId: string
  messageId: string
  senderId?: string
  senderName?: string
  isGroup: boolean
  isSelf: boolean
  type: ExtensionMessageType
  text?: string
  /** 真正 @ 到当前登录账号（来自 `atuserlist` ∩ 自身 username），不是正文里的 `@昵称`。 */
  mentionsMe: boolean
  timestamp: number
  /** 为 true 表示来自「测试消息路由」的模拟事件，仅用于 match 阶段，不产生副作用。 */
  simulated?: boolean
  /** 模拟路由中忽略会话监听白名单，只测内容与优先级规则。 */
  ignoreConversationScope?: boolean
}

/** 事件协议版本。未来的持久化队列 / 可靠投递必须保持向后兼容。 */
export const EXTENSION_EVENT_PROTOCOL_VERSION = 1

export interface ExtensionEventEnvelope {
  version: number
  kind: 'message.received'
  event: ExtensionMessageEvent
}

/**
 * 微信 `local_type` / `messageType` → 扩展侧消息类型。
 *
 * 未列出的类型归到 `other`：扩展宁可收到一个明确的 `other`，
 * 也不要因为宿主新增类型而静默收不到事件。
 */
export function mapWechatMessageType(messageType: number): ExtensionMessageType {
  switch (Number(messageType)) {
    case 1:
      return 'text'
    case 3:
      return 'image'
    case 34:
      return 'voice'
    case 43:
      return 'video'
    case 47:
      return 'sticker'
    case 49:
      return 'link'
    case 10000:
    case 10002:
      return 'system'
    default:
      return 'other'
  }
}

export interface BuildExtensionMessageEventInput {
  eventId: string
  accountId: string
  conversationId: string
  messageId: string
  localId?: string
  senderId?: string
  senderName?: string
  isGroup: boolean
  isSelf: boolean
  messageType: number
  content?: string
  mentionsMe: boolean
  /** epoch 秒，与 MessageListener 同口径。 */
  createTimeSeconds: number
}

/** 剥离 WCDB 群消息正文前拼入的 `senderId:\n` 前缀，避免破坏扩展指令与关键词匹配。 */
export function stripGroupSenderPrefix(
  rawText: string,
  isGroup: boolean,
  senderId?: string
): string {
  const value = String(rawText ?? '')
  if (!isGroup || !value) return value
  const sender = String(senderId ?? '').trim()
  if (sender) {
    const exactPrefix = `${sender}:`
    if (value.startsWith(exactPrefix)) {
      const rest = value.slice(exactPrefix.length)
      if (/^\r?\n/.test(rest)) return rest.replace(/^\r?\n/, '')
    }
  }
  return value.replace(/^[a-zA-Z0-9_-]{3,64}:\r?\n/, '')
}

export function buildExtensionMessageEvent(
  input: BuildExtensionMessageEventInput,
  encodeRef: (ref: ExtensionMessageRef) => string = encodeExtensionMessageRef
): ExtensionMessageEvent {
  const type = mapWechatMessageType(input.messageType)
  const text =
    type === 'text'
      ? stripGroupSenderPrefix(String(input.content ?? ''), input.isGroup, input.senderId)
      : ''
  const timestamp = Math.round(input.createTimeSeconds * 1000)
  const messageRef = encodeRef({
    accountId: input.accountId,
    conversationId: input.conversationId,
    messageId: input.messageId,
    ...(input.localId ? { localId: input.localId } : {}),
    timestamp
  })
  return {
    eventId: input.eventId,
    messageRef,
    accountId: input.accountId,
    conversationId: input.conversationId,
    messageId: input.messageId,
    ...(input.senderId ? { senderId: input.senderId } : {}),
    ...(input.senderName ? { senderName: input.senderName } : {}),
    isGroup: input.isGroup,
    isSelf: input.isSelf,
    type,
    ...(text ? { text } : {}),
    mentionsMe: input.mentionsMe,
    timestamp
  }
}

/**
 * manifest 级订阅过滤。
 *
 * 这一层只做「扩展作者声明过的粗筛」；用户级的开关是扩展的启用状态与权限授予，
 * 不在事件总线里再做第二套真相。
 */
export function shouldDeliverExtensionEvent(
  subscriptions: ExtensionSubscriptions | undefined,
  event: ExtensionMessageEvent
): boolean {
  return describeSubscriptionSkip(subscriptions, event) === ''
}

/**
 * 订阅过滤的**拒绝理由**，空串表示可以投递。
 *
 * 诊断页要回答「这条消息为什么没触发」，只给「被过滤了」不够：用户看到的是扩展
 * 从路由记录里凭空消失。所以判定与理由必须出自同一处，避免两份真相漂移。
 */
export function describeSubscriptionSkip(
  subscriptions: ExtensionSubscriptions | undefined,
  event: ExtensionMessageEvent
): string {
  if (!subscriptions) return '未声明消息订阅'
  if (!subscriptions.includeSelf && event.isSelf) return '不接收自己发送的消息'
  if (subscriptions.requireMentionMe && !event.mentionsMe) return '订阅要求 @ 我，本条没有真正 @ 到我'
  if (!subscriptions.messageTypes.includes(event.type)) return `订阅的消息类型不含「${event.type}」`
  if (
    event.ignoreConversationScope !== true &&
    subscriptions.conversationIds.length > 0 &&
    !subscriptions.conversationIds.includes(event.conversationId)
  ) {
    return '会话不在订阅范围内'
  }
  return ''
}
