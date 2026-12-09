import test from 'node:test'
import assert from 'node:assert/strict'

import engineModule from '../lib/sync-engine.js'
import configModule from '../lib/config.js'
import {
  createFakeTm,
  createFakeServer,
  createFakeFetch,
  msg,
  GROUP_A,
  GROUP_B
} from './helpers/fake-tm.mjs'

const { createSyncEngine, OVERLAP_MS, WINDOW_MS } = engineModule
const { normalizeConfig } = configModule

const NOW = 1_765_000_000_000 + 50_000_000
const DAY = 86_400_000

function setup({
  messages = [],
  config = {},
  server = createFakeServer(),
  secrets = { ingestToken: 'tok' }
} = {}) {
  const fake = createFakeTm({ messages, secrets })
  const cfg = normalizeConfig({
    enabled: true,
    endpoint: 'http://tv.local',
    groups: [
      { id: GROUP_A, name: '群 A' },
      { id: GROUP_B, name: '群 B' }
    ],
    backfillDays: 3,
    ...config
  })
  let clock = NOW
  const engine = createSyncEngine({
    tm: fake.tm,
    loadConfig: async () => cfg,
    fetchImpl: server.fetchImpl,
    now: () => clock
  })
  return { fake, engine, server, cfg, advance: (ms) => (clock += ms), now: () => clock }
}

test('首次同步按回补天数拉历史，按类型过滤，推进断点到本轮结束', async () => {
  const messages = [
    msg(),
    msg({ type: 'image', text: '' }),
    msg({ type: 'system', text: '张三加入群聊' }),
    msg({ conversationId: GROUP_B, senderName: 'Bob' }),
    msg({ timestamp: NOW - 10 * DAY }) // 超出回补范围
  ]
  const { engine, server, fake } = setup({ messages })
  const result = await engine.runOnce()
  assert.deepEqual(result, { ok: true })

  const rows = [...server.rows.values()]
  assert.equal(rows.length, 3)
  assert.deepEqual(rows.map((r) => r.group).sort(), ['群 A', '群 A', '群 B'])
  assert.ok(rows.some((r) => r.content === '[图片]'))
  assert.equal(server.calls[0].headers.Authorization, 'Bearer tok')

  const state = await engine.getState()
  assert.equal(state.checkpoints[GROUP_A], NOW)
  assert.equal(state.groups[GROUP_A].inserted, 2)
  assert.equal(state.lastSuccessAt, NOW)
  assert.equal(fake.queries[0].startTime, NOW - 3 * DAY - OVERLAP_MS)
  assert.equal(fake.queries[0].order, 'asc')
})

test('没有新消息时不发请求；新消息只发增量，重叠窗口内的旧消息不重发', async () => {
  const { engine, server, fake, advance, now } = setup({
    messages: [msg({ timestamp: NOW - 1000 })]
  })
  await engine.runOnce()
  assert.equal(server.calls.length, 1)

  advance(60_000)
  await engine.runOnce()
  assert.equal(server.calls.length, 1, '无新消息不应发请求')

  fake.addMessages(msg({ timestamp: now() - 500 }))
  advance(60_000)
  await engine.runOnce()
  assert.equal(server.calls.length, 2)
  assert.equal(server.calls[1].payload.count, 1)
  assert.equal(server.rows.size, 2)
})

test('分页与分批：1200 条按 batchSize 切批，查询带游标', async () => {
  const messages = Array.from({ length: 1200 }, (_, i) => msg({ timestamp: NOW - DAY + i * 1000 }))
  const { engine, server, fake } = setup({ messages, config: { batchSize: 500 } })
  assert.equal((await engine.runOnce()).ok, true)
  assert.deepEqual(
    server.calls.map((c) => c.payload.count),
    [500, 500, 200]
  )
  assert.equal(server.rows.size, 1200)
  assert.ok(fake.queries.some((q) => q.cursor))
})

test('中途入库失败：断点停在最后成功批次，恢复后补齐且不重复', async () => {
  const messages = Array.from({ length: 30 }, (_, i) => msg({ timestamp: NOW - DAY + i * 1000 }))
  const real = createFakeServer()
  let failNext = false
  let batches = 0
  const flaky = createFakeFetch(async (payload, call) => {
    batches += 1
    if (batches === 2 || failNext) return { status: 503, body: { detail: 'db down' } }
    const res = await real.fetchImpl(call.url, {
      method: call.method,
      headers: call.headers,
      body: JSON.stringify(payload)
    })
    return { status: res.status, body: JSON.parse(await res.text()) }
  })
  const { engine, fake } = setup({
    messages,
    server: { fetchImpl: flaky.fetchImpl },
    config: { batchSize: 10, groups: [{ id: GROUP_A, name: 'A' }] }
  })

  const failed = await engine.runOnce()
  assert.equal(failed.ok, false)
  assert.equal(failed.retryable, true)
  let state = await engine.getState()
  assert.equal(state.checkpoints[GROUP_A], messages[9].timestamp)
  assert.equal(state.failures, 1)
  assert.match(state.lastError.message, /503/)
  assert.match(state.groups[GROUP_A].lastError, /503/)
  assert.equal(real.rows.size, 10)

  const ok = await engine.runOnce()
  assert.equal(ok.ok, true)
  state = await engine.getState()
  assert.equal(state.failures, 0)
  assert.equal(state.lastError, null)
  assert.equal(real.rows.size, 30)
  assert.equal(fake.queries.at(-1).startTime, messages[9].timestamp - OVERLAP_MS)
})

test('重启后从持久化断点续跑（新引擎实例共享 storage）', async () => {
  const { engine, fake, server, cfg } = setup({ messages: [msg({ timestamp: NOW - 2000 })] })
  await engine.runOnce()
  fake.addMessages(msg({ timestamp: NOW + 5000 }))
  const restarted = createSyncEngine({
    tm: fake.tm,
    loadConfig: async () => cfg,
    fetchImpl: server.fetchImpl,
    now: () => NOW + 60_000
  })
  await restarted.runOnce()
  const last = fake.queries.at(-1)
  assert.equal(last.startTime, NOW - OVERLAP_MS)
  // 内存去重表随重启清空：重叠窗口内那条旧消息会重发一次，由服务端幂等跳过。
  assert.equal(server.rows.size, 2)
  const lastCall = server.calls.at(-1)
  assert.equal(lastCall.payload.count, 2)
})

test('鉴权失败不可重试，记录错误', async () => {
  const denied = createFakeFetch(() => ({ status: 401, body: { detail: 'Invalid Bearer token' } }))
  const { engine } = setup({
    messages: [msg({ timestamp: NOW - 1000 })],
    server: { fetchImpl: denied.fetchImpl }
  })
  const result = await engine.runOnce()
  assert.equal(result.ok, false)
  assert.equal(result.retryable, false)
  const state = await engine.getState()
  assert.equal(state.lastError.code, 'UNAUTHORIZED')
  assert.equal(state.checkpoints[GROUP_A], undefined)
})

test('宿主数据库未就绪：本轮失败，断点不动', async () => {
  const { engine, fake } = setup({ messages: [msg({ timestamp: NOW - 1000 })] })
  fake.state.queryError = Object.assign(new Error('DATABASE_NOT_READY'), {
    code: 'DATABASE_NOT_READY'
  })
  const result = await engine.runOnce()
  assert.equal(result.ok, false)
  assert.equal(result.retryable, true)
  assert.deepEqual((await engine.getState()).checkpoints, {})
})

test('未启用或配置不完整时什么都不做', async () => {
  const { engine, fake, server } = setup({ messages: [msg()], config: { enabled: false } })
  assert.deepEqual(await engine.runOnce(), { ok: true, skipped: true })
  assert.equal(fake.queries.length, 0)
  assert.equal(server.calls.length, 0)
})

test('长回补按 30 天切窗，每窗都不超过宿主 35 天上限', async () => {
  const { engine, fake } = setup({
    config: { backfillDays: 70, groups: [{ id: GROUP_A, name: 'A' }] }
  })
  await engine.runOnce()
  assert.equal(fake.queries.length, 3)
  for (const q of fake.queries) assert.ok(q.endTime - q.startTime <= WINDOW_MS)
  assert.equal(fake.queries.at(-1).endTime, NOW)
})

test('OCR / 语音转写结果拼进正文', async () => {
  const messages = [
    msg({ type: 'image', text: '', timestamp: NOW - 2000 }),
    msg({ type: 'voice', text: '', timestamp: NOW - 1000 })
  ]
  const { engine, server } = setup({ messages, config: { ocrImages: true, transcribeVoice: true } })
  await engine.runOnce()
  const contents = [...server.rows.values()].map((r) => r.content).sort()
  assert.deepEqual(contents, ['[图片] OCR：公告：周五停牌', '[语音] 转写：明天看 600519'])
})

test('识别失败不阻塞入库', async () => {
  const { engine, server, fake } = setup({
    messages: [msg({ type: 'image', text: '', timestamp: NOW - 1000 })],
    config: { ocrImages: true }
  })
  fake.tm.media.ocrImage = async () => {
    throw new Error('OCR 不可用')
  }
  assert.equal((await engine.runOnce()).ok, true)
  assert.equal([...server.rows.values()][0].content, '[图片]')
  assert.ok(fake.logs.some(([level, m]) => level === 'warn' && m.includes('OCR 不可用')))
})

test('并发触发只跑一轮（单飞）', async () => {
  const { engine, server } = setup({ messages: [msg({ timestamp: NOW - 1000 })] })
  const [a, b] = await Promise.all([engine.runOnce(), engine.runOnce()])
  assert.equal(a, b)
  assert.equal(server.calls.length, 1)
})

test('重置断点后按回补天数重扫，服务端跳过已入库消息', async () => {
  const { engine, server } = setup({ messages: [msg({ timestamp: NOW - 1000 })] })
  await engine.runOnce()
  await engine.resetCheckpoint(GROUP_A)
  assert.equal((await engine.getState()).checkpoints[GROUP_A], undefined)
  await engine.runOnce()
  assert.equal(server.rows.size, 1)
  assert.equal(server.calls.at(-1).payload.count, 1)
})
