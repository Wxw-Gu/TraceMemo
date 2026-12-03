import test from 'node:test'
import assert from 'node:assert/strict'

import { runDryRun } from '../lib/dry-run.js'
import { createEngine } from '../lib/engine.js'
import rules from '../lib/rules.js'
import { buildEvent, createFakeTm } from './helpers/fake-tm.mjs'

const { normalizeConfig, normalizeRule } = rules

const GROUP = 'fixture-room@chatroom'
const KEYWORDS = ['紧急', '故障']

function buildMessages() {
  const base = 1_700_000_000_000
  return [
    { messageId: 'm1', messageRef: 'tmref1_m1', conversationId: GROUP, senderId: 'wxid_member', senderName: '张三', isSelf: false, type: 'text', text: '紧急：数据库宕机', timestamp: base + 1000 },
    { messageId: 'm2', messageRef: 'tmref1_m2', conversationId: GROUP, senderId: 'wxid_other', senderName: '李四', isSelf: false, type: 'text', text: '今天天气不错', timestamp: base + 2000 },
    { messageId: 'm3', messageRef: 'tmref1_m3', conversationId: GROUP, senderId: 'wxid_member', senderName: '张三', isSelf: false, type: 'image', text: undefined, timestamp: base + 3000 },
    { messageId: 'm4', messageRef: 'tmref1_m4', conversationId: GROUP, senderId: 'wxid_third', senderName: '王五', isSelf: false, type: 'voice', text: undefined, timestamp: base + 4000 }
  ]
}

async function startEngine(fake) {
  const engine = createEngine({ tm: fake.tm, dataDir: fake.dataDir })
  await engine.refreshConfig(true)
  await engine.refreshCapabilities(true)
  return engine
}

test('试运行分页读取历史消息并解析媒体，不写收件箱不发通知', async () => {
  const fake = createFakeTm({
    config: { rules: [normalizeRule({ id: 'r', mode: 'keyword', conversationIds: [GROUP], keywords: KEYWORDS }, 0)] },
    state: {
      ocrText: '故障截图',
      transcribe: { state: 'transcribed', transcript: '请尽快回复' },
      queryResults: [
        () => ({ messages: buildMessages().slice(0, 2), hasMore: true, nextCursor: 'c1' }),
        (request) => {
          assert.equal(request.cursor, 'c1')
          return { messages: buildMessages().slice(2), hasMore: false }
        }
      ]
    }
  })
  const engine = await startEngine(fake)
  const progress = []
  const result = await runDryRun({
    tm: fake.tm,
    config: engine.getConfig(),
    inbox: engine.inbox,
    judge: engine.judge,
    now: () => 1_700_000_010_000,
    onProgress: (value) => progress.push(value),
    params: { conversationId: GROUP, hours: 1 }
  })
  assert.equal(fake.calls.query, 2)
  assert.equal(fake.calls.batch, 1)
  assert.equal(result.totalMessages, 4)
  assert.equal(result.hitCount, 2)
  assert.deepEqual(result.hits.map((hit) => hit.messageId), ['m1', 'm3'])
  assert.equal(result.mediaResolved.ocrOk, 1)
  assert.equal(result.mediaResolved.transcribeOk, 1)
  assert.equal(result.alreadyInInbox, 0)
  assert.equal(result.aiCalls, 0)
  assert.equal(result.useAi, false)
  assert.ok(progress.at(-1) === 100)
  assert.match(result.coverageNote, /不承诺|不会自动回补/)
  assert.equal(engine.inbox.size(), 0)
  assert.equal(fake.calls.created.length, 0)
  assert.equal(engine.seen.size, 0)
})

test('试运行默认不调用 AI，开启后受限并统计调用次数', async () => {
  const page = () => ({ messages: buildMessages().slice(0, 2), hasMore: false })
  const fake = createFakeTm({
    config: { rules: [normalizeRule({ id: 'ai', mode: 'ai', conversationIds: [GROUP], keywords: [] }, 0)] },
    state: { queryResults: [page, page] }
  })
  const engine = await startEngine(fake)
  const base = { tm: fake.tm, config: engine.getConfig(), inbox: engine.inbox, judge: engine.judge, now: () => Date.now() }
  const withoutAi = await runDryRun({ ...base, params: { conversationId: GROUP, hours: 6 } })
  assert.equal(fake.calls.ai, 0)
  assert.equal(withoutAi.hitCount, 0)
  const withAi = await runDryRun({ ...base, params: { conversationId: GROUP, hours: 1, useAi: true } })
  assert.equal(fake.calls.ai, 2)
  assert.equal(withAi.hitCount, 2)
  assert.equal(withAi.aiCalls, 2)
  assert.equal(engine.inbox.size(), 0)
})

test('试运行与实时收件箱去重：已在收件箱的消息计入 alreadyInInbox', async () => {
  const fake = createFakeTm({
    config: { rules: [normalizeRule({ id: 'r', mode: 'keyword', conversationIds: [GROUP], keywords: KEYWORDS }, 0)] },
    state: { ocrText: '故障截图', queryResults: [() => ({ messages: buildMessages(), hasMore: false })] }
  })
  const engine = await startEngine(fake)
  engine.inbox.add({
    id: 'fixture-event-live',
    eventId: 'fixture-event-live',
    messageId: 'm1',
    conversationId: GROUP,
    type: 'text',
    timestamp: 1_700_000_001_000,
    text: '紧急：数据库宕机',
    hits: [],
    read: false
  })
  const result = await runDryRun({
    tm: fake.tm,
    config: engine.getConfig(),
    inbox: engine.inbox,
    judge: engine.judge,
    now: () => 1_700_000_010_000,
    params: { conversationId: GROUP, hours: 1 }
  })
  assert.equal(result.hitCount, 1)
  assert.equal(result.alreadyInInbox, 1)
  assert.equal(engine.inbox.size(), 1)
})

test('试运行支持未保存的草稿规则', async () => {
  const fake = createFakeTm({
    config: { rules: [normalizeRule({ id: 'r', mode: 'keyword', conversationIds: [GROUP], keywords: ['不会命中'] }, 0)] },
    state: { queryResults: [() => ({ messages: buildMessages().slice(0, 1), hasMore: false })] }
  })
  const engine = await startEngine(fake)
  const result = await runDryRun({
    tm: fake.tm,
    config: engine.getConfig(),
    inbox: engine.inbox,
    judge: engine.judge,
    now: () => 1_700_000_010_000,
    params: { conversationId: GROUP, hours: 1, rule: { id: 'draft', mode: 'keyword', keywords: ['宕机'] } }
  })
  assert.equal(result.hitCount, 1)
  assert.deepEqual(result.rules.map((rule) => rule.id), ['draft'])
})

test('未选择群聊或没有规则时给出可读错误', async () => {
  const fake = createFakeTm({ config: normalizeConfig({ rules: [] }) })
  const engine = await startEngine(fake)
  await assert.rejects(
    () => runDryRun({ tm: fake.tm, config: engine.getConfig(), inbox: engine.inbox, judge: engine.judge, params: { hours: 1 } }),
    /请选择要试运行的群聊/
  )
  await assert.rejects(
    () => runDryRun({ tm: fake.tm, config: engine.getConfig(), inbox: engine.inbox, judge: engine.judge, params: { conversationId: GROUP, hours: 1 } }),
    /没有可试运行的规则/
  )
})

test('试运行不会影响实时处理与已处理集合', async () => {
  const fake = createFakeTm({
    config: { rules: [normalizeRule({ id: 'r', mode: 'keyword', conversationIds: [GROUP], keywords: KEYWORDS }, 0)] },
    state: { queryResults: [() => ({ messages: buildMessages().slice(0, 1), hasMore: false })] }
  })
  const engine = await startEngine(fake)
  const before = engine.stats.snapshot()
  await runDryRun({ tm: fake.tm, config: engine.getConfig(), inbox: engine.inbox, judge: engine.judge, now: () => 1_700_000_010_000, params: { conversationId: GROUP, hours: 1 } })
  const after = engine.stats.snapshot()
  assert.equal(after.today.received, before.today.received)
  assert.equal(after.today.processed, before.today.processed)
  engine.onEvent(buildEvent())
  await engine.queue.idle()
  assert.equal(engine.inbox.size(), 1)
  assert.equal(fake.calls.created.length, 1)
})
