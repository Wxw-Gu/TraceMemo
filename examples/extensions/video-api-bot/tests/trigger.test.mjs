import test from 'node:test'
import assert from 'node:assert/strict'

import { require } from './helpers/fixture.mjs'

const { evaluateTrigger, findTriggerCategory } = require('../lib/trigger.js')
const { createCooldownTracker } = require('../lib/rate-limit.js')
const { defaultConfig } = require('../lib/config.js')

const GROUP_ID = 'fixture-room@chatroom'
const SENDER = 'wxid_member'

function makeConfig(overrides = {}) {
  const config = defaultConfig()
  config.enabled = true
  config.groups = [GROUP_ID]
  return { ...config, ...overrides }
}

function makeEvent(overrides = {}) {
  return {
    eventId: 'message:fixture',
    conversationId: GROUP_ID,
    senderId: SENDER,
    isGroup: true,
    isSelf: false,
    type: 'text',
    text: '汉服视频',
    mentionsMe: true,
    ...overrides
  }
}

function evaluate(overrides = {}, configOverrides = {}, options = {}) {
  return evaluateTrigger({
    event: makeEvent(overrides),
    config: makeConfig(configOverrides),
    now: 1_000_000,
    duplicate: options.duplicate === true,
    cooldowns: options.cooldowns,
    queueSize: options.queueSize || 0
  })
}

test('扩展未启用时不触发', () => {
  const verdict = evaluate({}, { enabled: false })
  assert.equal(verdict.trigger, false)
  assert.equal(verdict.reason, 'DISABLED')
})

test('只处理文字消息', () => {
  assert.equal(evaluate({ type: 'image', text: undefined }).reason, 'NOT_TEXT')
})

test('自己发出的消息不触发', () => {
  assert.equal(evaluate({ isSelf: true }).reason, 'SELF')
})

test('没有真正 @ 我不触发', () => {
  assert.equal(evaluate({ mentionsMe: false }).reason, 'NOT_MENTIONED')
})

test('正文写了昵称但 mentionsMe 为假仍然不触发', () => {
  const verdict = evaluate({ text: '汉服', mentionsMe: false })
  assert.equal(verdict.trigger, false)
  assert.equal(verdict.reason, 'NOT_MENTIONED')
})

test('私聊不在监听范围', () => {
  assert.equal(evaluate({ isGroup: false, conversationId: SENDER }).reason, 'OUT_OF_SCOPE')
})

test('群不在监听列表不触发', () => {
  assert.equal(evaluate({ conversationId: 'other-room@chatroom' }).reason, 'OUT_OF_SCOPE')
})

test('监听列表为空时任何群都不触发', () => {
  assert.equal(evaluate({}, { groups: [] }).reason, 'OUT_OF_SCOPE')
})

test('关键词指令生成请求参数', () => {
  const verdict = evaluate()
  assert.equal(verdict.trigger, true)
  assert.equal(verdict.keyword, '汉服')
  assert.equal(verdict.category.apiParam, '汉服系列')
})

test('前后空白会被 trim 后匹配', () => {
  assert.equal(evaluate({ text: '  汉服视频  ' }).trigger, true)
})

test('不以「视频」结尾、含空格或标点都不命中', () => {
  assert.equal(evaluate({ text: '想看看汉服' }).reason, 'NO_MATCH')
  assert.equal(evaluate({ text: '@张三 汉服 视频' }).trigger, true)
  assert.equal(evaluate({ text: '视频' }).reason, 'NO_MATCH')
  assert.equal(evaluate({ text: '汉服视频吗' }).reason, 'NO_MATCH')
  assert.equal(evaluate({ text: 'http://a.com视频' }).reason, 'NO_MATCH')
})

test('未配置的关键词直接生成临时分类并请求「关键词+后缀」', () => {
  const verdict = evaluate({ text: '@张三 美女视频' })
  assert.equal(verdict.trigger, true)
  assert.equal(verdict.keyword, '美女')
  assert.equal(verdict.adHoc, true)
  assert.equal(verdict.category.apiParam, '美女系列')
  assert.equal(verdict.category.reviewed, true)
})

test('关闭未知关键词自动发送时临时分类进入待审核', () => {
  const verdict = evaluate({ text: '萌宠视频' }, { autoSendUnknown: false })
  assert.equal(verdict.trigger, true)
  assert.equal(verdict.category.reviewed, false)
})

test('触发后缀可配置，不匹配时不触发', () => {
  assert.equal(evaluate({ text: '汉服短片' }, { triggerSuffix: '短片' }).trigger, true)
  assert.equal(evaluate({ text: '汉服视频' }, { triggerSuffix: '短片' }).reason, 'NO_MATCH')
})

test('重复事件不触发', () => {
  assert.equal(evaluate({}, {}, { duplicate: true }).reason, 'DUPLICATE')
})

test('群冷却期内不触发', () => {
  const cooldowns = createCooldownTracker()
  const now = 1_000_000
  cooldowns.mark({ conversationId: GROUP_ID, senderId: SENDER }, { groupCooldownSec: 30, senderCooldownSec: 0 }, now)
  const verdict = evaluate({}, {}, { cooldowns, now })
  assert.equal(verdict.reason, 'GROUP_COOLDOWN')
})

test('发送者冷却跨群生效', () => {
  const cooldowns = createCooldownTracker()
  const now = 1_000_000
  cooldowns.mark({ conversationId: 'other@chatroom', senderId: SENDER }, { groupCooldownSec: 0, senderCooldownSec: 60 }, now)
  const verdict = evaluateTrigger({
    event: makeEvent(),
    config: makeConfig(),
    now,
    duplicate: false,
    cooldowns,
    queueSize: 0
  })
  assert.equal(verdict.reason, 'SENDER_COOLDOWN')
})

test('冷却到期后恢复触发', () => {
  const cooldowns = createCooldownTracker()
  cooldowns.mark({ conversationId: GROUP_ID, senderId: SENDER }, { groupCooldownSec: 30, senderCooldownSec: 60 }, 1_000_000)
  const verdict = evaluateTrigger({
    event: makeEvent(),
    config: makeConfig(),
    now: 1_000_000 + 61_000,
    duplicate: false,
    cooldowns,
    queueSize: 0
  })
  assert.equal(verdict.trigger, true)
})

test('队列满时不触发', () => {
  const verdict = evaluate({}, { limits: { ...defaultConfig().limits, queueLimit: 2 } }, { queueSize: 2 })
  assert.equal(verdict.reason, 'QUEUE_FULL')
})

test('findTriggerCategory 对空文本返回 null', () => {
  assert.equal(findTriggerCategory('', defaultConfig().categories), null)
  assert.equal(findTriggerCategory(undefined, defaultConfig().categories), null)
})

test('配置缺失时不触发', () => {
  const verdict = evaluateTrigger({ event: makeEvent(), config: null, now: 1, duplicate: false, queueSize: 0 })
  assert.equal(verdict.reason, 'DISABLED')
})

test('模拟路由忽略监听群范围时不再报会话不在监听列表', () => {
  const cooldowns = createCooldownTracker()
  const now = 1_000_000
  cooldowns.mark(
    { conversationId: '12345678@chatroom', senderId: SENDER },
    { groupCooldownSec: 30, senderCooldownSec: 60 },
    now
  )
  const verdict = evaluateTrigger({
    event: makeEvent({
      conversationId: '12345678@chatroom',
      text: '@小助手 来点美女视频',
      simulated: true,
      ignoreConversationScope: true
    }),
    config: makeConfig({ groups: [] }),
    now,
    duplicate: true,
    cooldowns,
    queueSize: 99
  })
  assert.equal(verdict.trigger, true)
  assert.equal(verdict.keyword, '来点美女')
})

test('群消息带发送者前缀与 U+2005 提及空格时仍能正确解析指令', () => {
  const prefixed = evaluate({ text: 'wxid_member:\n@测试成员\u2005汉服视频' })
  assert.equal(prefixed.trigger, true)
  assert.equal(prefixed.keyword, '汉服')

  const spaceName = evaluate({ text: '@测试 成员\u2005穿搭视频' })
  assert.equal(spaceName.trigger, true)
  assert.equal(spaceName.keyword, '穿搭')

  const multiMention = evaluate({ text: '@张三 @李四 变装视频' })
  assert.equal(multiMention.trigger, true)
  assert.equal(multiMention.keyword, '变装')
})
