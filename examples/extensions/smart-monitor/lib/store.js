'use strict'

/**
 * `tm.storage` 单值上限 256KB，装不下收件箱，所以用 fs 写到 `tm.extension.dataDir`。
 * 收件箱是用户数据，写入必须同步原子落盘；统计与日志允许合并延迟写。
 */

const fs = require('node:fs')
const path = require('node:path')

const INBOX_FILE = 'inbox.json'
const STATS_FILE = 'stats.json'
const LOGS_FILE = 'run-logs.json'
const SEEN_FILE = 'seen.json'

const STAT_KEYS = [
  'received',
  'processed',
  'important',
  'ignoredScope',
  'duplicates',
  'droppedQueueFull',
  'ocrOk',
  'ocrFailed',
  'ocrCached',
  'transcribeOk',
  'transcribeFailed',
  'transcribePending',
  'transcribeCached',
  'visionOk',
  'visionFailed',
  'aiCalls',
  'aiFailed',
  'aiLimited',
  'notificationsCreated',
  'notificationsSuppressed',
  'notifyRateLimited'
]

function emptyCounters() {
  const result = {}
  for (const key of STAT_KEYS) result[key] = 0
  return result
}

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, JSON.stringify(data))
  fs.renameSync(temp, file)
}

function localDateKey(timestamp) {
  const date = new Date(timestamp)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** 延迟合并写入：同一文件在窗口内多次变更只落盘一次。 */
class DebouncedWriter {
  constructor(delayMs = 500) {
    this.delayMs = delayMs
    this.timers = new Map()
    this.pending = new Map()
  }

  schedule(file, getData) {
    this.pending.set(file, getData)
    if (this.timers.has(file)) return
    this.timers.set(
      file,
      setTimeout(() => this.flush(file), this.delayMs)
    )
  }

  flush(file) {
    const files = file ? [file] : [...this.pending.keys()]
    for (const target of files) {
      const timer = this.timers.get(target)
      if (timer) clearTimeout(timer)
      this.timers.delete(target)
      const getData = this.pending.get(target)
      if (!getData) continue
      this.pending.delete(target)
      try {
        writeJsonAtomic(target, getData())
      } catch {
        // 统计与日志是旁路，落盘失败不能影响消息处理。
      }
    }
  }
}

/**
 * 收件箱：只保存命中记录，按时间倒序保存，`eventId` 唯一。
 *
 * 记录里的正文类字段由写入方截断；这里只负责存储与查询，不做内容判断。
 */
class InboxStore {
  constructor(dataDir, options = {}) {
    this.file = path.join(dataDir, INBOX_FILE)
    this.records = new Map()
    this.byId = new Map()
    this.load()
  }

  load() {
    this.records.clear()
    this.byId.clear()
    const parsed = readJson(this.file, null)
    const items = parsed && Array.isArray(parsed.items) ? parsed.items : []
    for (const record of items) {
      if (!record || typeof record !== 'object' || !record.id) continue
      if (this.records.has(record.id)) continue
      this.records.set(record.id, record)
      if (record.eventId) this.byId.set(record.eventId, record.id)
    }
  }

  hasEvent(eventId) {
    return this.byId.has(eventId)
  }

  get(id) {
    return this.records.get(id) || null
  }

  size() {
    return this.records.size
  }

  persist() {
    const items = [...this.records.values()].sort((left, right) => right.timestamp - left.timestamp)
    writeJsonAtomic(this.file, { version: 1, items })
  }

  add(record) {
    if (this.records.has(record.id)) return false
    this.records.set(record.id, record)
    this.byId.set(record.eventId, record.id)
    this.persist()
    return true
  }

  update(id, patch) {
    const record = this.records.get(id)
    if (!record) return null
    const next = { ...record, ...patch, updatedAt: Date.now() }
    this.records.set(id, next)
    this.persist()
    return next
  }

  remove(id) {
    if (!this.deleteInternal(id)) return false
    this.persist()
    return true
  }

  deleteInternal(id) {
    const record = this.records.get(id)
    if (!record) return false
    this.records.delete(id)
    this.byId.delete(record.eventId)
    return true
  }

  markRead(options = {}) {
    let changed = []
    for (const record of this.records.values()) {
      if (record.read) continue
      if (options.all !== true && !(options.ids || []).includes(record.id)) continue
      record.read = true
      record.updatedAt = Date.now()
      changed.push(record)
    }
    if (changed.length) this.persist()
    return changed
  }

  unreadCount() {
    let count = 0
    for (const record of this.records.values()) {
      if (!record.read) count += 1
    }
    return count
  }

  all() {
    return [...this.records.values()].sort((left, right) => right.timestamp - left.timestamp)
  }

  /**
   * `total` 是筛选后的总数而不是本页条数，界面据此显示分页；`unreadFirst`
   * 把未读排在前面，点击通知进入收件箱时先看到需要处理的记录。
   */
  list(options = {}) {
    const query = String(options.query || '').trim().toLowerCase()
    const matched = this.all()
      .filter((record) => {
        if (options.conversationId && record.conversationId !== options.conversationId) return false
        if (options.level && record.level !== options.level) return false
        if (options.type && record.type !== options.type) return false
        if (options.read === true && record.read !== true) return false
        if (options.read === false && record.read === true) return false
        if (options.status && record.status !== options.status) return false
        if (options.from && record.timestamp < options.from) return false
        if (options.to && record.timestamp > options.to) return false
        if (query && !recordMatchesQuery(record, query)) return false
        return true
      })
      .sort((left, right) => {
        if (options.unreadFirst === true && left.read !== right.read) {
          return left.read ? 1 : -1
        }
        return right.timestamp - left.timestamp
      })
    const offset = Math.max(0, Number(options.offset) || 0)
    const limit = Math.min(50, Math.max(1, Number(options.limit) || 20))
    return {
      items: matched.slice(offset, offset + limit),
      total: matched.length,
      offset,
      limit
    }
  }

  /** 保留期清理：超期或超量的记录按时间从旧到新删除。 */
  purge(now, retentionDays, maxRecords) {
    const cutoff = now - retentionDays * 24 * 60 * 60 * 1000
    let removed = 0
    const ordered = this.all()
    for (const record of ordered) {
      if (record.timestamp < cutoff && this.deleteInternal(record.id)) removed += 1
    }
    const overflow = this.records.size - maxRecords
    if (overflow > 0) {
      for (const record of this.all().slice(-overflow)) {
        if (this.deleteInternal(record.id)) removed += 1
      }
    }
    if (removed > 0) this.persist()
    return removed
  }
}

function recordMatchesQuery(record, query) {
  const haystack = [
    record.text,
    record.ocrText,
    record.transcript,
    record.senderName,
    record.groupName,
    record.title,
    record.summary,
    ...(record.hits || []).flatMap((hit) => [hit.ruleName, ...(hit.matchedKeywords || [])])
  ]
    .filter(Boolean)
    .join('\n')
    .toLowerCase()
  return haystack.includes(query)
}

/** 统计快照：按本地日期分「今日」与「累计」，跨日自动归零。 */
class StatsStore {
  constructor(dataDir, options = {}) {
    this.file = path.join(dataDir, STATS_FILE)
    this.writer = options.writer || new DebouncedWriter(1500)
    const parsed = readJson(this.file, null)
    const today = parsed && parsed.today && typeof parsed.today === 'object' ? parsed.today : {}
    const total = parsed && parsed.total && typeof parsed.total === 'object' ? parsed.total : {}
    this.state = {
      dateKey: (parsed && parsed.dateKey) || localDateKey(Date.now()),
      today: { ...emptyCounters(), ...pick(today) },
      total: { ...emptyCounters(), ...pick(total) },
      lastReceivedAt: Number(parsed && parsed.lastReceivedAt) || 0,
      lastProcessedAt: Number(parsed && parsed.lastProcessedAt) || 0
    }
  }

  rollDate(now) {
    const key = localDateKey(now)
    if (key === this.state.dateKey) return
    this.state.dateKey = key
    this.state.today = emptyCounters()
  }

  bump(key, amount = 1, now = Date.now()) {
    this.rollDate(now)
    if (!(key in this.state.today)) return
    this.state.today[key] += amount
    this.state.total[key] += amount
    this.schedulePersist()
  }

  markReceived(now) {
    this.rollDate(now)
    this.state.lastReceivedAt = now
    this.schedulePersist()
  }

  markProcessed(now) {
    this.state.lastProcessedAt = now
    this.schedulePersist()
  }

  snapshot(now = Date.now()) {
    this.rollDate(now)
    return {
      dateKey: this.state.dateKey,
      today: { ...this.state.today },
      total: { ...this.state.total },
      lastReceivedAt: this.state.lastReceivedAt,
      lastProcessedAt: this.state.lastProcessedAt
    }
  }

  schedulePersist() {
    this.writer.schedule(this.file, () => this.state)
  }

  flush() {
    this.writer.flush(this.file)
  }
}

function pick(source) {
  const result = {}
  for (const key of STAT_KEYS) {
    const value = Number(source[key])
    if (Number.isFinite(value) && value >= 0) result[key] = value
  }
  return result
}

/** 运行记录：固定条数的环形列表，只记事件与原因码，不记聊天正文。 */
class RunLog {
  constructor(dataDir, options = {}) {
    this.file = path.join(dataDir, LOGS_FILE)
    this.limit = Math.max(50, Math.floor(options.limit) || 500)
    this.writer = options.writer || new DebouncedWriter(500)
    const parsed = readJson(this.file, null)
    this.entries = parsed && Array.isArray(parsed.items) ? parsed.items.slice(-this.limit) : []
  }

  append(entry, now = Date.now()) {
    this.entries.push({ at: now, ...entry })
    if (this.entries.length > this.limit) this.entries.splice(0, this.entries.length - this.limit)
    this.writer.schedule(this.file, () => ({ version: 1, items: this.entries }))
  }

  list(options = {}) {
    const level = options.level || ''
    const items = this.entries
      .filter((entry) => !level || entry.level === level)
      .slice()
      .reverse()
    const offset = Math.max(0, Number(options.offset) || 0)
    const limit = Math.min(100, Math.max(1, Number(options.limit) || 50))
    return { items: items.slice(offset, offset + limit), total: items.length }
  }

  flush() {
    this.writer.flush(this.file)
  }
}

/** 已处理事件集合：跨重启去重的依据；上限外按写入顺序淘汰最旧的。 */
class SeenSet {
  constructor(dataDir, options = {}) {
    this.file = path.join(dataDir, SEEN_FILE)
    this.max = Math.max(100, Math.floor(options.max) || 5000)
    this.writer = options.writer || new DebouncedWriter(1000)
    const parsed = readJson(this.file, null)
    const items = parsed && Array.isArray(parsed.items) ? parsed.items : []
    this.entries = new Map()
    for (const item of items) {
      if (Array.isArray(item) && typeof item[0] === 'string') this.entries.set(item[0], Number(item[1]))
    }
  }

  has(eventId) {
    return this.entries.has(eventId)
  }

  add(eventId, now = Date.now()) {
    this.entries.set(eventId, now)
    if (this.entries.size > this.max) {
      const overflow = this.entries.size - this.max
      let removed = 0
      for (const key of this.entries.keys()) {
        this.entries.delete(key)
        removed += 1
        if (removed >= overflow) break
      }
    }
    this.writer.schedule(this.file, () => ({ version: 1, items: [...this.entries] }))
  }

  delete(eventId) {
    this.entries.delete(eventId)
    this.writer.schedule(this.file, () => ({ version: 1, items: [...this.entries] }))
  }

  get size() {
    return this.entries.size
  }

  flush() {
    this.writer.flush(this.file)
  }
}

module.exports = {
  DebouncedWriter,
  InboxStore,
  RunLog,
  SEEN_FILE,
  STAT_KEYS,
  SeenSet,
  StatsStore,
  emptyCounters,
  localDateKey,
  readJson,
  writeJsonAtomic
}
