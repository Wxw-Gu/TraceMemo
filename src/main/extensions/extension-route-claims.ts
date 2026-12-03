import { createHash, randomBytes } from 'node:crypto'
import type { ExtensionRouteContext } from '../../shared/extensions/routing'

interface ClaimRecord extends ExtensionRouteContext {
  expiresAt: number
}

const DEFAULT_TTL_MS = 10 * 60 * 1000
const MAX_CLAIMS = 512

/**
 * 认领票据：Gateway 用它判断"这次发送是不是由该扩展为这条消息赢得的"。
 *
 * token 绑定四元组（账号 / 会话 / 事件 / 扩展），跨扩展或跨会话复用一律不认。
 * 票据只存在内存：进程重启、扩展停用、账号切换后自然失效，不需要落盘。
 */
export class ExtensionRouteClaimStore {
  private readonly claims = new Map<string, ClaimRecord>()

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly ttlMs: number = DEFAULT_TTL_MS
  ) {}

  issue(context: Omit<ExtensionRouteContext, 'claimToken' | 'claimedAt'>): ExtensionRouteContext {
    const claimedAt = this.now()
    const claimToken = createHash('sha256')
      .update(
        `${context.accountId}\u0001${context.conversationId}\u0001${context.eventId}\u0001${context.extensionId}\u0001${randomBytes(8).toString('hex')}`
      )
      .digest('hex')
    const record: ClaimRecord = {
      ...context,
      claimToken,
      claimedAt,
      expiresAt: claimedAt + this.ttlMs
    }
    this.claims.set(claimToken, record)
    this.trim()
    return { ...context, claimToken, claimedAt }
  }

  /** 校验四元组；不匹配返回原因，供 Gateway 给出可诊断的错误码。 */
  verify(
    claimToken: string,
    binding: { accountId: string; conversationId: string; eventId?: string; extensionId: string }
  ): { ok: true; claim: ExtensionRouteContext } | { ok: false; reason: string } {
    const token = String(claimToken || '')
    if (!token) return { ok: false, reason: '缺少认领票据' }
    const record = this.claims.get(token)
    if (!record) return { ok: false, reason: '认领票据不存在或已失效' }
    if (record.expiresAt <= this.now()) {
      this.claims.delete(token)
      return { ok: false, reason: '认领票据已过期' }
    }
    if (record.accountId !== binding.accountId)
      return { ok: false, reason: '认领票据不属于当前账号' }
    if (record.extensionId !== binding.extensionId)
      return { ok: false, reason: '认领票据不属于该扩展' }
    if (record.conversationId !== binding.conversationId) {
      return { ok: false, reason: '认领票据与目标会话不一致' }
    }
    if (binding.eventId && record.eventId !== binding.eventId) {
      return { ok: false, reason: '认领票据与事件不一致' }
    }
    return { ok: true, claim: { ...record } }
  }

  /** 扩展停用 / 卸载时立刻作废它的票据。 */
  revokeExtension(extensionId: string): void {
    for (const [token, record] of this.claims) {
      if (record.extensionId === extensionId) this.claims.delete(token)
    }
  }

  revokeAccount(accountId: string): void {
    for (const [token, record] of this.claims) {
      if (record.accountId === accountId) this.claims.delete(token)
    }
  }

  /** 诊断用：某条事件当前是否有有效认领。 */
  findByEvent(eventId: string): ExtensionRouteContext | null {
    for (const record of this.claims.values()) {
      if (record.eventId === eventId && record.expiresAt > this.now()) return { ...record }
    }
    return null
  }

  size(): number {
    return this.claims.size
  }

  private trim(): void {
    const now = this.now()
    for (const [token, record] of this.claims) {
      if (record.expiresAt <= now) this.claims.delete(token)
    }
    if (this.claims.size <= MAX_CLAIMS) return
    const overflow = this.claims.size - MAX_CLAIMS
    let removed = 0
    for (const token of this.claims.keys()) {
      this.claims.delete(token)
      removed += 1
      if (removed >= overflow) break
    }
  }
}
