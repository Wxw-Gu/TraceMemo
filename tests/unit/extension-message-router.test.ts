import { describe, expect, it, vi } from 'vitest'
import {
  ExtensionMessageRouter,
  type ExtensionRoutingCandidate
} from '../../src/main/extensions/extension-message-router'
import { ExtensionRouteClaimStore } from '../../src/main/extensions/extension-route-claims'
import type { ExtensionMessageEvent } from '../../src/shared/extensions/events'
import type { ExtensionRoutingConfig, ExtensionRoutingMode } from '../../src/shared/extensions/routing'

const ACCOUNT = 'wxid_me'

function event(overrides: Partial<ExtensionMessageEvent> = {}): ExtensionMessageEvent {
  return {
    eventId: 'evt-1',
    accountId: ACCOUNT,
    conversationId: 'room@chatroom',
    messageId: 'm-1',
    senderId: 'wxid_friend',
    senderName: '朋友',
    isGroup: true,
    isSelf: false,
    type: 'text',
    text: '@机器人 来点视频',
    mentionsMe: true,
    timestamp: 1_000,
    ...overrides
  } as ExtensionMessageEvent
}

interface FakeSpec {
  extensionId: string
  mode?: ExtensionRoutingMode
  priority?: number
  supportsRouting?: boolean
  claim?: boolean | (() => Promise<boolean> | boolean)
  matchDelayMs?: number
  matchError?: string
  executeError?: string
  delivered?: boolean
}

function fake(spec: FakeSpec): {
  candidate: ExtensionRoutingCandidate
  match: ReturnType<typeof vi.fn>
  execute: ReturnType<typeof vi.fn>
  deliver: ReturnType<typeof vi.fn>
} {
  const match = vi.fn(async (_event: ExtensionMessageEvent, _timeoutMs: number) => {
    if (spec.matchDelayMs) {
      await new Promise((resolve) => setTimeout(resolve, spec.matchDelayMs as number))
    }
    if (spec.matchError) throw new Error(spec.matchError)
    const claim =
      typeof spec.claim === 'function' ? await spec.claim() : spec.claim !== false
    return { claim, reason: claim ? '命中' : '未命中' }
  })
  const execute = vi.fn(async () => {
    if (spec.executeError) return { ok: false, error: spec.executeError }
    return { ok: true }
  })
  const deliver = vi.fn(() => true)
  return {
    candidate: {
      extensionId: spec.extensionId,
      mode: spec.mode ?? 'exclusive',
      priority: spec.priority ?? 10,
      supportsRouting: spec.supportsRouting !== false,
      match: match as unknown as ExtensionRoutingCandidate['match'],
      execute: execute as unknown as ExtensionRoutingCandidate['execute'],
      deliver: deliver as unknown as ExtensionRoutingCandidate['deliver']
    },
    match,
    execute,
    deliver
  }
}

function router(
  candidates: Array<{ candidate: ExtensionRoutingCandidate }>,
  options: {
    enabled?: boolean
    entries?: Array<{ extensionId: string; mode: ExtensionRoutingMode; priority: number }>
    matchTimeoutMs?: number
    executeTimeoutMs?: number
    exclusions?: Array<{ extensionId: string; reason: string }>
  } = {}
): { router: ExtensionMessageRouter; claims: ExtensionRouteClaimStore } {
  const claims = new ExtensionRouteClaimStore(() => 1_000, 2_000)
  const config: ExtensionRoutingConfig = {
    enabled: options.enabled !== false,
    updatedAt: 0,
    entries: options.entries
      ? options.entries.map((entry) => ({ ...entry, updatedAt: 0 }))
      : candidates.map(({ candidate }) => ({
          extensionId: candidate.extensionId,
          mode: candidate.mode,
          priority: candidate.priority,
          updatedAt: 0
        }))
  }
  const instance = new ExtensionMessageRouter({
    getConfig: () => config,
    listCandidates: () => candidates.map(({ candidate }) => candidate),
    ...(options.exclusions ? { listExclusions: () => options.exclusions! } : {}),
    getAccountId: () => ACCOUNT,
    issueClaim: (input) => claims.issue(input),
    now: () => 1_000,
    ...(options.matchTimeoutMs ? { matchTimeoutMs: options.matchTimeoutMs } : {}),
    ...(options.executeTimeoutMs ? { executeTimeoutMs: options.executeTimeoutMs } : {})
  })
  return { router: instance, claims }
}

/** 路由是异步投递的，测试里轮询到记录出现为止。 */
async function settle(instance: ExtensionMessageRouter, expected = 1): Promise<void> {
  for (let index = 0; index < 200; index += 1) {
    if (instance.listRecords(10).length >= expected) return
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  throw new Error('路由记录未生成')
}

describe('扩展消息路由：两阶段认领', () => {
  it('① 第一个认领的扩展独占执行，后面的扩展不再被询问', async () => {
    const first = fake({ extensionId: 'ext.a', priority: 10, claim: true })
    const second = fake({ extensionId: 'ext.b', priority: 20, claim: true })
    const { router: instance } = router([first, second])
    instance.handleMessage(event())
    await settle(instance)

    expect(first.execute).toHaveBeenCalledTimes(1)
    expect(second.match).not.toHaveBeenCalled()
    expect(second.execute).not.toHaveBeenCalled()
    const record = instance.listRecords(1)[0]
    expect(record.claimedBy).toBe('ext.a')
    expect(record.status).toBe('completed')
  })

  it('② 优先级小的先被询问，未被认领时顺延到下一条', async () => {
    const late = fake({ extensionId: 'ext.late', priority: 90, claim: true })
    const early = fake({ extensionId: 'ext.early', priority: 1, claim: false })
    const { router: instance } = router([late, early])
    instance.handleMessage(event())
    await settle(instance)

    const record = instance.listRecords(1)[0]
    expect(record.participants.map((item) => item.extensionId)).toEqual(['ext.early', 'ext.late'])
    expect(record.claimedBy).toBe('ext.late')
  })

  it('③ 所有 exclusive 都未认领时才执行 fallback', async () => {
    const exclusive = fake({ extensionId: 'ext.ex', priority: 10, claim: false })
    const fallback = fake({ extensionId: 'ext.fb', mode: 'fallback', priority: 90, claim: true })
    const { router: instance } = router([exclusive, fallback])
    instance.handleMessage(event())
    await settle(instance)

    expect(fallback.execute).toHaveBeenCalledTimes(1)
    const record = instance.listRecords(1)[0]
    expect(record.usedFallback).toBe(true)
    expect(record.claimedBy).toBe('ext.fb')
  })

  it('④ exclusive 认领后 fallback 完全不参与', async () => {
    const exclusive = fake({ extensionId: 'ext.ex', priority: 10, claim: true })
    const fallback = fake({ extensionId: 'ext.fb', mode: 'fallback', priority: 90, claim: true })
    const { router: instance } = router([exclusive, fallback])
    instance.handleMessage(event())
    await settle(instance)

    expect(fallback.match).not.toHaveBeenCalled()
    expect(instance.listRecords(1)[0].usedFallback).toBe(false)
  })

  it('⑤ observer 并行收到广播，但不参与认领', async () => {
    const observer = fake({
      extensionId: 'ext.observer',
      mode: 'observer',
      priority: 100,
      claim: true
    })
    const exclusive = fake({ extensionId: 'ext.ex', priority: 10, claim: true })
    const { router: instance } = router([exclusive, observer])
    instance.handleMessage(event())
    await settle(instance)

    expect(observer.deliver).toHaveBeenCalledTimes(1)
    expect(observer.match).not.toHaveBeenCalled()
    expect(observer.execute).not.toHaveBeenCalled()
    const record = instance.listRecords(1)[0]
    expect(record.excluded.some((item) => item.extensionId === 'ext.observer')).toBe(true)
  })

  it('⑥ match 超时视为未认领，后续扩展继续匹配', async () => {
    const slow = fake({ extensionId: 'ext.slow', priority: 10, matchDelayMs: 60, claim: true })
    const fast = fake({ extensionId: 'ext.fast', priority: 80, claim: true })
    const { router: instance } = router([slow, fast], { matchTimeoutMs: 10 })
    instance.handleMessage(event())
    await settle(instance)

    const record = instance.listRecords(1)[0]
    const slowPart = record.participants.find((item) => item.extensionId === 'ext.slow')
    expect(slowPart?.status).toBe('timed_out')
    expect(record.claimedBy).toBe('ext.fast')
  })

  it('⑦ match 抛异常按拒绝处理，不中断整轮', async () => {
    const broken = fake({ extensionId: 'ext.broken', priority: 10, matchError: 'boom' })
    const healthy = fake({ extensionId: 'ext.healthy', priority: 20, claim: true })
    const { router: instance } = router([broken, healthy])
    instance.handleMessage(event())
    await settle(instance)

    const record = instance.listRecords(1)[0]
    expect(record.participants[0].status).toBe('rejected')
    expect(record.claimedBy).toBe('ext.healthy')
  })

  it('⑧ execute 失败不触发兜底（避免重复发送）', async () => {
    const winner = fake({ extensionId: 'ext.win', priority: 10, claim: true, executeError: '发送失败' })
    const fallback = fake({ extensionId: 'ext.fb', mode: 'fallback', priority: 90, claim: true })
    const { router: instance } = router([winner, fallback])
    instance.handleMessage(event())
    await settle(instance)

    expect(fallback.execute).not.toHaveBeenCalled()
    const record = instance.listRecords(1)[0]
    expect(record.status).toBe('failed')
    expect(record.claimedBy).toBe('ext.win')
  })

  it('⑨ 同一条事件重复投递只处理一次', async () => {
    const only = fake({ extensionId: 'ext.a', priority: 10, claim: true, matchDelayMs: 5 })
    const { router: instance } = router([only])
    const payload = event()
    instance.handleMessage(payload)
    instance.handleMessage(payload)
    await settle(instance)
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(only.execute).toHaveBeenCalledTimes(1)
    expect(instance.listRecords(10)).toHaveLength(1)
  })

  it('⑩ 路由总开关关闭时全部退回传统广播', async () => {
    const one = fake({ extensionId: 'ext.a', priority: 10 })
    const two = fake({ extensionId: 'ext.b', priority: 20 })
    const { router: instance } = router([one, two], { enabled: false })
    instance.handleMessage(event())
    await settle(instance)

    expect(one.deliver).toHaveBeenCalledTimes(1)
    expect(two.deliver).toHaveBeenCalledTimes(1)
    expect(one.match).not.toHaveBeenCalled()
    expect(instance.listRecords(1)[0].excluded[0].reason).toContain('传统广播')
  })

  it('⑪ 未适配新协议的传统扩展在独占模式下仍收到广播', async () => {
    const legacy = fake({ extensionId: 'ext.legacy', priority: 5, supportsRouting: false })
    const exclusive = fake({ extensionId: 'ext.ex', priority: 10, claim: true })
    const { router: instance } = router([legacy, exclusive])
    instance.handleMessage(event())
    await settle(instance)

    expect(legacy.deliver).toHaveBeenCalledTimes(1)
    expect(legacy.match).not.toHaveBeenCalled()
    expect(exclusive.execute).toHaveBeenCalledTimes(1)
  })

  it('⑫ 路由记录只保留 40 字预览，不落完整正文', async () => {
    const only = fake({ extensionId: 'ext.a', priority: 10, claim: false })
    const { router: instance } = router([only])
    const long = '这是一条很长的消息'.repeat(20)
    instance.handleMessage(event({ text: long }))
    await settle(instance)

    const record = instance.listRecords(1)[0]
    expect(record.preview.length).toBeLessThanOrEqual(41)
    expect(record.preview.startsWith('这是一条很长的消息')).toBe(true)
  })

  it('⑬ 未进候选的扩展也出现在排除列表，并带上订阅过滤理由', async () => {
    const only = fake({ extensionId: 'ext.a', priority: 10, claim: true })
    const { router: instance } = router([only], {
      exclusions: [
        { extensionId: 'ext.video', reason: '订阅过滤：订阅要求 @ 我，本条没有真正 @ 到我' }
      ]
    })
    instance.handleMessage(event())
    await settle(instance)

    expect(instance.listRecords(1)[0].excluded).toContainEqual({
      extensionId: 'ext.video',
      reason: '订阅过滤：订阅要求 @ 我，本条没有真正 @ 到我'
    })
  })
})

describe('扩展消息路由：测试消息只跑匹配', () => {
  it('⑬ simulate 不执行 handle，也不产生认领票据', async () => {
    const claimed = fake({ extensionId: 'ext.a', priority: 10, claim: true })
    const { router: instance, claims } = router([claimed])
    const record = await instance.simulate(event({ eventId: 'sim-1' }))

    expect(claimed.match).toHaveBeenCalledTimes(1)
    expect(claimed.execute).not.toHaveBeenCalled()
    expect(claimed.deliver).not.toHaveBeenCalled()
    expect(record.claimedBy).toBe('ext.a')
    expect(claims.size()).toBe(0)
    expect(instance.listRecords(10)).toHaveLength(0)
  })
})

describe('认领票据校验', () => {
  it('⑭ 票据绑定会话：换一个会话发送被拒', () => {
    const store = new ExtensionRouteClaimStore(() => 1_000, 2_000)
    const claim = store.issue({
      eventId: 'evt-1',
      accountId: ACCOUNT,
      conversationId: 'room@chatroom',
      extensionId: 'ext.a'
    })
    expect(
      store.verify(claim.claimToken, {
        accountId: ACCOUNT,
        conversationId: 'room@chatroom',
        extensionId: 'ext.a'
      })
    ).toMatchObject({ ok: true })
    expect(
      store.verify(claim.claimToken, {
        accountId: ACCOUNT,
        conversationId: 'other@chatroom',
        extensionId: 'ext.a'
      })
    ).toMatchObject({ ok: false })
  })

  it('⑮ 票据绑定扩展：别的扩展不能复用', () => {
    const store = new ExtensionRouteClaimStore(() => 1_000, 2_000)
    const claim = store.issue({
      eventId: 'evt-1',
      accountId: ACCOUNT,
      conversationId: 'room@chatroom',
      extensionId: 'ext.a'
    })
    expect(
      store.verify(claim.claimToken, {
        accountId: ACCOUNT,
        conversationId: 'room@chatroom',
        extensionId: 'ext.b'
      })
    ).toMatchObject({ ok: false })
  })

  it('⑯ 票据过期后失效', () => {
    let now = 1_000
    const store = new ExtensionRouteClaimStore(() => now, 500)
    const claim = store.issue({
      eventId: 'evt-1',
      accountId: ACCOUNT,
      conversationId: 'room@chatroom',
      extensionId: 'ext.a'
    })
    now = 1_400
    expect(
      store.verify(claim.claimToken, {
        accountId: ACCOUNT,
        conversationId: 'room@chatroom',
        extensionId: 'ext.a'
      })
    ).toMatchObject({ ok: true })
    now = 1_600
    expect(
      store.verify(claim.claimToken, {
        accountId: ACCOUNT,
        conversationId: 'room@chatroom',
        extensionId: 'ext.a'
      })
    ).toMatchObject({ ok: false })
  })

  it('⑰ 扩展停用后票据立刻作废', () => {
    const store = new ExtensionRouteClaimStore(() => 1_000, 2_000)
    const claim = store.issue({
      eventId: 'evt-1',
      accountId: ACCOUNT,
      conversationId: 'room@chatroom',
      extensionId: 'ext.a'
    })
    store.revokeExtension('ext.a')
    expect(
      store.verify(claim.claimToken, {
        accountId: ACCOUNT,
        conversationId: 'room@chatroom',
        extensionId: 'ext.a'
      })
    ).toMatchObject({ ok: false })
  })
})
