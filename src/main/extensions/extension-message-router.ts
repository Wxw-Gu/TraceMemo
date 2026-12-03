import { randomUUID } from 'node:crypto'
import type { ExtensionMessageEvent } from '../../shared/extensions/events'
import {
  type ExtensionRouteContext,
  type ExtensionRouteParticipant,
  type ExtensionRouteRecord,
  type ExtensionRouteStatus,
  type ExtensionRoutingConfig,
  type ExtensionRoutingMode
} from '../../shared/extensions/routing'

/** 参与路由的扩展句柄；由 ExtensionManager 按运行时状态构造。 */
export interface ExtensionRoutingCandidate {
  extensionId: string
  mode: ExtensionRoutingMode
  priority: number
  /** false 表示旧 API v1 扩展：只能走传统广播，不能参与认领。 */
  supportsRouting: boolean
  /** 必须无副作用：只做判定，不做 AI / 下载 / 发送 / 通知。 */
  match: (
    event: ExtensionMessageEvent,
    timeoutMs: number
  ) => Promise<{ claim: boolean; reason: string }>
  execute: (
    event: ExtensionMessageEvent,
    context: ExtensionRouteContext
  ) => Promise<{ ok: boolean; error?: string }>
  /** 传统广播（observer 与旧扩展共用）。 */
  deliver: (event: ExtensionMessageEvent) => boolean
}

export interface ExtensionMessageRouterDependencies {
  getConfig: () => ExtensionRoutingConfig
  /** 按消息过滤候选：扩展只应看到自己订阅声明范围内的会话与消息类型。 */
  listCandidates: (event: ExtensionMessageEvent) => ExtensionRoutingCandidate[]
  /**
   * 声明了路由、但被订阅过滤掉的扩展及理由。
   *
   * 它们进不了候选，也就在记录里完全不出现——用户看到的是「消息没人认领」，
   * 却查不到某个扩展为什么连问都没被问。诊断要能一句话说清。
   */
  listExclusions?: (event: ExtensionMessageEvent) => Array<{ extensionId: string; reason: string }>
  getAccountId: () => string
  issueClaim: (
    context: Omit<ExtensionRouteContext, 'claimToken' | 'claimedAt'>
  ) => ExtensionRouteContext
  now?: () => number
  matchTimeoutMs?: number
  executeTimeoutMs?: number
  maxConcurrent?: number
  maxRecords?: number
  onRecord?: (record: ExtensionRouteRecord) => void
}

export interface ExtensionRouteOutcome {
  status: ExtensionRouteStatus
  claimedBy: string
  usedFallback: boolean
  elapsedMs: number
  participants: ExtensionRouteParticipant[]
}

const DEFAULT_MATCH_TIMEOUT_MS = 300
const DEFAULT_EXECUTE_TIMEOUT_MS = 30_000
const DEFAULT_CONCURRENCY = 4
const DEFAULT_MAX_RECORDS = 200

/**
 * 两阶段消息路由。
 *
 * 阶段一 `match` 严格限时且禁止副作用；只有返回 claim 的第一个扩展取得认领，
 * 其余扩展（含迟到的 match 结果）不得再接管。阶段二 `execute` 在认领者内部执行，
 * 失败 / 超时都不触发兜底——重复发送比不回复更难收拾。
 */
export class ExtensionMessageRouter {
  private readonly now: () => number
  private readonly records: ExtensionRouteRecord[] = []
  private readonly pendingEvents = new Set<string>()
  private readonly waiting: Array<() => void> = []
  private active = 0

  constructor(private readonly dependencies: ExtensionMessageRouterDependencies) {
    this.now = dependencies.now ?? (() => Date.now())
  }

  /** 入口绝不抛：挂在 MessageListener 的投递循环上。 */
  handleMessage(event: ExtensionMessageEvent): void {
    try {
      void this.enqueue(event)
    } catch (error) {
      console.warn(
        `[ExtensionRouter] 入队失败：${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  /** 供页面「测试消息路由」使用：只跑 match，不执行、不产生通知与发送。 */
  async simulate(event: ExtensionMessageEvent): Promise<ExtensionRouteRecord> {
    const config = this.dependencies.getConfig()
    const candidates = this.dependencies.listCandidates(event)
    const participants: ExtensionRouteParticipant[] = []
    const excluded: Array<{ extensionId: string; reason: string }> = []
    const startedAt = this.now()

    if (!config.enabled) {
      return this.buildRecord(event, [], [], '', 'skipped', false, this.now() - startedAt, [
        { extensionId: '*', reason: '独占路由已关闭，全部走传统广播' }
      ])
    }
    const { exclusive, fallback, observed } = this.partition(candidates, excluded)
    this.collectExclusions(event, excluded)
    for (const candidate of observed) {
      excluded.push({ extensionId: candidate.extensionId, reason: 'observer 模式：不参与认领' })
    }
    const matched = await this.runMatchPhase(event, exclusive, participants)
    let claimedBy = matched ? matched.extensionId : ''
    let usedFallback = false
    if (!matched && fallback.length) {
      usedFallback = true
      const fallbackClaim = await this.runMatchPhase(event, fallback, participants)
      claimedBy = fallbackClaim ? fallbackClaim.extensionId : ''
    }
    return this.buildRecord(
      event,
      participants,
      excluded,
      claimedBy,
      claimedBy ? 'claimed' : 'skipped',
      usedFallback,
      this.now() - startedAt
    )
  }

  listRecords(limit = 50): ExtensionRouteRecord[] {
    const count = Math.max(1, Math.min(limit, this.records.length))
    return this.records.slice(0, count).map((record) => ({ ...record }))
  }

  clearRecords(): void {
    this.records.length = 0
  }

  stats(): { active: number; waiting: number; records: number } {
    return { active: this.active, waiting: this.waiting.length, records: this.records.length }
  }

  private async enqueue(event: ExtensionMessageEvent): Promise<void> {
    const key = this.claimKey(event)
    if (this.pendingEvents.has(key)) return
    this.pendingEvents.add(key)
    try {
      await this.acquire()
      try {
        await this.route(event)
      } finally {
        this.release()
      }
    } finally {
      this.pendingEvents.delete(key)
    }
  }

  private async route(event: ExtensionMessageEvent): Promise<void> {
    const config = this.dependencies.getConfig()
    const candidates = this.dependencies.listCandidates(event)
    const startedAt = this.now()
    const participants: ExtensionRouteParticipant[] = []
    const excluded: Array<{ extensionId: string; reason: string }> = []

    if (!config.enabled) {
      for (const candidate of candidates) candidate.deliver(event)
      this.pushRecord(
        this.buildRecord(event, [], [], '', 'skipped', false, this.now() - startedAt, [
          { extensionId: '*', reason: '独占路由已关闭，全部走传统广播' }
        ])
      )
      return
    }

    const { exclusive, fallback, observed } = this.partition(candidates, excluded)
    this.collectExclusions(event, excluded)

    // observer 与旧扩展：并行投递，不参与认领、不阻塞后续流程。
    const legacy = candidates.filter(
      (candidate) => !candidate.supportsRouting && !observed.includes(candidate)
    )
    for (const candidate of observed.concat(legacy)) {
      if (candidate.supportsRouting && candidate.mode === 'observer') {
        excluded.push({ extensionId: candidate.extensionId, reason: 'observer 模式：不参与认领' })
      }
      try {
        candidate.deliver(event)
      } catch (error) {
        console.warn(
          `[ExtensionRouter] 观察投递失败 ${candidate.extensionId}: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }

    let claimed = await this.runMatchPhase(event, exclusive, participants)
    let usedFallback = false
    if (!claimed && fallback.length) {
      usedFallback = true
      claimed = await this.runMatchPhase(event, fallback, participants)
    }

    if (!claimed) {
      this.pushRecord(
        this.buildRecord(
          event,
          participants,
          excluded,
          '',
          'skipped',
          usedFallback,
          this.now() - startedAt
        )
      )
      return
    }

    const context = this.dependencies.issueClaim({
      eventId: event.eventId,
      accountId: this.dependencies.getAccountId(),
      conversationId: event.conversationId,
      extensionId: claimed.extensionId
    })
    const winner = claimed
    const participant = participants.find((item) => item.extensionId === winner.extensionId)
    if (participant) participant.status = 'claimed'

    const executed = await runWithTimeout(
      () => winner.execute(event, context),
      this.dependencies.executeTimeoutMs ?? DEFAULT_EXECUTE_TIMEOUT_MS
    )
    // execute 既可能抛异常，也可能正常返回 `{ ok: false }`（扩展自己报告失败）；
    // 两种情况都必须记成 failed，否则诊断页会把"发送失败"显示成"已完成"。
    const reportedFailure = executed.ok && executed.value && executed.value.ok === false
    let status: ExtensionRouteStatus = 'completed'
    if (!executed.ok || reportedFailure) {
      status = executed.timedOut ? 'timed_out' : 'failed'
    }
    if (participant) {
      participant.status = status
      participant.reason =
        (reportedFailure && executed.value && executed.value.error) ||
        executed.error ||
        (executed.timedOut ? '执行超时' : '')
    }
    this.pushRecord(
      this.buildRecord(
        event,
        participants,
        excluded,
        claimed.extensionId,
        status,
        usedFallback,
        this.now() - startedAt
      )
    )
  }

  /** 依次匹配，第一个 claim 即返回；超时与异常都只算"没认领"。 */
  private async runMatchPhase(
    event: ExtensionMessageEvent,
    candidates: ExtensionRoutingCandidate[],
    participants: ExtensionRouteParticipant[]
  ): Promise<ExtensionRoutingCandidate | null> {
    const timeoutMs = this.dependencies.matchTimeoutMs ?? DEFAULT_MATCH_TIMEOUT_MS
    for (const candidate of candidates) {
      const startedAt = this.now()
      const result = await runWithTimeout(() => candidate.match(event, timeoutMs), timeoutMs)
      const elapsedMs = this.now() - startedAt
      const participant: ExtensionRouteParticipant = {
        extensionId: candidate.extensionId,
        mode: candidate.mode,
        priority: candidate.priority,
        status: 'skipped',
        reason: '',
        elapsedMs
      }
      if (result.timedOut) {
        participant.status = 'timed_out'
        participant.reason = `匹配超时（${timeoutMs}ms），视为未认领`
      } else if (!result.ok || !result.value) {
        participant.status = 'rejected'
        participant.reason = result.error || '匹配调用失败'
      } else {
        participant.reason = result.value.reason || ''
        participant.status = result.value.claim ? 'claimed' : 'skipped'
      }
      participants.push(participant)
      // 认领即终态：后续扩展（含迟到的 match 结果）不再匹配。
      if (participant.status === 'claimed') return candidate
    }
    return null
  }

  private collectExclusions(
    event: ExtensionMessageEvent,
    excluded: Array<{ extensionId: string; reason: string }>
  ): void {
    if (!this.dependencies.listExclusions) return
    try {
      for (const item of this.dependencies.listExclusions(event)) {
        if (!item || !item.extensionId) continue
        if (excluded.some((entry) => entry.extensionId === item.extensionId)) continue
        excluded.push({ extensionId: item.extensionId, reason: item.reason || '未参与本条消息' })
      }
    } catch (error) {
      console.warn(
        `[ExtensionRouter] 订阅排除项收集失败：${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  private partition(
    candidates: ExtensionRoutingCandidate[],
    excluded: Array<{ extensionId: string; reason: string }>
  ): {
    exclusive: ExtensionRoutingCandidate[]
    fallback: ExtensionRoutingCandidate[]
    observed: ExtensionRoutingCandidate[]
  } {
    const exclusive: ExtensionRoutingCandidate[] = []
    const fallback: ExtensionRoutingCandidate[] = []
    const observed: ExtensionRoutingCandidate[] = []
    for (const candidate of candidates) {
      if (!candidate.supportsRouting) {
        excluded.push({
          extensionId: candidate.extensionId,
          reason: '传统广播模式：不参与独占认领'
        })
        continue
      }
      if (candidate.mode === 'observer') observed.push(candidate)
      else if (candidate.mode === 'fallback') fallback.push(candidate)
      else exclusive.push(candidate)
    }
    const byPriority = (
      left: ExtensionRoutingCandidate,
      right: ExtensionRoutingCandidate
    ): number => left.priority - right.priority || left.extensionId.localeCompare(right.extensionId)
    return { exclusive: exclusive.sort(byPriority), fallback: fallback.sort(byPriority), observed }
  }

  private buildRecord(
    event: ExtensionMessageEvent,
    participants: ExtensionRouteParticipant[],
    excluded: Array<{ extensionId: string; reason: string }>,
    claimedBy: string,
    status: ExtensionRouteStatus,
    usedFallback: boolean,
    elapsedMs: number,
    excludedOverride?: Array<{ extensionId: string; reason: string }>
  ): ExtensionRouteRecord {
    return {
      id: `route-${randomUUID()}`,
      at: this.now(),
      accountId: this.dependencies.getAccountId(),
      conversationId: event.conversationId,
      messageType: event.type,
      mentionsMe: event.mentionsMe === true,
      preview: buildPreview(event),
      participants,
      claimedBy,
      status,
      usedFallback,
      elapsedMs,
      excluded: excludedOverride || excluded
    }
  }

  private pushRecord(record: ExtensionRouteRecord): void {
    this.records.unshift(record)
    const limit = this.dependencies.maxRecords ?? DEFAULT_MAX_RECORDS
    if (this.records.length > limit) this.records.length = limit
    this.dependencies.onRecord?.(record)
  }

  private claimKey(event: ExtensionMessageEvent): string {
    return `${this.dependencies.getAccountId()}\u0001${event.conversationId}\u0001${event.eventId}`
  }

  private acquire(): Promise<void> {
    const limit = Math.max(1, this.dependencies.maxConcurrent ?? DEFAULT_CONCURRENCY)
    if (this.active < limit) {
      this.active += 1
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      this.waiting.push(() => {
        this.active += 1
        resolve()
      })
    })
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1)
    const next = this.waiting.shift()
    if (next) next()
  }
}

/** 只保留 40 字诊断片段：路由记录不落完整聊天正文。 */
function buildPreview(event: ExtensionMessageEvent): string {
  const raw = typeof event.text === 'string' ? event.text : ''
  const text = raw.replace(/\s+/g, ' ').trim()
  if (!text) return `[${event.type}]`
  return text.length > 40 ? `${text.slice(0, 40)}…` : text
}

async function runWithTimeout<T>(
  run: () => Promise<T> | T,
  timeoutMs: number
): Promise<{ ok: boolean; value?: T; error?: string; timedOut: boolean }> {
  let timer: NodeJS.Timeout | null = null
  try {
    const value = await Promise.race([
      Promise.resolve().then(run),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('路由阶段超时')), Math.max(1, timeoutMs))
      })
    ])
    return { ok: true, value, timedOut: false }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, error: message, timedOut: message === '路由阶段超时' }
  } finally {
    if (timer) clearTimeout(timer)
  }
}
