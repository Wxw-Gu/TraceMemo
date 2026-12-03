import test from 'node:test'
import assert from 'node:assert/strict'

import notifierModule from '../lib/notifier.js'
import rules from '../lib/rules.js'

const { buildNotificationContent, createNotifier, decideNotification } = notifierModule
const { normalizeRule } = rules

const HIT = { ruleName: '紧急提醒', notify: true, quiet: false }

function buildRecord(overrides = {}) {
  return {
    id: 'message-fixture',
    eventId: 'message-fixture',
    conversationId: 'fixture-room@chatroom',
    groupName: '产品测试群',
    senderName: '张三',
    level: 'urgent',
    title: '',
    summary: '',
    text: '线上出现紧急故障',
    mentionsMe: false,
    repeatCount: 1,
    hits: [{ ruleName: '紧急提醒' }],
    ...overrides
  }
}

test('通知决策覆盖全局开关、规则开关与免打扰', () => {
  assert.deepEqual(decideNotification({ settings: { notify: false }, hits: [HIT] }), { notify: false, reason: 'global-off' })
  assert.deepEqual(decideNotification({ settings: { notify: true }, hits: [{ notify: false, quiet: false }] }), { notify: false, reason: 'rule-off' })
  assert.deepEqual(decideNotification({ settings: { notify: true }, hits: [{ notify: true, quiet: true }] }), { notify: false, reason: 'quiet-hours' })
  assert.deepEqual(decideNotification({ settings: { notify: true }, hits: [HIT, { notify: true, quiet: true }] }), { notify: true, reason: '' })
})

test('默认通知不包含消息正文，详细摘要开启后才带出', () => {
  const plain = buildNotificationContent(buildRecord())
  assert.equal(plain.title, '[紧急] 产品测试群 · 张三')
  assert.equal(plain.body, '命中规则：紧急提醒')
  assert.doesNotMatch(plain.body, /线上出现紧急故障/)
  assert.equal(plain.level, 'error')
  assert.equal(plain.dedupeKey, 'smart-monitor:message-fixture')
  assert.equal(plain.pageId, 'inbox')
  const detailed = buildNotificationContent(buildRecord(), { detailed: true })
  assert.match(detailed.body, /线上出现紧急故障/)
  assert.match(detailed.body, /命中规则：紧急提醒/)
})

test('通知等级映射与 @ 标记', () => {
  assert.equal(buildNotificationContent(buildRecord({ level: 'important' })).level, 'warning')
  assert.equal(buildNotificationContent(buildRecord({ level: 'normal' })).level, 'info')
  assert.match(buildNotificationContent(buildRecord({ mentionsMe: true })).body, /（@ 了我）/)
})

test('通知标题与正文不超过宿主上限', () => {
  const content = buildNotificationContent(
    buildRecord({ title: '题'.repeat(200), text: '长'.repeat(500), repeatCount: 3, hits: Array.from({ length: 10 }, () => ({ ruleName: '规则名'.repeat(10) })) }),
    { detailed: true }
  )
  assert.ok(content.title.length <= 80)
  assert.ok(content.body.length <= 300)
  assert.match(content.title, /（重复 3 次）$/)
})

test('同一条消息只产生一条通知，dedupeKey 稳定', async () => {
  const created = []
  const tm = { notifications: { create: async (request) => { created.push(request); return { id: 'ntf-1', deduped: false } } } }
  const notifier = createNotifier({ tm, maxPerMinute: 15 })
  notifier.configure({ notify: true })
  const record = buildRecord({ hits: [HIT, { ruleName: '第二条规则', notify: true, quiet: false }] })
  await notifier.send(record, 1000)
  await notifier.send(record, 1001)
  assert.equal(created.length, 2)
  assert.equal(created[0].dedupeKey, created[1].dedupeKey)
  assert.match(created[0].body, /紧急提醒/)
  assert.match(created[0].body, /第二条规则/)
})

test('超过每分钟上限后合并为摘要通知', async () => {
  const created = []
  const tm = { notifications: { create: async (request) => { created.push(request); return { id: `ntf-${created.length}`, deduped: false } } } }
  const notifier = createNotifier({ tm, maxPerMinute: 15 })
  notifier.configure({ notify: true, maxNotificationsPerMinute: 2 })
  const base = 1_700_000_000_000
  await notifier.send(buildRecord({ id: 'a', eventId: 'a' }), base)
  await notifier.send(buildRecord({ id: 'b', eventId: 'b' }), base + 100)
  const third = await notifier.send(buildRecord({ id: 'c', eventId: 'c' }), base + 5000)
  assert.equal(third.sent, true)
  assert.equal(third.digest, true)
  assert.equal(created.length, 3)
  assert.match(created[2].title, /未逐一提醒/)
  assert.equal(created[2].dedupeKey, 'smart-monitor:digest:28333333')
  const fourth = await notifier.send(buildRecord({ id: 'd', eventId: 'd' }), base + 6000)
  assert.equal(fourth.sent, false)
  assert.equal(fourth.reason, 'aggregated')
})

test('全局关闭通知后不调用宿主', async () => {
  const created = []
  const tm = { notifications: { create: async (request) => { created.push(request) } } }
  const notifier = createNotifier({ tm })
  notifier.configure({ notify: false })
  const result = await notifier.send(buildRecord(), 1000)
  assert.equal(result.sent, false)
  assert.equal(created.length, 0)
})

test('重复内容在窗口内被识别为重复合并', () => {
  const notifier = createNotifier({ tm: { notifications: {} } })
  const first = buildRecord({ id: 'first', eventId: 'first' })
  assert.equal(notifier.findRepeat(first, 1000), null)
  notifier.rememberRecord(first, 1000)
  const repeat = buildRecord({ id: 'second', eventId: 'second' })
  assert.equal(notifier.findRepeat(repeat, 2000).recordId, 'first')
  assert.equal(notifier.findRepeat(buildRecord({ id: 'third', eventId: 'third', text: '别的内容' }), 2000), null)
  assert.equal(notifier.findRepeat(repeat, 1000 + 5 * 60 * 1000 + 1), null)
})

test('规则测试与规则声明都不申请发送能力', () => {
  const rule = normalizeRule({}, 0)
  assert.equal('send' in rule, false)
  assert.equal(rule.notify, true)
})
