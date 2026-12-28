import type {
  GroupMemoryConsumerPolicy,
  GroupMemoryConsumerReplyContext
} from '../../shared/group-memory'
import type { GroupMemoryIdentityGuard } from './identity'
import type { GroupMemoryMessageReader } from './message-source'
import { buildReplyContext } from './reply-context'
import type { GroupMemoryStore } from './store'

export interface ConsumerReplyContextResult {
  allowed: boolean
  reason?: string
  context: GroupMemoryConsumerReplyContext
}

export interface GroupMemoryConsumerGatewayDeps {
  store: GroupMemoryStore
  identity: GroupMemoryIdentityGuard
  reader: GroupMemoryMessageReader
  resolvePolicy: (consumerId: string) => GroupMemoryConsumerPolicy | null
  now?: () => number
}

const EMPTY_CONTEXT: GroupMemoryConsumerReplyContext = { facts: [], preferences: [] }

/**
 * 面向未来扩展/机器人/Agent 的最小只读消费网关（暂不暴露给第三方生产扩展 SDK）。
 * 强制校验授权、显式群白名单与可信投递 eventId，仅返回极简摘要且无写回通道。
 */
export class GroupMemoryConsumerGateway {
  constructor(private readonly deps: GroupMemoryConsumerGatewayDeps) {}

  private nowMs(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  async getReplyContextForEvent(input: {
    consumerId: string
    eventId: string
  }): Promise<ConsumerReplyContextResult> {
    const policy = this.deps.resolvePolicy(input.consumerId)
    if (!policy || !policy.enabled || !policy.granted) {
      return { allowed: false, reason: 'PERMISSION_DENIED', context: EMPTY_CONTEXT }
    }
    // 独立显式允许列表：空列表一律拒绝，不继承旧扩展空列表代表全群的语义。
    if (!Array.isArray(policy.allowedConversationKeys) || policy.allowedConversationKeys.length === 0) {
      return { allowed: false, reason: 'CONVERSATION_NOT_ALLOWED', context: EMPTY_CONTEXT }
    }

    const trusted = this.deps.identity.resolveTrustedDeliveredEvent({
      extensionId: input.consumerId,
      eventId: input.eventId,
      nowMs: this.nowMs()
    })
    if (!trusted.ok) {
      return { allowed: false, reason: trusted.reason, context: EMPTY_CONTEXT }
    }

    const { record } = trusted
    if (!policy.allowedConversationKeys.includes(record.conversationKey)) {
      return { allowed: false, reason: 'CONVERSATION_NOT_ALLOWED', context: EMPTY_CONTEXT }
    }

    const members = await this.deps.reader.getCurrentMembers(record.conversationKey)
    const currentMemberIds = new Set(members.map((m) => m.senderId))

    const built = await buildReplyContext(
      {
        accountKey: record.accountKey,
        conversationKey: record.conversationKey,
        senderId: record.senderId,
        question: record.question,
        nowMs: this.nowMs()
      },
      {
        store: this.deps.store,
        currentMemberIds
      }
    )

    return {
      allowed: true,
      context: {
        facts: built.facts.map((item) => ({ key: item.refKey, text: item.summary })),
        preferences: built.preferences.map((item) => ({ key: item.refKey, text: item.summary }))
      }
    }
  }
}
