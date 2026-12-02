import test from 'node:test'
import assert from 'node:assert/strict'

import matcher from '../lib/matcher.js'
import rules from '../lib/rules.js'

const { normalizeConfig, normalizeRule } = rules
const { Semaphore, SlidingWindowLimiter, isInQuietHours, matchKeywords, matchKeywordsAcrossLayers, selectRulesInScope } =
  matcher

const GROUP = 'fixture-room@chatroom'
const OTHER_GROUP = 'fixture-other@chatroom'

function buildEvent(overrides = {}) {
  return {
    eventId: 'fixture-event-1',
    accountId: 'fixture-account',
    conversationId: GROUP,
    messageId: 'fixture-message-1',
    senderId: 'wxid_member',
    senderName: '张三',
    isGroup: true,
    isSelf: false,
    type: 'text',
    text: '线上出现紧急故障，请尽快处理',
    mentionsMe: false,
    timestamp: 1_700_000_000_000,
    ...overrides
  }
}

function buildConfig(ruleOverrides = {}) {
  return normalizeConfig({
    rules: [
      normalizeRule(
        {
          id: 'rule-1',
          conversationIds: [GROUP],
          keywords: ['紧急', '故障'],
          ...ruleOverrides
        },
        0
      )
    ]
  })
}

test('未选择群的规则不匹配任何消息', () => {
  const config = normalizeConfig({ rules: [normalizeRule({ id: 'rule-x', keywords: ['紧急'] })] })
  assert.deepEqual(selectRulesInScope(config, buildEvent()), [])
})

test('只匹配规则声明的群，未选中的群直接排除', () => {
  const config = buildConfig()
  assert.equal(selectRulesInScope(config, buildEvent()).length, 1)
  assert.deepEqual(selectRulesInScope(config, buildEvent({ conversationId: OTHER_GROUP })), [])
})

test('私聊与非群消息一律不进入范围', () => {
  const config = buildConfig()
  assert.deepEqual(selectRulesInScope(config, buildEvent({ isGroup: false })), [])
  assert.deepEqual(selectRulesInScope(config, null), [])
})

test('停用的规则不参与范围筛选', () => {
  const config = buildConfig({ enabled: false })
  assert.deepEqual(selectRulesInScope(config, buildEvent()), [])
})

test('消息类型、本人发送、仅 @ 我与发送者筛选共同决定范围', () => {
  const base = buildConfig()
  assert.deepEqual(selectRulesInScope(base, buildEvent({ isSelf: true })), [])
  assert.deepEqual(
    selectRulesInScope(buildConfig({ messageTypes: ['text'] }), buildEvent({ type: 'image' })),
    []
  )
  assert.equal(selectRulesInScope(buildConfig({ includeSelf: true }), buildEvent({ isSelf: true })).length, 1)
  assert.deepEqual(selectRulesInScope(buildConfig({ mentionOnly: true }), buildEvent()), [])
  assert.equal(
    selectRulesInScope(buildConfig({ mentionOnly: true }), buildEvent({ mentionsMe: true })).length,
    1
  )
  assert.equal(selectRulesInScope(buildConfig({ senders: ['wxid_member'] }), buildEvent()).length, 1)
  assert.equal(selectRulesInScope(buildConfig({ senders: ['王五'] }), buildEvent()).length, 0)
  assert.equal(selectRulesInScope(buildConfig({ senders: ['张三'] }), buildEvent()).length, 1)
})

test('关键词默认任一命中，matchAll 要求全部出现', () => {
  const any = { keywords: ['紧急', '故障'] }
  const all = { keywords: ['紧急', '故障'], matchAll: true }
  assert.equal(matchKeywords('紧急会议', any).hit, true)
  assert.equal(matchKeywords('紧急会议', all).hit, false)
  assert.equal(matchKeywords('紧急故障', all).hit, true)
  assert.deepEqual(matchKeywords('紧急故障', any).matched, ['紧急', '故障'])
})

test('排除关键词优先于命中词', () => {
  const rule = { keywords: ['故障'], excludeKeywords: ['演习'] }
  const verdict = matchKeywords('故障演习通知', rule)
  assert.equal(verdict.hit, false)
  assert.equal(verdict.excluded, true)
  assert.deepEqual(verdict.excludedBy, ['演习'])
})

test('大小写由 caseSensitive 控制', () => {
  const lower = { keywords: ['urgent'] }
  assert.equal(matchKeywords('URGENT: 数据库宕机', lower).hit, true)
  assert.equal(matchKeywords('URGENT: 数据库宕机', { ...lower, caseSensitive: true }).hit, false)
  assert.equal(matchKeywords('urgent: 数据库宕机', { ...lower, caseSensitive: true }).hit, true)
})

test('空文本与空关键词恒不命中', () => {
  assert.equal(matchKeywords('', { keywords: ['紧急'] }).hit, false)
  assert.equal(matchKeywords('紧急', { keywords: [] }).hit, false)
  assert.equal(matchKeywords(undefined, { keywords: ['紧急'] }).hit, false)
})

test('多层文字（正文 / OCR / 转写）任一层命中即命中并记录来源', () => {
  const rule = { keywords: ['截止'] }
  assert.equal(matchKeywordsAcrossLayers([{ source: 'text', text: '无关' }], rule).hit, false)
  const ocrHit = matchKeywordsAcrossLayers(
    [
      { source: 'text', text: '' },
      { source: 'ocr', text: '提交截止时间' }
    ],
    rule
  )
  assert.equal(ocrHit.hit, true)
  assert.equal(ocrHit.source, 'ocr')
  const excluded = matchKeywordsAcrossLayers(
    [
      { source: 'text', text: '截止（广告）' },
      { source: 'ocr', text: '截止' }
    ],
    { keywords: ['截止'], excludeKeywords: ['广告'] }
  )
  assert.equal(excluded.excluded, true)
})

test('免打扰区间支持跨午夜与同日区间', () => {
  const at = (hour, minute = 0) => new Date(2026, 0, 15, hour, minute).getTime()
  const overnight = { enabled: true, start: '22:00', end: '08:00' }
  const daytime = { enabled: true, start: '12:00', end: '14:00' }
  assert.equal(isInQuietHours(overnight, at(23, 30)), true)
  assert.equal(isInQuietHours(overnight, at(6, 0)), true)
  assert.equal(isInQuietHours(overnight, at(12, 0)), false)
  assert.equal(isInQuietHours(daytime, at(13, 0)), true)
  assert.equal(isInQuietHours(daytime, at(14, 0)), false)
  assert.equal(isInQuietHours({ enabled: false, start: '22:00', end: '08:00' }, at(23)), false)
  assert.equal(isInQuietHours(null, at(23)), false)
})

test('滑动窗口限频器按窗口计数', () => {
  const limiter = new SlidingWindowLimiter(2, 1000)
  assert.equal(limiter.allow('a', 0), true)
  assert.equal(limiter.allow('a', 500), true)
  assert.equal(limiter.allow('a', 600), false)
  assert.equal(limiter.allow('b', 600), true)
  assert.equal(limiter.allow('a', 1001), true)
})

test('并发闸限制同时运行的任务数', async () => {
  const semaphore = new Semaphore(1)
  let active = 0
  let peak = 0
  const task = async () => {
    active += 1
    peak = Math.max(peak, active)
    await new Promise((resolve) => setTimeout(resolve, 5))
    active -= 1
  }
  await Promise.all([semaphore.run(task), semaphore.run(task), semaphore.run(task)])
  assert.equal(peak, 1)
})
