import test from 'node:test'
import assert from 'node:assert/strict'

import { require } from './helpers/fixture.mjs'

const {
  createCooldownTracker,
  normalizeRateState,
  checkSendAllowance,
  consumeSend,
  checkTrafficAllowance,
  addTraffic,
  dayKey
} = require('../lib/rate-limit.js')

test('群冷却只影响对应群', () => {
  const tracker = createCooldownTracker()
  tracker.mark({ conversationId: 'a@chatroom', senderId: 'wxid_a' }, { groupCooldownSec: 30, senderCooldownSec: 0 }, 1_000)
  assert.equal(tracker.check({ conversationId: 'a@chatroom' }, 1_100).ok, false)
  assert.equal(tracker.check({ conversationId: 'b@chatroom' }, 1_100).ok, true)
})

test('冷却到期即放行', () => {
  const tracker = createCooldownTracker()
  tracker.mark({ conversationId: 'a@chatroom' }, { groupCooldownSec: 30 }, 1_000)
  assert.equal(tracker.check({ conversationId: 'a@chatroom' }, 31_000).ok, true)
})

test('冷却秒数为 0 时不写冷却', () => {
  const tracker = createCooldownTracker()
  tracker.mark({ conversationId: 'a@chatroom' }, { groupCooldownSec: 0 }, 1_000)
  assert.equal(tracker.check({ conversationId: 'a@chatroom' }, 1_001).ok, true)
})

test('发送者冷却对任意群生效', () => {
  const tracker = createCooldownTracker()
  tracker.mark({ conversationId: 'a@chatroom', senderId: 'wxid_a' }, { senderCooldownSec: 60 }, 1_000)
  assert.equal(tracker.check({ conversationId: 'b@chatroom', senderId: 'wxid_a' }, 2_000).ok, false)
})

test('冷却表按上限淘汰旧条目', () => {
  const tracker = createCooldownTracker({ maxEntries: 2 })
  for (let index = 0; index < 5; index += 1) {
    tracker.mark({ conversationId: `room-${index}@chatroom` }, { groupCooldownSec: 60 }, 1_000 + index)
  }
  assert.ok(tracker.size() <= 3)
})

test('限流状态在时间窗口过期后归零', () => {
  const now = 1_700_000_000_000
  const state = normalizeRateState({ hourStart: now - 3_600_001, hourCount: 9 }, now)
  assert.equal(state.hourCount, 0)
  assert.equal(state.hourStart, now)
})

test('每小时发送上限生效', () => {
  const now = 1_700_000_000_000
  let state = normalizeRateState(null, now)
  state = consumeSend(state, now)
  state = consumeSend(state, now + 1_000)
  state = consumeSend(state, now + 2_000)
  const verdict = checkSendAllowance(state, { sendsPerHour: 3 }, now + 3_000)
  assert.equal(verdict.ok, false)
  assert.equal(verdict.reason, 'HOURLY_LIMIT')
})

test('超过一小时后计数重置', () => {
  const now = 1_700_000_000_000
  let state = normalizeRateState({ hourStart: now, hourCount: 20 }, now)
  const verdict = checkSendAllowance(state, { sendsPerHour: 20 }, now + 3_600_001)
  assert.equal(verdict.ok, true)
  assert.equal(verdict.state.hourCount, 0)
})

test('每日流量按累计字节判断', () => {
  const now = 1_700_000_000_000
  let state = normalizeRateState(null, now)
  state = addTraffic(state, 6 * 1024 * 1024, now)
  const verdict = checkTrafficAllowance(state, 5 * 1024 * 1024, { dailyTrafficMB: 10 }, now)
  assert.equal(verdict.ok, false)
  assert.equal(verdict.reason, 'DAILY_TRAFFIC_LIMIT')
})

test('跨天后流量清零', () => {
  const now = 1_700_000_000_000
  let state = normalizeRateState(null, now)
  state = addTraffic(state, 10 * 1024 * 1024, now)
  const tomorrow = now + 24 * 60 * 60 * 1000
  const verdict = checkTrafficAllowance(state, 1024, { dailyTrafficMB: 10 }, tomorrow)
  assert.equal(verdict.ok, true)
  assert.equal(verdict.state.dayBytes, 0)
  assert.notEqual(verdict.state.dayKey, dayKey(now))
})
