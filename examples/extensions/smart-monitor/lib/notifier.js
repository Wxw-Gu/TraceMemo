'use strict'

/**
 * 通知策略：一条消息只产生一条通知，受免打扰、限频与重复合并约束。
 *
 * 宿主对通知有每分钟新建上限；超出本地上限的命中不丢，而是合并成一条摘要通知。
 */

const crypto = require('node:crypto')
const { SlidingWindowLimiter } = require('./matcher')

const PAGE_ID = 'inbox'
const DEDUPE_PREFIX = 'smart-monitor:'
const REPEAT_WINDOW_MS = 5 * 60 * 1000
const HOST_NEW_LIMIT_PER_MINUTE = 20
const MAX_TITLE = 80
const MAX_BODY = 300

const LEVEL_TO_NOTIFICATION = { normal: 'info', important: 'warning', urgent: 'error' }
const LEVEL_BADGE = { normal: '', important: '[重要] ', urgent: '[紧急] ' }

function clip(value, maxLength) {
  return String(value == null ? '' : value).trim().slice(0, maxLength)
}

function repeatKey(record) {
  const normalized = `${record.conversationId}\n${record.senderId || ''}\n${clip(
    record.text || record.ocrText || record.transcript || record.eventId,
    500
  )}`
  return crypto.createHash('sha1').update(normalized).digest('hex')
}

/**
 * 通知决策。`notify` 为 false 时 `reason` 给出可展示的原因码。
 *
 * 顺序固定：全局开关 → 规则开关 → 免打扰 → 重复合并 → 限频合并。
 */
function decideNotification({ settings, hits, now }) {
  if (!settings || settings.notify !== true) return { notify: false, reason: 'global-off' }
  const notifying = (hits || []).filter((hit) => hit.notify !== false)
  if (notifying.length === 0) return { notify: false, reason: 'rule-off' }
  const quiet = notifying.every((hit) => hit.quiet === true)
  if (quiet) return { notify: false, reason: 'quiet-hours' }
  return { notify: true, reason: '' }
}

/** 通知文案：默认不展示消息正文，仅在用户开启详细摘要后带出摘要。 */
function buildNotificationContent(record, options = {}) {
  const detailed = options.detailed === true
  const ruleNames = (record.hits || []).map((hit) => hit.ruleName).filter(Boolean)
  const suffix = record.repeatCount > 1 ? `（重复 ${record.repeatCount} 次）` : ''
  const baseTitle = record.title
    ? `${record.title}`
    : `${record.groupName || '群聊'} · ${record.senderName || '未知发送者'}`
  const title = `${LEVEL_BADGE[record.level] || ''}${clip(baseTitle, 60)}${suffix}`
  const ruleLine = ruleNames.length ? `命中规则：${ruleNames.join('、')}` : ''
  const mentionLine = record.mentionsMe ? '（@ 了我）' : ''
  let body = ruleLine + mentionLine
  if (detailed) {
    const summary = clip(record.summary || record.text || record.ocrText || record.transcript, 160)
    body = [summary, ruleLine + mentionLine].filter(Boolean).join('\n')
  }
  return {
    title: clip(title, MAX_TITLE),
    body: clip(body, MAX_BODY),
    level: LEVEL_TO_NOTIFICATION[record.level] || 'info',
    dedupeKey: `${DEDUPE_PREFIX}${record.eventId}`,
    pageId: PAGE_ID
  }
}

function createNotifier({ tm, now = () => Date.now(), maxPerMinute = 15 }) {
  const limiter = new SlidingWindowLimiter(
    Math.min(maxPerMinute, HOST_NEW_LIMIT_PER_MINUTE),
    60_000
  )
  const repeats = new Map()
  const digests = new Map()
  let detailed = false
  let enabled = true

  function configure(raw) {
    const settings = raw && typeof raw === 'object' ? raw : {}
    detailed = settings.detailedNotification === true
    enabled = settings.notify === true
    limiter.limit = Math.min(settings.maxNotificationsPerMinute, HOST_NEW_LIMIT_PER_MINUTE)
  }

  function pruneRepeats(time) {
    for (const [key, entry] of repeats) {
      if (time - entry.firstAt > REPEAT_WINDOW_MS) repeats.delete(key)
    }
  }

  /** 返回已有记录 id 表示这是重复消息，调用方应合并而不是新建收件箱记录。 */
  function findRepeat(record, time) {
    pruneRepeats(time)
    const key = repeatKey(record)
    return repeats.get(key) || null
  }

  function rememberRecord(record, time) {
    const key = repeatKey(record)
    repeats.set(key, { recordId: record.id, firstAt: time })
    if (repeats.size > 2000) pruneRepeats(time)
  }

  async function send(record, time) {
    if (!enabled) return { sent: false, reason: 'global-off' }
    if (!limiter.allow('new', time)) {
      return sendDigest(record, time)
    }
    const created = await tm.notifications.create(buildNotificationContent(record, { detailed }))
    return { sent: true, deduped: created.deduped === true, notificationId: created.id }
  }

  /** 限频后的合并提醒：同一分钟桶内只保留一条摘要通知，后续命中更新其计数。 */
  async function sendDigest(record, time) {
    const bucket = Math.floor(time / 60_000)
    const key = `${DEDUPE_PREFIX}digest:${bucket}`
    const entry = digests.get(bucket) || { count: 0, ruleNames: new Set(), updatedAt: 0 }
    entry.count += 1
    for (const hit of record.hits || []) {
      if (hit.ruleName) entry.ruleNames.add(hit.ruleName)
    }
    digests.set(bucket, entry)
    for (const stale of digests.keys()) {
      if (bucket - stale > 2) digests.delete(stale)
    }
    const updatedWithinThreeSeconds = time - entry.updatedAt < 3_000
    if (updatedWithinThreeSeconds) return { sent: false, reason: 'aggregated' }
    entry.updatedAt = time
    const created = await tm.notifications.create({
      title: `${entry.count} 条重要消息未逐一提醒`,
      body: clip(`最近一分钟命中较多，已合并提醒。涉及规则：${[...entry.ruleNames].join('、')}`, MAX_BODY),
      level: 'warning',
      dedupeKey: key,
      pageId: PAGE_ID
    })
    return { sent: true, deduped: created.deduped === true, notificationId: created.id, digest: true }
  }

  async function markRead(notificationId) {
    if (!notificationId) return 0
    const result = await tm.notifications.markRead({ id: notificationId })
    return result ? result.changed : 0
  }

  async function markAllRead() {
    const result = await tm.notifications.markRead({ all: true })
    return result ? result.changed : 0
  }

  return {
    configure,
    findRepeat,
    markAllRead,
    markRead,
    rememberRecord,
    send,
    sendDigest
  }
}

module.exports = {
  DEDUPE_PREFIX,
  HOST_NEW_LIMIT_PER_MINUTE,
  PAGE_ID,
  REPEAT_WINDOW_MS,
  buildNotificationContent,
  createNotifier,
  decideNotification,
  repeatKey
}
