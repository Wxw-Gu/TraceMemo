import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
  createFakeTm,
  createFakeFetch,
  createFakeServer,
  msg,
  GROUP_A
} from './helpers/fake-tm.mjs'

const require = createRequire(import.meta.url)
const { createWatchRelay, WATCH_TOKEN_KEY, VOICE_PLACEHOLDER } = require('../lib/watch-relay.js')
const { normalizeWatchConfig, isWatchConversation } = require('../lib/watch-config.js')
const { fingerprintOf } = require('../lib/mapper.js')

const FRIEND = 'wxid_zhangsan'
const FRIEND2 = 'wxid_lisi'
const T0 = 1_765_000_000_000

function setup({ config = {}, messages = [], fetch, clock } = {}) {
  const fake = createFakeTm({ messages, secrets: { [WATCH_TOKEN_KEY]: 'watch-token' } })
  const server = fetch || createFakeServer()
  const time = clock || { now: T0 }
  let cfg = normalizeWatchConfig({ enabled: true, endpoint: 'http://tv.local:8000', ...config })
  const relay = createWatchRelay({
    tm: fake.tm,
    loadConfig: async () => cfg,
    fetchImpl: server.fetchImpl,
    now: () => time.now
  })
  return {
    fake,
    server,
    time,
    relay,
    setConfig: (next) => (cfg = normalizeWatchConfig({ ...cfg, ...next }))
  }
}

/** 好友发来的私聊。 */
function dm(overrides = {}) {
  return msg({ conversationId: FRIEND, senderId: FRIEND, senderName: '张三', ...overrides })
}

/** 同一条消息对应的实时事件。 */
function eventOf(message, extra = {}) {
  return { ...message, isGroup: message.conversationId.endsWith('@chatroom'), ...extra }
}

async function enableAt(env, at) {
  env.time.now = at
  await env.relay.markEnabled()
}

test('未启用或地址无效时不运行', async () => {
  const env = setup({ config: { enabled: false } })
  assert.deepEqual(await env.relay.runOnce(), { ok: true, skipped: true })
  assert.equal(env.server.calls.length, 0)
})

test('只转发启用之后别人发来的私聊，格式符合收件接口', async () => {
  const before = dm({ text: '启用前的旧指令', timestamp: T0 - 60_000 })
  const env = setup({ messages: [before] })
  await enableAt(env, T0)

  const cmd = dm({ text: ' 帮我盯盘 600519 ', timestamp: T0 + 5_000 })
  const mine = dm({ text: '✅ 已建立盯盘', isSelf: true, timestamp: T0 + 6_000 })
  env.fake.addMessages(cmd, mine)
  env.time.now = T0 + 10_000
  assert.equal(await env.relay.noteMessage(eventOf(cmd)), true)
  assert.equal(await env.relay.noteMessage(eventOf(mine)), false)

  const result = await env.relay.runOnce()
  assert.equal(result.ok, true)
  assert.equal(env.server.calls.length, 1)
  const call = env.server.calls[0]
  assert.equal(call.url, 'http://tv.local:8000/api/wechat-watch/inbound')
  assert.equal(call.headers.Authorization, 'Bearer watch-token')
  assert.equal(call.payload.source, 'tracememo')
  assert.equal(call.payload.count, 1)
  assert.deepEqual(call.payload.messages[0], {
    fingerprint: fingerprintOf(cmd),
    wx_friend: '张三',
    wx_id: FRIEND,
    content: '帮我盯盘 600519',
    content_type: 'text',
    timestamp: new Date(Math.floor(cmd.timestamp / 1000) * 1000 + 8 * 3600_000)
      .toISOString()
      .slice(0, 19)
      .concat('+08:00')
  })
})

test('事件过滤：群聊、自己、公众号、图片、模拟事件都不转发', async () => {
  const env = setup()
  await enableAt(env, T0)
  const base = dm({ timestamp: T0 + 1000 })
  const cases = [
    eventOf({ ...base, conversationId: GROUP_A }),
    eventOf(base, { isSelf: true }),
    eventOf({ ...base, conversationId: 'gh_abcdef' }),
    eventOf({ ...base, conversationId: 'filehelper' }),
    eventOf({ ...base, type: 'image' }),
    eventOf(base, { simulated: true })
  ]
  for (const event of cases) assert.equal(await env.relay.noteMessage(event), false)
  assert.equal(env.relay.hasPending(), false)
  assert.equal(isWatchConversation(FRIEND), true)
})

test('同一分钟发两条相同指令：两条都转发（指纹不同）', async () => {
  const env = setup()
  await enableAt(env, T0)
  const a = dm({ text: '600519', timestamp: T0 + 1000 })
  const b = dm({ text: '600519', timestamp: T0 + 1000 })
  env.fake.addMessages(a, b)
  env.time.now = T0 + 5000
  await env.relay.noteMessage(eventOf(b))
  await env.relay.runOnce()
  assert.equal(env.server.rows.size, 2)
})

test('手工名称映射优先于微信库里的名字', async () => {
  const env = setup({ config: { nameOverrides: { [FRIEND]: '张三(备注)' } } })
  await enableAt(env, T0)
  const m = dm({ timestamp: T0 + 1000 })
  env.fake.addMessages(m)
  env.time.now = T0 + 5000
  await env.relay.noteMessage(eventOf(m))
  await env.relay.runOnce()
  assert.equal([...env.server.rows.values()][0].wx_friend, '张三(备注)')
})

test('语音：转写成功用转写文本，失败或关闭转写时用占位', async () => {
  const env = setup()
  await enableAt(env, T0)
  const v1 = dm({ type: 'voice', text: undefined, timestamp: T0 + 1000 })
  env.fake.addMessages(v1)
  env.time.now = T0 + 5000
  await env.relay.noteMessage(eventOf(v1))
  await env.relay.runOnce()
  let row = env.server.rows.get(fingerprintOf(v1))
  assert.equal(row.content, '明天看 600519')
  assert.equal(row.content_type, 'voice')

  env.fake.tm.media.transcribeVoice = async () => ({ state: 'pending' })
  const v2 = dm({ type: 'voice', text: undefined, timestamp: T0 + 6000 })
  env.fake.addMessages(v2)
  env.time.now = T0 + 9000
  await env.relay.noteMessage(eventOf(v2))
  await env.relay.runOnce()
  assert.equal(env.server.rows.get(fingerprintOf(v2)).content, VOICE_PLACEHOLDER)

  env.setConfig({ transcribeVoice: false })
  let called = false
  env.fake.tm.media.transcribeVoice = async () => {
    called = true
    return { state: 'transcribed', transcript: 'x' }
  }
  const v3 = dm({ type: 'voice', text: undefined, timestamp: T0 + 10_000 })
  env.fake.addMessages(v3)
  env.time.now = T0 + 12_000
  await env.relay.noteMessage(eventOf(v3))
  await env.relay.runOnce()
  assert.equal(called, false)
  assert.equal(env.server.rows.get(fingerprintOf(v3)).content, VOICE_PLACEHOLDER)
  row = null
})

test('trade-visual 故障期间的指令，恢复后补推且不丢', async () => {
  let down = true
  const rows = new Map()
  const fetch = createFakeFetch((payload) => {
    if (down) return { status: 502, body: 'bad gateway' }
    let inserted = 0
    for (const m of payload.messages)
      if (!rows.has(m.fingerprint) && rows.set(m.fingerprint, m)) inserted += 1
    return { body: { received: payload.count, inserted, skipped: payload.count - inserted } }
  })
  const env = setup({ fetch })
  await enableAt(env, T0)
  const m = dm({ timestamp: T0 + 1000 })
  env.fake.addMessages(m)
  env.time.now = T0 + 5000
  await env.relay.noteMessage(eventOf(m))
  const failed = await env.relay.runOnce()
  assert.equal(failed.ok, false)
  assert.equal(failed.retryable, true)
  assert.equal(env.relay.hasPending(), true)
  const state = await env.relay.getState()
  assert.equal(state.failures, 1)
  assert.match(state.contacts[FRIEND].lastError, /502/)

  down = false
  env.time.now = T0 + 60_000
  assert.equal((await env.relay.runOnce()).ok, true)
  assert.equal(rows.size, 1)
  assert.equal(env.relay.hasPending(), false)
  assert.equal((await env.relay.getState()).failures, 0)
})

test('Token 错误不可重试', async () => {
  const fetch = createFakeFetch(() => ({ status: 401, body: { detail: 'Invalid Bearer token' } }))
  const env = setup({ fetch })
  await enableAt(env, T0)
  const m = dm({ timestamp: T0 + 1000 })
  env.fake.addMessages(m)
  env.time.now = T0 + 5000
  await env.relay.noteMessage(eventOf(m))
  const result = await env.relay.runOnce()
  assert.equal(result.ok, false)
  assert.equal(result.retryable, false)
})

test('重启后对活跃联系人兜底补扫：离线期间的指令没有事件也能补推', async () => {
  const env = setup()
  await enableAt(env, T0)
  const first = dm({ timestamp: T0 + 1000 })
  env.fake.addMessages(first)
  env.time.now = T0 + 5000
  await env.relay.noteMessage(eventOf(first))
  await env.relay.runOnce()

  // 「重启」：新的 relay 实例，共用同一份 storage，内存里的待同步标记和已发送缓存都没了。
  const offline = dm({ text: '离线期间发的', timestamp: T0 + 3_600_000 })
  env.fake.addMessages(offline)
  const restarted = createWatchRelay({
    tm: env.fake.tm,
    loadConfig: async () =>
      normalizeWatchConfig({ enabled: true, endpoint: 'http://tv.local:8000' }),
    fetchImpl: env.server.fetchImpl,
    now: () => T0 + 3_700_000
  })
  assert.equal((await restarted.runOnce()).ok, true)
  assert.ok(env.server.rows.has(fingerprintOf(offline)))
  assert.equal(env.server.rows.size, 2)
})

test('超过 activeDays 没说话的联系人不在兜底补扫范围', async () => {
  const env = setup({ config: { activeDays: 1 } })
  await enableAt(env, T0)
  const m = dm({ timestamp: T0 + 1000 })
  env.fake.addMessages(m)
  env.time.now = T0 + 5000
  await env.relay.noteMessage(eventOf(m))
  await env.relay.runOnce()
  const queriesBefore = env.fake.queries.length

  env.time.now = T0 + 3 * 86_400_000
  await env.relay.runOnce()
  assert.equal(env.fake.queries.length, queriesBefore)
})

test('已推送的消息不会在重叠窗口里重复推送', async () => {
  const env = setup()
  await enableAt(env, T0)
  const m = dm({ timestamp: T0 + 1000 })
  env.fake.addMessages(m)
  env.time.now = T0 + 5000
  await env.relay.noteMessage(eventOf(m))
  await env.relay.runOnce()
  env.time.now = T0 + 30_000
  await env.relay.runOnce()
  assert.equal(env.server.calls.length, 1)
})

test('多个好友分别转发，名字各自正确', async () => {
  const env = setup()
  await enableAt(env, T0)
  const a = dm({ timestamp: T0 + 1000 })
  const b = msg({
    conversationId: FRIEND2,
    senderId: FRIEND2,
    senderName: '李四',
    timestamp: T0 + 2000
  })
  env.fake.addMessages(a, b)
  env.time.now = T0 + 5000
  await env.relay.noteMessage(eventOf(a))
  await env.relay.noteMessage(eventOf(b))
  await env.relay.runOnce()
  const names = [...env.server.rows.values()].map((r) => `${r.wx_id}:${r.wx_friend}`).sort()
  assert.deepEqual(names, [`${FRIEND2}:李四`, `${FRIEND}:张三`])
})

test('重新启用：停用期间收到的消息不补推', async () => {
  const env = setup()
  await enableAt(env, T0)
  const during = dm({ text: '停用期间', timestamp: T0 + 100_000 })
  env.fake.addMessages(during)
  await enableAt(env, T0 + 200_000)
  const after = dm({ text: '重新启用后', timestamp: T0 + 201_000 })
  env.fake.addMessages(after)
  env.time.now = T0 + 205_000
  await env.relay.noteMessage(eventOf(after))
  await env.relay.runOnce()
  assert.deepEqual(
    [...env.server.rows.values()].map((r) => r.content),
    ['重新启用后']
  )
})

test('配置规范化：非法值回落到安全默认', () => {
  const c = normalizeWatchConfig({
    enabled: 'yes',
    endpoint: 'ftp://x',
    intervalSeconds: 1,
    activeDays: 999,
    transcribeVoice: 'no',
    nameOverrides: { [FRIEND]: '  张三  ', '': 'x', bad: '' }
  })
  assert.equal(c.enabled, false)
  assert.equal(c.endpoint, '')
  assert.equal(c.intervalSeconds, 15)
  assert.equal(c.activeDays, 30)
  assert.equal(c.transcribeVoice, true)
  assert.deepEqual(c.nameOverrides, { [FRIEND]: '张三' })
})

test('事件先到、库里还查不到：保留待同步，写库后下一轮推送', async () => {
  const env = setup()
  await enableAt(env, T0)
  const m = dm({ timestamp: T0 + 1000 })
  env.time.now = T0 + 2000
  await env.relay.noteMessage(eventOf(m))
  await env.relay.runOnce()
  assert.equal(env.server.rows.size, 0)
  assert.equal(env.relay.hasPending(), true, '还没查到事件里的消息，继续等')

  env.fake.addMessages(m)
  env.time.now = T0 + 5000
  await env.relay.runOnce()
  assert.equal(env.server.rows.size, 1)
  assert.equal(env.relay.hasPending(), false)
})

test('事件对应的消息一直查不到：超过 60 秒放弃等待，交给兜底轮询', async () => {
  const env = setup()
  await enableAt(env, T0)
  const m = dm({ timestamp: T0 + 1000 })
  env.time.now = T0 + 2000
  await env.relay.noteMessage(eventOf(m))
  await env.relay.runOnce()
  assert.equal(env.relay.hasPending(), true)
  env.time.now = T0 + 70_000
  await env.relay.runOnce()
  assert.equal(env.relay.hasPending(), false)
})
