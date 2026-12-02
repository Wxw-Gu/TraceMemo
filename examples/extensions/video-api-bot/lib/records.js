'use strict'

/**
 * 运行记录：固定字段、固定上限，页面分页读取。
 *
 * 记录里不写聊天正文、发送者昵称与视频地址；只保留排查所需的分类、会话 id 与错误码。
 */

const MAX_RECORDS = 300
const MAX_PAGE_SIZE = 50
const KINDS = ['auto', 'manual', 'test']
const STATUSES = ['sent', 'pending', 'failed', 'uncertain', 'discarded', 'test', 'fetched', 'skipped']

function shortText(value, max) {
  return String(value === null || value === undefined ? '' : value)
    .trim()
    .slice(0, max)
}

function normalizeRecord(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const id = shortText(input.id, 64)
  if (!id) return null
  const kind = KINDS.includes(input.kind) ? input.kind : 'manual'
  const status = STATUSES.includes(input.status) ? input.status : 'failed'
  const bytes = Math.max(0, Math.trunc(Number(input.bytes) || 0))
  const durationMs = Math.max(0, Math.trunc(Number(input.durationMs) || 0))
  return {
    id,
    at: Math.max(0, Math.trunc(Number(input.at) || 0)),
    kind,
    status,
    categoryId: shortText(input.categoryId, 64),
    categoryName: shortText(input.categoryName, 20),
    conversationId: shortText(input.conversationId, 128),
    bytes,
    durationMs,
    errorCode: shortText(input.errorCode, 40),
    errorMessage: shortText(input.errorMessage, 80)
  }
}

function normalizeRecords(raw) {
  const list = Array.isArray(raw) ? raw : []
  const seen = new Set()
  const records = []
  for (const item of list) {
    const record = normalizeRecord(item)
    if (!record || seen.has(record.id)) continue
    seen.add(record.id)
    records.push(record)
    if (records.length >= MAX_RECORDS) break
  }
  return records.sort((left, right) => right.at - left.at)
}

/** 新记录统一放在最前，超出上限时从尾部丢弃。 */
function appendRecord(records, record) {
  const normalized = normalizeRecord(record)
  if (!normalized) return Array.isArray(records) ? records : []
  const list = Array.isArray(records) ? records.filter((item) => item.id !== normalized.id) : []
  return [normalized, ...list].slice(0, MAX_RECORDS)
}

function pageRecords(records, options = {}) {
  const list = Array.isArray(records) ? records : []
  const kind = KINDS.includes(options.kind) ? options.kind : 'all'
  const status = STATUSES.includes(options.status) ? options.status : 'all'
  const filtered = list.filter((record) => {
    if (kind !== 'all' && record.kind !== kind) return false
    if (status !== 'all' && record.status !== status) return false
    return true
  })
  const pageSize = Math.max(1, Math.min(Math.trunc(Number(options.pageSize) || 10), MAX_PAGE_SIZE))
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const page = Math.max(1, Math.min(Math.trunc(Number(options.page) || 1), pages))
  const start = (page - 1) * pageSize
  return {
    items: filtered.slice(start, start + pageSize),
    total: filtered.length,
    page,
    pageSize,
    pages
  }
}

module.exports = {
  MAX_RECORDS,
  MAX_PAGE_SIZE,
  KINDS,
  STATUSES,
  normalizeRecord,
  normalizeRecords,
  appendRecord,
  pageRecords
}
