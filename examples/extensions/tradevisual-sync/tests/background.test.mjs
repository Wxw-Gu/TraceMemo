import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

import { createFakeTm, createFakeServer, msg, GROUP_A, GROUP_B } from './helpers/fake-tm.mjs'

const require = createRequire(import.meta.url)

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('waitFor 超时')
}

/** 每个用例重新加载后台模块：它有模块级状态（定时器、配置缓存）。 */
function loadBackground() {
  const path = require.resolve('../background/index.js')
  delete require.cache[path]
  return require(path)
}

test('配置页流程：保存配置与 Token → 立即同步 → 状态可见；Token 不回显', async (t) => {
  const server = createFakeServer()
  const originalFetch = globalThis.fetch
  globalThis.fetch = server.fetchImpl
  t.after(() => (globalThis.fetch = originalFetch))

  const now = Date.now()
  const fake = createFakeTm({
    messages: [
      msg({ timestamp: now - 1000 }),
      msg({ conversationId: GROUP_B, timestamp: now - 500 })
    ]
  })
  loadBackground()(fake.tm)

  const initial = await fake.request('config.get')
  assert.equal(initial.config.enabled, false)
  assert.equal(initial.hasToken, false)

  const saved = await fake.request('config.save', {
    config: {
      enabled: true,
      endpoint: 'http://tv.local/',
      groups: [{ id: GROUP_A, name: '群 A' }]
    },
    token: 'secret'
  })
  assert.equal(saved.config.endpoint, 'http://tv.local')
  assert.equal(fake.secrets.get('ingestToken'), 'secret')
  const reread = await fake.request('config.get')
  assert.equal(reread.hasToken, true)
  assert.equal(JSON.stringify(reread).includes('secret'), false)

  assert.deepEqual(await fake.request('sync.now'), { started: true })
  await waitFor(() => server.rows.size === 1)
  assert.equal([...server.rows.values()][0].group, '群 A', '只同步选中的群')
  assert.equal(server.calls[0].headers.Authorization, 'Bearer secret')

  await waitFor(async () => (await fake.request('status.get')).state.lastSuccessAt > 0)
  const status = await fake.request('status.get')
  assert.equal(status.runnable, true)
  assert.equal(status.state.groups[GROUP_A].inserted, 1)

  const conn = await fake.request('connection.test', {})
  assert.deepEqual(conn, { ok: true, endpoint: 'http://tv.local', totalMessages: 1 })

  // 空字符串清除 Token；不传 token 字段则保留。
  await fake.request('config.save', { config: saved.config })
  assert.equal(fake.secrets.get('ingestToken'), 'secret')
  await fake.request('config.save', { config: { ...saved.config, enabled: false }, token: '' })
  assert.equal(fake.secrets.has('ingestToken'), false)
})

test('新消息事件只对已选群提前触发同步，模拟事件忽略', async (t) => {
  const server = createFakeServer()
  const originalFetch = globalThis.fetch
  globalThis.fetch = server.fetchImpl
  t.after(() => (globalThis.fetch = originalFetch))

  const fake = createFakeTm()
  loadBackground()(fake.tm)
  await fake.request('config.save', {
    config: {
      enabled: true,
      endpoint: 'http://tv.local',
      groups: [{ id: GROUP_A, name: 'A' }],
      backfillDays: 0
    }
  })
  await waitFor(async () => (await fake.request('status.get')).state.lastSuccessAt > 0)
  const queriesBefore = fake.queries.length

  const incoming = msg({ timestamp: Date.now() })
  fake.addMessages(incoming)
  await fake.emit({ ...incoming, conversationId: GROUP_B })
  await fake.emit({ ...incoming, simulated: true })
  let status = await fake.request('status.get')
  assert.ok(status.nextRunAt - Date.now() > 10_000, '非选中群 / 模拟事件不应提前触发')

  await fake.emit(incoming)
  status = await fake.request('status.get')
  assert.ok(status.nextRunAt - Date.now() <= 3000)
  await waitFor(() => server.rows.size === 1, 5000)
  assert.ok(fake.queries.length > queriesBefore)
})

test('连接测试：地址无效时给出提示，不发请求', async () => {
  const fake = createFakeTm()
  loadBackground()(fake.tm)
  const result = await fake.request('connection.test', { endpoint: 'ftp://nope' })
  assert.equal(result.ok, false)
  assert.match(result.error, /http/)
})

test('盯盘转发：独立配置与 Token，私聊事件约 3 秒内推送到收件接口', async (t) => {
  const server = createFakeServer()
  const originalFetch = globalThis.fetch
  globalThis.fetch = server.fetchImpl
  t.after(() => (globalThis.fetch = originalFetch))

  const fake = createFakeTm()
  loadBackground()(fake.tm)

  const old = msg({ conversationId: 'wxid_zs', senderName: '张三', timestamp: Date.now() - 60_000 })
  fake.addMessages(old)

  const saved = await fake.request('watch.config.save', {
    config: { enabled: true, endpoint: 'http://tv.local/' },
    token: 'watch-secret'
  })
  assert.equal(saved.config.endpoint, 'http://tv.local')
  assert.equal(fake.secrets.get('watchToken'), 'watch-secret')
  assert.equal(fake.secrets.has('ingestToken'), false, '与群同步的 Token 互不影响')
  const got = await fake.request('watch.config.get')
  assert.equal(got.hasToken, true)
  assert.equal(JSON.stringify(got).includes('watch-secret'), false)
  // 群同步保持未启用：私聊事件不会触发群同步。
  assert.equal((await fake.request('config.get')).config.enabled, false)

  const incoming = msg({
    conversationId: 'wxid_zs',
    senderId: 'wxid_zs',
    senderName: '张三',
    text: '帮我盯盘 600519',
    timestamp: Date.now() + 1000
  })
  fake.addMessages(incoming)
  await fake.emit({ ...incoming, isGroup: false })
  const status = await fake.request('watch.status.get')
  assert.ok(status.nextRunAt - Date.now() <= 3000)
  await waitFor(() => server.rows.size === 1, 6000)

  const call = server.calls.find((c) => c.method === 'POST')
  assert.equal(call.url, 'http://tv.local/api/wechat-watch/inbound')
  assert.equal(call.headers.Authorization, 'Bearer watch-secret')
  const row = [...server.rows.values()][0]
  assert.equal(row.content, '帮我盯盘 600519', '启用前的旧消息不转发')
  assert.equal(row.wx_friend, '张三')

  await waitFor(async () => (await fake.request('watch.status.get')).lastSuccessAt > 0)
  const after = await fake.request('watch.status.get')
  assert.equal(after.contacts.length, 1)
  assert.equal(after.contacts[0].id, 'wxid_zs')
  assert.equal(after.contacts[0].friendName, '张三')
  assert.equal(after.contacts[0].inserted, 1)

  // 手工改发送名后，状态里体现出来。
  await fake.request('watch.config.save', {
    config: { ...saved.config, nameOverrides: { wxid_zs: '张三-备注' } }
  })
  const renamed = await fake.request('watch.status.get')
  assert.equal(renamed.contacts[0].friendName, '张三-备注')
  assert.equal(renamed.contacts[0].overridden, true)
  assert.equal(fake.secrets.get('watchToken'), 'watch-secret', '不传 token 保留原值')
})

test('盯盘转发：连接测试走收件状态接口', async (t) => {
  const server = createFakeServer()
  const originalFetch = globalThis.fetch
  globalThis.fetch = server.fetchImpl
  t.after(() => (globalThis.fetch = originalFetch))
  const fake = createFakeTm()
  loadBackground()(fake.tm)
  const bad = await fake.request('watch.connection.test', { endpoint: 'nope' })
  assert.equal(bad.ok, false)
  const ok = await fake.request('watch.connection.test', {
    endpoint: 'http://tv.local',
    token: 't'
  })
  assert.equal(ok.ok, true)
  assert.equal(server.calls[0].url, 'http://tv.local/api/wechat-watch/inbound/status')
  assert.equal(server.calls[0].headers.Authorization, 'Bearer t')
})
