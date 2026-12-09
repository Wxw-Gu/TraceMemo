import test from 'node:test'
import assert from 'node:assert/strict'

import configModule from '../lib/config.js'
import clientModule from '../lib/client.js'
import { createFakeFetch } from './helpers/fake-tm.mjs'

const { normalizeConfig, normalizeEndpoint, isRunnable, DEFAULT_TYPES } = configModule
const { createIngestClient, IngestError } = clientModule

test('坏配置回落到安全默认值，不会放大同步范围', () => {
  const config = normalizeConfig({
    enabled: 'yes',
    groups: 'all',
    types: [],
    backfillDays: -3,
    intervalSeconds: 1
  })
  assert.equal(config.enabled, false)
  assert.deepEqual(config.groups, [])
  assert.deepEqual(config.types, DEFAULT_TYPES)
  assert.equal(config.backfillDays, 0)
  assert.equal(config.intervalSeconds, 15)
  assert.equal(isRunnable(config), false)
  assert.deepEqual(normalizeConfig(null), normalizeConfig({}))
})

test('群列表去重、去空并保留顺序', () => {
  const config = normalizeConfig({
    groups: [
      { id: 'a@chatroom', name: ' A ' },
      { id: 'a@chatroom', name: 'dup' },
      { id: '' },
      { id: 'b@chatroom' }
    ]
  })
  assert.deepEqual(config.groups, [
    { id: 'a@chatroom', name: 'A' },
    { id: 'b@chatroom', name: 'b@chatroom' }
  ])
})

test('地址只接受 http(s)，去掉尾斜杠、查询串与内嵌凭据', () => {
  assert.equal(normalizeEndpoint('http://10.0.0.2:8000/'), 'http://10.0.0.2:8000')
  assert.equal(
    normalizeEndpoint('https://tv.example.com/proxy/?x=1#h'),
    'https://tv.example.com/proxy'
  )
  assert.equal(normalizeEndpoint('ftp://x'), '')
  assert.equal(normalizeEndpoint('http://u:p@x'), '')
  assert.equal(normalizeEndpoint('not a url'), '')
})

test('ingest 带 Bearer 与 JSON 体，并校验回执条数', async () => {
  const fake = createFakeFetch((payload) => ({
    body: { received: payload.count, inserted: 1, skipped: 0 }
  }))
  const client = createIngestClient({
    endpoint: 'http://tv',
    token: 't0k',
    fetchImpl: fake.fetchImpl
  })
  const result = await client.ingest({ source: 'tracememo', count: 1, messages: [{}] })
  assert.deepEqual(result, { received: 1, inserted: 1, skipped: 0 })
  assert.equal(fake.calls[0].url, 'http://tv/api/wechat/messages')
  assert.equal(fake.calls[0].headers.Authorization, 'Bearer t0k')
  assert.equal(fake.calls[0].headers['Content-Type'], 'application/json')
})

test('回执条数不符视为失败（可重试）', async () => {
  const fake = createFakeFetch(() => ({ body: { received: 0, inserted: 0, skipped: 0 } }))
  const client = createIngestClient({ endpoint: 'http://tv', fetchImpl: fake.fetchImpl })
  await assert.rejects(
    client.ingest({ count: 2, messages: [{}, {}] }),
    (e) => e.retryable && e.code === 'BAD_RESPONSE'
  )
})

test('错误分类：401 / 400 不重试，5xx / 429 / 网络错误重试', async () => {
  const cases = [
    [401, 'UNAUTHORIZED', false],
    [400, 'BAD_REQUEST', false],
    [500, 'SERVER_ERROR', true],
    [429, 'BAD_REQUEST', true]
  ]
  for (const [status, code, retryable] of cases) {
    const fake = createFakeFetch(() => ({ status, body: { detail: 'x' } }))
    const client = createIngestClient({ endpoint: 'http://tv', fetchImpl: fake.fetchImpl })
    await assert.rejects(client.ingest({ count: 0, messages: [] }), (e) => {
      assert.ok(e instanceof IngestError)
      assert.equal(e.code, code)
      assert.equal(e.retryable, retryable)
      return true
    })
  }
  const offline = createIngestClient({
    endpoint: 'http://tv',
    fetchImpl: async () => {
      throw new TypeError('fetch failed')
    }
  })
  await assert.rejects(offline.status(), (e) => e.code === 'NETWORK' && e.retryable)
})

test('超时会中止请求', async () => {
  const client = createIngestClient({
    endpoint: 'http://tv',
    timeoutMs: 20,
    fetchImpl: (url, init) =>
      new Promise((_, reject) =>
        init.signal.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        )
      )
  })
  await assert.rejects(client.status(), (e) => e.code === 'TIMEOUT')
})

test('未配置地址直接拒绝', () => {
  assert.throws(
    () => createIngestClient({ endpoint: '' }),
    (e) => e.code === 'NOT_CONFIGURED' && !e.retryable
  )
})
