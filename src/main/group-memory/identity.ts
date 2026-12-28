import { createHash } from 'node:crypto'
import { encodeMessageRef } from '../../shared/local-query-api'
import { isStandardWechatGroupSession } from '../../shared/group-memory'

export interface AccountContext {
  accountKey: string
  generation: number
  accountRoot?: string
}

export interface AccountIdentityResolver {
  resolveCurrentAccount(): { accountKey: string; accountRoot?: string } | null
  resolveConversationRoomId(conversationKey: string): string | null
  resolveConversationDisplayName(conversationKey: string): string
}

export interface DeliveredExtensionEventRecord {
  eventId: string
  accountKey: string
  accountGeneration: number
  extensionId: string
  conversationKey: string
  senderId?: string
  question: string
  isSelf: boolean
  simulated: boolean
  deliveredAtMs: number
  expiresAtMs: number
}

/**
 * 账号世代与可信事件边界管理。
 * 切号或断开时递增世代号并清空投递表，阻断跨账号写入与过期重放。
 */
export class GroupMemoryIdentityGuard {
  private generation = 1
  private currentAccountKey: string | null = null
  private readonly deliveredEvents = new Map<string, DeliveredExtensionEventRecord>()

  constructor(private readonly resolver: AccountIdentityResolver) {}

  getCurrentContext(): AccountContext | null {
    const resolved = this.resolver.resolveCurrentAccount()
    const key = resolved?.accountKey?.trim() || ''
    if (!key) return null
    if (this.currentAccountKey !== key) {
      this.currentAccountKey = key
      this.generation += 1
      this.deliveredEvents.clear()
    }
    return {
      accountKey: key,
      generation: this.generation,
      accountRoot: resolved?.accountRoot
    }
  }

  onAccountChanged(nextAccountKey?: string | null): number {
    const normalized = nextAccountKey?.trim() || null
    this.currentAccountKey = normalized
    this.generation += 1
    this.deliveredEvents.clear()
    return this.generation
  }

  getGeneration(): number {
    return this.generation
  }

  assertStandardGroupConversation(conversationKey: string): string {
    const normalized = String(conversationKey || '').trim()
    if (!normalized) throw new Error('缺少会话标识')
    const roomId = this.resolver.resolveConversationRoomId(normalized)
    if (!roomId || !isStandardWechatGroupSession(roomId)) {
      throw new Error('群记忆当前仅支持普通微信群聊')
    }
    return roomId
  }

  getGroupDisplayName(conversationKey: string): string {
    return this.resolver.resolveConversationDisplayName(conversationKey) || '未命名群聊'
  }

  /** 生成用于本机归档跳转的消息引用，与扩展签名 messageRef 严格分开。 */
  buildArchiveMessageRef(conversationKey: string, anchorMessageId: string): string {
    return encodeMessageRef(conversationKey, anchorMessageId)
  }

  recordDeliveredExtensionEvent(input: {
    eventId: string
    extensionId: string
    conversationKey: string
    senderId?: string
    question: string
    isSelf: boolean
    simulated?: boolean
    nowMs: number
    ttlMs?: number
  }): void {
    const ctx = this.getCurrentContext()
    if (!ctx) return
    const key = `${input.extensionId}::${input.eventId}`
    this.deliveredEvents.set(key, {
      eventId: input.eventId,
      accountKey: ctx.accountKey,
      accountGeneration: ctx.generation,
      extensionId: input.extensionId,
      conversationKey: input.conversationKey,
      senderId: input.senderId,
      question: input.question,
      isSelf: input.isSelf,
      simulated: Boolean(input.simulated),
      deliveredAtMs: input.nowMs,
      expiresAtMs: input.nowMs + Math.max(1_000, input.ttlMs ?? 60_000)
    })
  }

  resolveTrustedDeliveredEvent(input: {
    extensionId: string
    eventId: string
    nowMs: number
  }): { ok: true; record: DeliveredExtensionEventRecord } | { ok: false; reason: string } {
    const ctx = this.getCurrentContext()
    if (!ctx) return { ok: false, reason: 'ACCOUNT_UNAVAILABLE' }
    const key = `${input.extensionId}::${input.eventId}`
    const record = this.deliveredEvents.get(key)
    if (!record) return { ok: false, reason: 'EVENT_NOT_DELIVERED' }
    if (record.accountKey !== ctx.accountKey || record.accountGeneration !== ctx.generation) {
      return { ok: false, reason: 'ACCOUNT_GENERATION_MISMATCH' }
    }
    if (record.simulated) return { ok: false, reason: 'SIMULATED_EVENT_REJECTED' }
    if (record.isSelf) return { ok: false, reason: 'SELF_MESSAGE_REJECTED' }
    if (input.nowMs > record.expiresAtMs) {
      this.deliveredEvents.delete(key)
      return { ok: false, reason: 'EVENT_EXPIRED' }
    }
    return { ok: true, record }
  }
}

export function computeMessageFingerprint(senderId: string, text: string): string {
  const normalized = String(text ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
  return createHash('sha256').update(`${senderId}\u0000${normalized}`).digest('hex').slice(0, 24)
}

/** 脱敏日志：只记录任务 ID、耗时、计数与状态码，绝不输出正文、摘要、标签或真实 ID。 */
export function logGroupMemoryEvent(
  event: string,
  metrics: Record<string, string | number | boolean | undefined>
): void {
  const parts: string[] = []
  for (const [key, value] of Object.entries(metrics)) {
    if (value === undefined) continue
    parts.push(`${key}=${String(value)}`)
  }
  console.log(`[GroupMemory] event=${event}${parts.length ? ` ${parts.join(' ')}` : ''}`)
}
