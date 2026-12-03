import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { queryAllMessages, computeStats, MAX_PAGE_SIZE } = require('../lib/message-fetcher.js')

function makeMessages(count, sameTimestamp = false) {
  const base = Date.parse('2026-12-01T08:00:00+08:00')
  return Array.from({ length: count }, (_, index) => ({
    messageId: `m${index}`,
    messageRef: `ref-${index}`,
    conversationId: 'fixture-group@chatroom',
    senderId: index % 3 === 0 ? 'wxid_self' : `wxid_member_${index % 5}`,
    senderName: index % 3 === 0 ? '我' : ['张三', '李四', '王五', '测试成员'][index % 4],
    isSelf: index % 3 === 0,
    type: index % 10 === 0 ? 'image' : index % 10 === 1 ? 'voice' : 'text',
    text: index % 7 === 0 ? `通知：明天 ${index} 点开会 https://example.com/a/${index}` : `消息 ${index}`,
    timestamp: sameTimestamp ? base : base + index * 1000
  }))
}

function pagingTm(messages, pageSize = 500) {
  const calls = []
  return {
    calls,
    messages: {
      async query(request) {
        calls.push(request)
        const offset = Number(request.cursor || 0)
        const page = messages.slice(offset, offset + request.limit)
        const next = offset + page.length
        return { messages: page, hasMore: next < messages.length, nextCursor: next < messages.length ? String(next) : undefined }
      }
    }
  }
}

test('分页读取超过 500 条时逐页用尽 nextCursor，不漏不重', async () => {
  const messages = makeMessages(1_234)
  const tm = pagingTm(messages)
  const result = await queryAllMessages(tm, { conversationId: 'fixture-group@chatroom', startTime: 0, endTime: 1 })
  assert.equal(result.messages.length, 1_234)
  assert.equal(result.truncated, false)
  assert.ok(tm.calls.length >= 3)
  for (const call of tm.calls) {
    assert.equal(call.order, 'asc')
    assert.ok(call.limit <= MAX_PAGE_SIZE)
    assert.equal(call.conversationId, 'fixture-group@chatroom')
  }
  assert.equal(tm.calls[1].cursor, '500')
})

test('hasMore 为 false 才停止；游标不前进时标记截断', async () => {
  const stuck = {
    messages: {
      async query() {
        return { messages: makeMessages(3), hasMore: true, nextCursor: 'same' }
      }
    }
  }
  const result = await queryAllMessages(stuck, { conversationId: 'g', startTime: 0, endTime: 1 })
  assert.equal(result.truncated, true)
  assert.match(result.truncatedReason, /游标/)
})

test('超过单次上限时标记 truncated 并给出原因', async () => {
  const tm = pagingTm(makeMessages(600))
  const result = await queryAllMessages(tm, { conversationId: 'g', startTime: 0, endTime: 1, maxMessages: 300 })
  assert.equal(result.messages.length, 300)
  assert.equal(result.truncated, true)
  assert.match(result.truncatedReason, /300/)
})

test('computeStats 的数字只来自消息', () => {
  const stats = computeStats(makeMessages(100))
  assert.equal(stats.total, 100)
  assert.equal(stats.activeMembers, 5)
  assert.equal(stats.selfMessages, 34)
  assert.equal(stats.byType.image, 10)
  assert.equal(stats.byType.voice, 10)
  assert.equal(stats.ranking.length, 5)
  assert.ok(stats.ranking[0].count >= stats.ranking[1].count)
  assert.equal(stats.links.length, 15)
  assert.equal(stats.noticeCandidates.length > 0, true)
  assert.ok(stats.peakHour !== null)
  assert.equal(computeStats([]).activeMembers, 0)
})
