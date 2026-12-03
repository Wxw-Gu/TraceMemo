import test from 'node:test'
import assert from 'node:assert/strict'

import { require } from './helpers/fixture.mjs'

const { normalizeRecord, normalizeRecords, appendRecord, pageRecords, MAX_RECORDS } = require('../lib/records.js')

function record(overrides = {}) {
  return {
    id: 'rec-1',
    at: 1_700_000_000_000,
    kind: 'auto',
    status: 'sent',
    categoryId: 'builtin-hanfu',
    categoryName: '汉服',
    conversationId: 'fixture-room@chatroom',
    bytes: 1024,
    durationMs: 120,
    errorCode: '',
    errorMessage: '',
    ...overrides
  }
}

test('记录收敛未知类型与负数', () => {
  const result = normalizeRecord({ id: 'x', kind: 'weird', status: 'weird', bytes: -5, durationMs: -1, at: 'bad' })
  assert.equal(result.kind, 'manual')
  assert.equal(result.status, 'failed')
  assert.equal(result.bytes, 0)
  assert.equal(result.durationMs, 0)
  assert.equal(result.at, 0)
})

test('缺少 id 的记录被丢弃', () => {
  assert.equal(normalizeRecord({ kind: 'auto' }), null)
  assert.deepEqual(normalizeRecords([{ kind: 'auto' }]), [])
})

test('记录列表按时间倒序并去重', () => {
  const list = normalizeRecords([
    record({ id: 'a', at: 1 }),
    record({ id: 'b', at: 3 }),
    record({ id: 'a', at: 2 })
  ])
  assert.deepEqual(list.map((item) => item.id), ['b', 'a'])
})

test('新记录排在最前且总数受限', () => {
  let list = []
  for (let index = 0; index < MAX_RECORDS + 5; index += 1) {
    list = appendRecord(list, record({ id: `rec-${index}`, at: index }))
  }
  assert.equal(list.length, MAX_RECORDS)
  assert.equal(list[0].id, `rec-${MAX_RECORDS + 4}`)
})

test('同 id 记录被替换而不是重复', () => {
  const list = appendRecord([record({ id: 'same', status: 'pending' })], record({ id: 'same', status: 'sent' }))
  assert.equal(list.length, 1)
  assert.equal(list[0].status, 'sent')
})

test('分页按页大小切分并夹取页码', () => {
  const list = Array.from({ length: 12 }, (_, index) =>
    record({ id: `rec-${index}`, at: 1_000 - index, status: index % 2 === 0 ? 'sent' : 'failed' })
  )
  const page = pageRecords(list, { page: 2, pageSize: 5 })
  assert.equal(page.total, 12)
  assert.equal(page.pages, 3)
  assert.equal(page.items.length, 5)
  const clamped = pageRecords(list, { page: 99, pageSize: 5 })
  assert.equal(clamped.page, 3)
})

test('分页按类型与状态过滤', () => {
  const list = [
    record({ id: 'a', kind: 'test', status: 'test' }),
    record({ id: 'b', kind: 'auto', status: 'sent' }),
    record({ id: 'c', kind: 'auto', status: 'failed' })
  ]
  assert.equal(pageRecords(list, { kind: 'auto' }).total, 2)
  assert.equal(pageRecords(list, { status: 'failed' }).total, 1)
  assert.equal(pageRecords(list, { kind: 'test', status: 'failed' }).total, 0)
})

test('非法页大小被夹到允许范围', () => {
  const page = pageRecords([record()], { pageSize: 999 })
  assert.equal(page.pageSize, 50)
})
