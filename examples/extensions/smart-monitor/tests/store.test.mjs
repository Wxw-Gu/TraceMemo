import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import store from '../lib/store.js'

const { DebouncedWriter, InboxStore, RunLog, SeenSet, StatsStore, localDateKey } = store

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'fixture-smart-monitor-'))
}

function buildRecord(index, overrides = {}) {
  return {
    id: `fixture-event-${index}`,
    eventId: `fixture-event-${index}`,
    conversationId: 'fixture-room@chatroom',
    groupName: '产品测试群',
    senderName: index % 2 === 0 ? '张三' : '李四',
    type: 'text',
    timestamp: 1_700_000_000_000 + index * 1000,
    text: `消息 ${index}`,
    level: index % 3 === 0 ? 'urgent' : 'important',
    hits: [{ ruleName: '测试规则', matchedKeywords: ['紧急'] }],
    read: false,
    status: 'new',
    updatedAt: 1_700_000_000_000
  }
}

test('收件箱按 eventId 去重并支持增删改', () => {
  const dir = tempDir()
  const inbox = new InboxStore(dir)
  assert.equal(inbox.add(buildRecord(1)), true)
  assert.equal(inbox.add(buildRecord(1)), false)
  assert.equal(inbox.hasEvent('fixture-event-1'), true)
  assert.equal(inbox.size(), 1)
  inbox.update('fixture-event-1', { read: true })
  assert.equal(inbox.get('fixture-event-1').read, true)
  assert.equal(inbox.remove('fixture-event-1'), true)
  assert.equal(inbox.size(), 0)
  assert.equal(inbox.hasEvent('fixture-event-1'), false)
})

test('收件箱按时间倒序返回并支持筛选、搜索与分页', () => {
  const dir = tempDir()
  const inbox = new InboxStore(dir)
  for (let index = 1; index <= 25; index += 1) inbox.add(buildRecord(index))
  assert.equal(inbox.list().total, 25)
  assert.equal(inbox.list().items[0].id, 'fixture-event-25')
  assert.equal(inbox.list({ limit: 10, offset: 20 }).items.length, 5)
  assert.equal(inbox.list({ level: 'urgent' }).total, 8)
  assert.equal(inbox.list({ query: '张三' }).total, 12)
  assert.equal(inbox.list({ query: '产品测试群' }).total, 25)
  assert.equal(inbox.list({ query: '王五' }).total, 0)
  assert.equal(inbox.list({ type: 'image' }).total, 0)
  assert.equal(inbox.list({ read: false }).total, 25)
  assert.equal(inbox.list({ status: 'new' }).total, 25)
  inbox.markRead({ ids: ['fixture-event-25', 'fixture-event-24'] })
  assert.equal(inbox.unreadCount(), 23)
  assert.equal(inbox.list({ read: true }).total, 2)
  inbox.markRead({ all: true })
  assert.equal(inbox.unreadCount(), 0)
})

test('收件箱重启后从磁盘恢复，已读状态保留', () => {
  const dir = tempDir()
  const first = new InboxStore(dir)
  first.add(buildRecord(1))
  first.add(buildRecord(2))
  first.markRead({ ids: ['fixture-event-1'] })
  const second = new InboxStore(dir)
  assert.equal(second.size(), 2)
  assert.equal(second.get('fixture-event-1').read, true)
  assert.equal(second.get('fixture-event-2').read, false)
})

test('收件箱按保留期与上限清理，只删最旧的记录', () => {
  const dir = tempDir()
  const inbox = new InboxStore(dir)
  const base = 1_700_000_000_000
  for (let index = 1; index <= 10; index += 1) inbox.add(buildRecord(index))
  const removed = inbox.purge(base + 30 * 24 * 3600 * 1000 + 5000, 30, 100)
  assert.equal(removed, 4)
  assert.equal(inbox.size(), 6)
  assert.equal(inbox.all().at(-1).id, 'fixture-event-5')
  const fresh = new InboxStore(tempDir())
  for (let index = 1; index <= 10; index += 1) fresh.add(buildRecord(index))
  fresh.purge(base, 30, 5)
  assert.equal(fresh.size(), 5)
  assert.equal(fresh.all()[0].id, 'fixture-event-10')
  assert.equal(fresh.all()[4].id, 'fixture-event-6')
})

test('统计按本地日期分今日与累计，跨日归零', () => {
  const dir = tempDir()
  const stats = new StatsStore(dir)
  const day1 = new Date(2026, 0, 15, 12).getTime()
  const day2 = new Date(2026, 0, 16, 12).getTime()
  stats.bump('received', 2, day1)
  stats.bump('aiCalls', 1, day1)
  let snapshot = stats.snapshot(day1)
  assert.equal(snapshot.today.received, 2)
  assert.equal(snapshot.today.aiCalls, 1)
  assert.equal(snapshot.total.received, 2)
  snapshot = stats.snapshot(day2)
  assert.equal(snapshot.today.received, 0)
  assert.equal(snapshot.total.received, 2)
  stats.markReceived(day2)
  stats.markProcessed(day2)
  snapshot = stats.snapshot(day2)
  assert.equal(snapshot.lastReceivedAt, day2)
  assert.equal(snapshot.lastProcessedAt, day2)
  assert.equal(snapshot.dateKey, localDateKey(day2))
})

test('未知统计键被忽略', () => {
  const stats = new StatsStore(tempDir())
  stats.bump('not-a-key')
  assert.equal('not-a-key' in stats.snapshot().today, false)
})

test('运行记录只保留固定条数并按时间倒序返回', () => {
  const log = new RunLog(tempDir(), { limit: 50 })
  for (let index = 0; index < 60; index += 1) log.append({ level: index % 2 ? 'warn' : 'info', event: `e${index}` }, index)
  assert.equal(log.list().total, 50)
  assert.equal(log.list().items[0].event, 'e59')
  assert.equal(log.list({ level: 'warn' }).total, 25)
  assert.equal(log.list({ limit: 10 }).items.length, 10)
})

test('已处理集合跨实例恢复并按上限淘汰最旧', () => {
  const dir = tempDir()
  const seen = new SeenSet(dir, { max: 100 })
  for (let index = 0; index < 150; index += 1) seen.add(`fixture-${index}`, index)
  assert.equal(seen.size, 100)
  assert.equal(seen.has('fixture-0'), false)
  assert.equal(seen.has('fixture-149'), true)
  seen.flush()
  const reloaded = new SeenSet(dir, { max: 100 })
  assert.equal(reloaded.size, 100)
  assert.equal(reloaded.has('fixture-149'), true)
  reloaded.delete('fixture-149')
  assert.equal(reloaded.has('fixture-149'), false)
})

test('延迟写入器对同一文件合并写入并可手动刷新', async () => {
  const dir = tempDir()
  const file = path.join(dir, 'fixture.json')
  const writer = new DebouncedWriter(20)
  let version = 0
  writer.schedule(file, () => ({ version: ++version }))
  writer.schedule(file, () => ({ version: ++version }))
  writer.flush(file)
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, 1)
  writer.schedule(file, () => ({ version: ++version }))
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, 2)
})

test('损坏的收件箱文件退化为空而不是抛错', () => {
  const dir = tempDir()
  fs.writeFileSync(path.join(dir, 'inbox.json'), '{broken')
  const inbox = new InboxStore(dir)
  assert.equal(inbox.size(), 0)
})
