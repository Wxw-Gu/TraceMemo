import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import activate from '../background/index.js'
import { buildConfig, buildEvent, createFakeTm, quietWindowAroundNow } from './helpers/fake-tm.mjs'

const GROUP = 'fixture-room@chatroom'
const NOT_IMPORTANT = JSON.stringify({ important: false, priority: 'normal', category: 'other', title: '', summary: '', reason: '' })
const IMPORTANT = JSON.stringify({
  important: true,
  priority: 'urgent',
  category: 'incident',
  title: '线上故障需要处理',
  summary: '张三报告数据库宕机',
  reason: '提到故障并要求尽快处理',
  announcement: 'none'
})

async function startHarness(options = {}) {
  const fake = createFakeTm({ config: buildConfig(options.config), ...options.fake })
  const handles = await activate(fake.tm)
  await handles.engine.queue.idle()
  return { ...fake, ...handles }
}

async function settle(engine) {
  await engine.queue.idle()
  await new Promise((resolve) => setImmediate(resolve))
}

function rule(overrides = {}) {
  return {
    id: 'rule-x',
    name: '测试规则',
    mode: 'keyword',
    conversationIds: [GROUP],
    keywords: ['紧急', '故障'],
    level: 'urgent',
    ...overrides
  }
}

test('未选中的群不处理、不落盘、不计入接收数', async () => {
  const { emit, engine, calls } = await startHarness()
  emit(buildEvent({ conversationId: 'fixture-other@chatroom' }))
  emit(buildEvent({ conversationId: GROUP, isGroup: false }))
  await settle(engine)
  assert.equal(engine.inbox.size(), 0)
  assert.equal(engine.stats.snapshot().today.received, 0)
  assert.equal(engine.stats.snapshot().today.ignoredScope, 2)
  assert.equal(calls.created.length, 0)
})

test('停用总开关后不再处理消息', async () => {
  const { emit, engine } = await startHarness({ config: { enabled: false } })
  emit(buildEvent())
  await settle(engine)
  assert.equal(engine.inbox.size(), 0)
  assert.equal(engine.stats.snapshot().today.received, 0)
})

test('关键词命中写入收件箱并发送一条通知', async () => {
  const { emit, engine, calls, notifications } = await startHarness()
  emit(buildEvent())
  await settle(engine)
  const records = engine.inbox.all()
  assert.equal(records.length, 1)
  assert.equal(records[0].level, 'urgent')
  assert.equal(records[0].groupName, '产品测试群')
  assert.equal(records[0].hits[0].ruleId, 'rule-urgent')
  assert.deepEqual(records[0].hits[0].matchedKeywords, ['紧急', '故障'])
  assert.equal(calls.created.length, 1)
  assert.equal(calls.created[0].dedupeKey, `smart-monitor:fixture-event-1`)
  assert.equal(calls.created[0].pageId, 'inbox')
  assert.equal(notifications.get(records[0].notificationId).read, false)
  const today = engine.stats.snapshot().today
  assert.equal(today.received, 1)
  assert.equal(today.processed, 1)
  assert.equal(today.important, 1)
  assert.equal(today.aiCalls, 0)
  assert.equal(calls.send, 0)
})

test('排除关键词命中时不进收件箱', async () => {
  const { emit, engine, calls } = await startHarness({
    config: buildConfig({ rules: [rule({ excludeKeywords: ['演习'] })] })
  })
  emit(buildEvent({ text: '紧急故障演习通知' }))
  await settle(engine)
  assert.equal(engine.inbox.size(), 0)
  assert.equal(calls.created.length, 0)
  assert.equal(engine.stats.snapshot().today.processed, 1)
})

test('多规则同时命中只产生一条通知并列出全部规则', async () => {
  const { emit, engine, calls } = await startHarness({
    config: buildConfig({
      rules: [
        rule({ id: 'rule-a', name: '规则甲', keywords: ['紧急'] }),
        rule({ id: 'rule-b', name: '规则乙', keywords: ['故障'], level: 'important' }),
        rule({ id: 'rule-c', name: '规则丙', keywords: ['会议'] })
      ]
    })
  })
  emit(buildEvent())
  await settle(engine)
  const records = engine.inbox.all()
  assert.equal(records.length, 1)
  assert.equal(records[0].level, 'urgent')
  assert.deepEqual(records[0].hits.map((hit) => hit.ruleName), ['规则甲', '规则乙'])
  assert.equal(calls.created.length, 1)
  assert.match(calls.created[0].body, /规则甲、规则乙/)
})

test('重复事件与重启后重投都幂等', async () => {
  const { emit, engine, calls, tm, dataDir, storage } = await startHarness()
  emit(buildEvent())
  emit(buildEvent())
  await settle(engine)
  assert.equal(engine.inbox.size(), 1)
  assert.equal(calls.created.length, 1)
  assert.equal(engine.stats.snapshot().today.duplicates, 1)
  const restarted = await activate(tm)
  await restarted.engine.queue.idle()
  restarted.engine.onEvent(buildEvent())
  await settle(restarted.engine)
  assert.equal(restarted.engine.inbox.size(), 1)
  assert.ok(fs.existsSync(path.join(dataDir, 'smart-monitor', 'inbox.json')))
  assert.ok(storage.has('config'))
})

test('规则不包含该群时即使事件到达也不处理', async () => {
  const { emit, engine } = await startHarness({ config: buildConfig({ rules: [rule({ conversationIds: ['fixture-other@chatroom'] })] }) })
  emit(buildEvent())
  await settle(engine)
  assert.equal(engine.inbox.size(), 0)
})

test('图片消息经 OCR 命中关键词', async () => {
  const { emit, engine, calls, state } = await startHarness({
    config: buildConfig({ rules: [rule({ keywords: ['截止'] })] })
  })
  state.ocrCached = true
  emit(buildEvent({ type: 'image', text: undefined }))
  await settle(engine)
  assert.equal(calls.ocr, 1)
  const records = engine.inbox.all()
  assert.equal(records.length, 1)
  assert.equal(records[0].ocrText, '提交截止时间')
  assert.equal(records[0].hits[0].source, 'ocr')
  assert.deepEqual(records[0].hits[0].matchedKeywords, ['截止'])
  const today = engine.stats.snapshot().today
  assert.equal(today.ocrOk, 1)
  assert.equal(today.ocrCached, 1)
})

test('OCR 失败计入统计且不产生命中', async () => {
  const { emit, engine, state } = await startHarness({
    config: buildConfig({ rules: [rule({ keywords: ['截止'] })] })
  })
  state.ocrError = 'MEDIA_NOT_FOUND'
  emit(buildEvent({ type: 'image', text: undefined }))
  await settle(engine)
  assert.equal(engine.inbox.size(), 0)
  assert.equal(engine.stats.snapshot().today.ocrFailed, 1)
  assert.ok(engine.runLog.list({ level: 'warn' }).items.some((entry) => entry.event === 'ocr-failed'))
})

test('语音消息经转写命中关键词', async () => {
  const { emit, engine, calls, state } = await startHarness({
    config: buildConfig({ rules: [rule({ keywords: ['尽快回复'] })] })
  })
  state.transcribe = { state: 'transcribed', transcript: '今天截止，请尽快回复', cached: true }
  emit(buildEvent({ type: 'voice', text: undefined }))
  await settle(engine)
  assert.equal(calls.transcribe, 1)
  const records = engine.inbox.all()
  assert.equal(records.length, 1)
  assert.equal(records[0].transcript, '今天截止，请尽快回复')
  assert.equal(records[0].hits[0].source, 'transcript')
  const today = engine.stats.snapshot().today
  assert.equal(today.transcribeOk, 1)
  assert.equal(today.transcribeCached, 1)
})

test('语音转写失败计入统计且不产生命中', async () => {
  const { emit, engine, state } = await startHarness({
    config: buildConfig({ rules: [rule({ keywords: ['尽快回复'] })] })
  })
  state.transcribe = { state: 'failed', error: 'fixture-failed' }
  emit(buildEvent({ type: 'voice', text: undefined }))
  await settle(engine)
  assert.equal(engine.inbox.size(), 0)
  assert.equal(engine.stats.snapshot().today.transcribeFailed, 1)
})

test('语音转写 pending 超过重试次数后记为未就绪', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { emit, engine, calls, state } = await startHarness({
    config: buildConfig({ rules: [rule({ keywords: ['尽快回复'] })], settings: { voiceMaxRetries: 1, voiceRetrySeconds: 5 } })
  })
  state.transcribe = { state: 'pending' }
  emit(buildEvent({ type: 'voice', text: undefined }))
  await settle(engine)
  assert.equal(calls.transcribe, 1)
  t.mock.timers.tick(5000)
  await settle(engine)
  assert.equal(calls.transcribe, 2)
  assert.equal(engine.inbox.size(), 0)
  const today = engine.stats.snapshot().today
  assert.equal(today.transcribePending, 1)
  assert.equal(today.processed, 1)
  assert.ok(engine.runLog.list().items.some((entry) => entry.event === 'transcribe-pending-giveup'))
})

test('语音 pending 后转写成功则正常命中', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { emit, engine, calls, state } = await startHarness({
    config: buildConfig({ rules: [rule({ keywords: ['尽快回复'] })], settings: { voiceMaxRetries: 2, voiceRetrySeconds: 5 } })
  })
  state.transcribe = (count) => (count === 1 ? { state: 'pending' } : { state: 'transcribed', transcript: '请尽快回复我' })
  emit(buildEvent({ type: 'voice', text: undefined }))
  await settle(engine)
  t.mock.timers.tick(5000)
  await settle(engine)
  assert.equal(calls.transcribe, 2)
  assert.equal(engine.inbox.size(), 1)
})

test('AI 未配置时关键词模式正常，AI 规则不报错不命中', async () => {
  const { emit, engine, calls } = await startHarness({
    fake: { aiConfigured: false },
    config: buildConfig({ rules: [rule({ id: 'kw', keywords: ['故障'] }), rule({ id: 'ai', mode: 'ai', keywords: [] })] })
  })
  emit(buildEvent())
  await settle(engine)
  assert.equal(calls.ai, 0)
  const records = engine.inbox.all()
  assert.equal(records.length, 1)
  assert.deepEqual(records[0].hits.map((hit) => hit.ruleId), ['kw'])
  assert.ok(engine.runLog.list().items.some((entry) => entry.event === 'ai-unavailable'))
})

test('AI 规则在结构化输出合法时命中并记录原因', async () => {
  const { emit, engine, calls, state } = await startHarness({
    config: buildConfig({ rules: [rule({ id: 'ai', mode: 'ai', keywords: [], level: 'important' })] })
  })
  state.aiReply = IMPORTANT
  emit(buildEvent({ text: '数据库连不上了' }))
  await settle(engine)
  assert.equal(calls.ai, 1)
  const records = engine.inbox.all()
  assert.equal(records.length, 1)
  assert.equal(records[0].level, 'urgent')
  assert.equal(records[0].title, '线上故障需要处理')
  assert.equal(records[0].reason, '提到故障并要求尽快处理')
  assert.equal(records[0].hits[0].reasonCode, 'ai')
  assert.equal(records[0].announcement, 'none')
})

test('AI 输出不是合法 JSON 时不进收件箱并计入失败', async () => {
  const { emit, engine, calls, state } = await startHarness({
    config: buildConfig({ rules: [rule({ mode: 'ai', keywords: [] })] })
  })
  state.aiReply = '我觉得这条消息挺重要的'
  emit(buildEvent())
  await settle(engine)
  assert.equal(calls.ai, 1)
  assert.equal(engine.inbox.size(), 0)
  assert.equal(engine.stats.snapshot().today.aiFailed, 1)
})

test('AI 判为不重要时不进收件箱', async () => {
  const { emit, engine, state } = await startHarness({
    config: buildConfig({ rules: [rule({ mode: 'ai', keywords: [] })] })
  })
  state.aiReply = NOT_IMPORTANT
  emit(buildEvent())
  await settle(engine)
  assert.equal(engine.inbox.size(), 0)
})

test('AI 每日限额用尽后不再调用模型', async () => {
  const { emit, engine, calls } = await startHarness({
    config: buildConfig({ rules: [rule({ mode: 'ai', keywords: [] })], settings: { aiDailyLimit: 1 } })
  })
  emit(buildEvent())
  await settle(engine)
  emit(buildEvent({ eventId: 'fixture-event-2' }))
  await settle(engine)
  assert.equal(calls.ai, 1)
  assert.equal(engine.stats.snapshot().today.aiLimited, 1)
  assert.equal(engine.inbox.size(), 1)
})

test('混合模式：关键词命中直接通知，未命中不调用 AI', async () => {
  const { emit, engine, calls, state } = await startHarness({
    config: buildConfig({ rules: [rule({ mode: 'hybrid', keywords: ['紧急'] })] })
  })
  state.aiReply = IMPORTANT
  emit(buildEvent())
  emit(buildEvent({ eventId: 'fixture-event-2', text: '今天天气不错' }))
  await settle(engine)
  assert.equal(calls.ai, 0)
  assert.equal(engine.inbox.size(), 1)
})

test('混合模式：关键词命中后进入 AI 复核，AI 否决则不命中', async () => {
  const { emit, engine, calls, state } = await startHarness({
    config: buildConfig({ rules: [rule({ mode: 'hybrid', keywords: ['紧急'], hybridHitAction: 'aiReview' })] })
  })
  state.aiReply = NOT_IMPORTANT
  emit(buildEvent())
  await settle(engine)
  assert.equal(calls.ai, 1)
  assert.equal(engine.inbox.size(), 0)
})

test('免打扰时段仍写入收件箱但不发通知', async () => {
  const { emit, engine, calls } = await startHarness({
    config: buildConfig({ rules: [rule({ quietHours: quietWindowAroundNow() })] })
  })
  emit(buildEvent())
  await settle(engine)
  assert.equal(engine.inbox.size(), 1)
  assert.equal(calls.created.length, 0)
  assert.equal(engine.stats.snapshot().today.notificationsSuppressed, 1)
})

test('全局通知关闭时不发通知', async () => {
  const { emit, engine, calls } = await startHarness({ config: buildConfig({ settings: { notify: false } }) })
  emit(buildEvent())
  await settle(engine)
  assert.equal(engine.inbox.size(), 1)
  assert.equal(calls.created.length, 0)
})

test('队列满载时拒绝新任务并计数', async () => {
  const { emit, engine } = await startHarness({ config: buildConfig({ settings: { queueCapacity: 20 } }) })
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  for (let index = 0; index < 20; index += 1) engine.queue.push(() => gate)
  assert.equal(engine.queue.size + engine.queue.active, 20)
  emit(buildEvent())
  emit(buildEvent({ eventId: 'fixture-event-2' }))
  release()
  await settle(engine)
  assert.equal(engine.stats.snapshot().today.droppedQueueFull, 2)
  assert.equal(engine.seen.has('fixture-event-2'), false)
  assert.equal(engine.inbox.size(), 0)
})

test('收件箱标记已读同步到宿主通知', async () => {
  const { emit, engine, calls } = await startHarness()
  emit(buildEvent())
  await settle(engine)
  const record = engine.inbox.all()[0]
  assert.equal(engine.markInboxRead({ ids: [record.id] }), 1)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(calls.markRead[0].id, record.notificationId)
  assert.equal(engine.inbox.unreadCount(), 0)
})

test('宿主通知中心已读后，读取收件箱时同步已读状态', async () => {
  const { emit, engine, tm, notifications } = await startHarness()
  emit(buildEvent())
  await settle(engine)
  for (const item of notifications.values()) item.read = true
  const restarted = await activate(tm)
  const changed = await restarted.engine.syncNotificationReadState(true)
  assert.equal(changed, 1)
  assert.equal(restarted.engine.inbox.unreadCount(), 0)
})

test('全部已读与删除记录都会清掉宿主未读', async () => {
  const { emit, engine, calls } = await startHarness()
  emit(buildEvent())
  emit(buildEvent({ eventId: 'fixture-event-2', text: '第二个故障' }))
  await settle(engine)
  assert.equal(engine.markInboxRead({ all: true }), 2)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls.markRead.length, 2)
  assert.equal(calls.markRead.every((request) => typeof request.id === 'string'), true)
  assert.deepEqual(await engine.deleteRecord('fixture-event-1'), { removed: true })
  assert.equal(engine.inbox.size(), 1)
})

test('重复合并：同群同人同内容在窗口内只保留一条记录', async () => {
  const { emit, engine, calls } = await startHarness()
  emit(buildEvent())
  emit(buildEvent({ eventId: 'fixture-event-2' }))
  await settle(engine)
  const records = engine.inbox.all()
  assert.equal(records.length, 1)
  assert.equal(records[0].repeatCount, 2)
  assert.equal(calls.created.length, 2)
  assert.equal(calls.created[1].dedupeKey, calls.created[0].dedupeKey)
})

test('规则测试返回命中、关键词、等级与耗时', async () => {
  const { engine, state } = await startHarness({
    config: buildConfig({ rules: [rule({ mode: 'hybrid', keywords: ['紧急'], hybridHitAction: 'aiReview' })] })
  })
  state.aiReply = IMPORTANT
  const result = await engine.testRules({ rule: rule({ mode: 'hybrid', keywords: ['紧急'], hybridHitAction: 'aiReview' }), text: '紧急故障', useAi: true })
  assert.equal(result.hit, true)
  assert.equal(result.level, 'urgent')
  assert.deepEqual(result.matchedKeywords, ['紧急'])
  assert.equal(result.reason, '提到故障并要求尽快处理')
  assert.equal(result.reasonCode, 'ai')
  assert.ok(result.elapsedMs >= 0)
  const keywordOnly = await engine.testRules({ rule: rule(), text: '无关内容' })
  assert.equal(keywordOnly.hit, false)
  assert.equal(keywordOnly.reasonCode, 'no-match')
  const status = await engine.status()
  assert.equal(status.stats.total.aiCalls, 0)
  assert.equal(status.stats.total.important, 0)
})

test('规则测试在 AI 不可用或输出非法时不计入统计也不写运行记录', async () => {
  const off = await startHarness({
    fake: { aiConfigured: false },
    config: buildConfig({ rules: [rule({ mode: 'ai', keywords: [] })] })
  })
  const unavailable = await off.engine.testRules({ rule: rule({ mode: 'ai', keywords: [] }), text: '请大家尽快回复', useAi: true })
  assert.equal(unavailable.hit, false)
  assert.equal(unavailable.reasonCode, 'ai-unavailable')
  assert.equal((await off.engine.status()).stats.total.aiCalls, 0)

  const broken = await startHarness({
    config: buildConfig({ rules: [rule({ mode: 'ai', keywords: [] })] })
  })
  broken.state.aiReply = '这不是结构化结果'
  const invalid = await broken.engine.testRules({ rule: rule({ mode: 'ai', keywords: [] }), text: '请大家尽快回复', useAi: true })
  assert.equal(invalid.reasonCode, 'ai-invalid-output')
  const status = await broken.engine.status()
  assert.equal(status.stats.total.aiCalls, 0)
  assert.equal(status.stats.total.aiFailed, 0)
  assert.equal(broken.engine.runLog.list().items.length, 0)
})

test('概览统计来自真实计数器与队列状态', async () => {
  const { emit, engine } = await startHarness()
  emit(buildEvent())
  await settle(engine)
  const status = engine.status()
  assert.equal(status.unread, 1)
  assert.equal(status.stats.today.received, 1)
  assert.equal(status.stats.today.important, 1)
  assert.equal(status.queue.capacity, 200)
  assert.deepEqual(status.monitoredGroups.map((group) => group.name), ['产品测试群'])
  assert.equal(status.capability.ai.configured, true)
  assert.equal(status.ruleCounts.total, 1)
})

test('AI 图片理解默认关闭，开启后才调用视觉服务', async () => {
  const base = buildConfig({ rules: [rule({ keywords: ['截止'], aiVision: true })] })
  const off = await startHarness({ config: base })
  off.emit(buildEvent({ type: 'image', text: undefined }))
  await settle(off.engine)
  assert.equal(off.calls.vision, 0)
  const on = await startHarness({ config: { ...base, settings: { aiVisionEnabled: true } } })
  on.emit(buildEvent({ type: 'image', text: undefined }))
  await settle(on.engine)
  assert.equal(on.calls.vision, 1)
})

test('没有 AI 权限时 AI 规则退化为不命中', async () => {
  const permissions = ['messages.subscribe', 'media.ocr', 'notifications.create', 'storage']
  const { emit, engine, calls } = await startHarness({
    fake: { permissions },
    config: buildConfig({ rules: [rule({ mode: 'ai', keywords: [] })] })
  })
  emit(buildEvent())
  await settle(engine)
  assert.equal(calls.ai, 0)
  assert.equal(engine.inbox.size(), 0)
})
