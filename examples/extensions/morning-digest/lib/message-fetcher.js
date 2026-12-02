'use strict'

/** 消息读取与程序统计：游标分页拉全时间范围，统计数字只来自真实消息，不经模型。 */

const MAX_PAGE_SIZE = 500
/** 单次任务的硬上限：超过即标记 truncated，不能静默当作完整统计。 */
const DEFAULT_MAX_MESSAGES = 50_000
const MAX_PAGES = 400
const RANKING_LIMIT = 10
const URL_PATTERN = /https?:\/\/[^\s<>"'()（）【】\[\]，。；、]+/g
const NOTICE_KEYWORDS = ['通知', '公告', '提醒', '截止', '务必', '请各', '请注意', '重要', '安排', '时间：', '地点']
const NOTICE_MIN_LENGTH = 6
const NOTICE_MAX_LENGTH = 300

const TYPE_LABELS = Object.freeze({
  text: '文字',
  image: '图片',
  voice: '语音',
  video: '视频',
  sticker: '表情',
  file: '文件',
  link: '链接',
  system: '系统',
  other: '其他'
})

function createAbortError() {
  const error = new Error('任务已取消')
  error.code = 'CANCELLED'
  return error
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) throw createAbortError()
}

/**
 * 游标分页读取完整时间范围。
 * 必须传 order:'asc' 并沿用 nextCursor，否则同时间戳多条消息会漏；hasMore 为 false 才算读完。
 */
async function queryAllMessages(tm, options) {
  const { conversationId, startTime, endTime } = options
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, options.pageSize || MAX_PAGE_SIZE))
  const maxMessages = Math.max(1, options.maxMessages || DEFAULT_MAX_MESSAGES)
  const signal = options.signal
  const collected = new Map()
  let cursor
  let pages = 0
  let truncated = false
  let truncatedReason = ''

  while (pages < MAX_PAGES) {
    throwIfAborted(signal)
    const page = await tm.messages.query({
      conversationId,
      startTime,
      endTime,
      order: 'asc',
      limit: pageSize,
      ...(cursor ? { cursor } : {})
    })
    const messages = Array.isArray(page && page.messages) ? page.messages : []
    pages += 1
    for (const message of messages) {
      const key = String((message && message.messageRef) || message.messageId || '')
      if (key && !collected.has(key)) collected.set(key, message)
    }
    if (collected.size >= maxMessages) {
      truncated = true
      truncatedReason = `消息数量超过单次上限 ${maxMessages} 条`
      break
    }
    if (!page || !page.hasMore || !page.nextCursor) break
    if (page.nextCursor === cursor) {
      truncated = true
      truncatedReason = '分页游标未前进'
      break
    }
    cursor = page.nextCursor
  }
  if (pages >= MAX_PAGES && !truncated) {
    truncated = true
    truncatedReason = `分页次数超过 ${MAX_PAGES} 页`
  }

  const list = Array.from(collected.values()).slice(0, maxMessages)
  if (list.length < collected.size) {
    truncated = true
    truncatedReason = truncatedReason || `消息数量超过单次上限 ${maxMessages} 条`
  }
  return { messages: list, pages, truncated, truncatedReason }
}

function extractUrls(text) {
  const matches = String(text || '').match(URL_PATTERN)
  return matches ? Array.from(new Set(matches)).slice(0, 5) : []
}

function isNoticeCandidate(message) {
  const text = String((message && message.text) || '').trim()
  if (text.length < NOTICE_MIN_LENGTH || text.length > NOTICE_MAX_LENGTH) return false
  return NOTICE_KEYWORDS.some((keyword) => text.includes(keyword))
}

function padHour(timestamp) {
  return new Date(timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
}

function senderLabel(message) {
  if (message.isSelf) return '我'
  return String(message.senderName || '').trim() || '群成员'
}

/**
 * 程序统计：所有数字由消息直接计算。
 * ranking 为本人之外的发言排行；hourly 为 24 小时桶，用于展示活跃时段。
 */
function computeStats(messages) {
  const byType = {}
  const senders = new Map()
  const hourly = new Array(24).fill(0)
  let selfMessages = 0
  let textMessages = 0
  const links = []
  const notices = []

  for (const message of messages) {
    const type = TYPE_LABELS[message.type] ? message.type : 'other'
    byType[type] = (byType[type] || 0) + 1
    const timestamp = Number(message.timestamp) || 0
    if (timestamp) {
      const hour = new Date(timestamp).getHours()
      if (hour >= 0 && hour < 24) hourly[hour] += 1
    }
    const text = String(message.text || '').trim()
    if (text) textMessages += 1

    if (message.isSelf) {
      selfMessages += 1
    } else {
      const key = String(message.senderId || message.senderName || `unknown_${senders.size}`)
      const entry = senders.get(key) || { name: senderLabel(message), count: 0 }
      entry.count += 1
      senders.set(key, entry)
    }

    const urls = extractUrls(text)
    for (const url of urls) {
      links.push({
        url,
        title: text.slice(0, 60),
        senderName: senderLabel(message),
        isSelf: Boolean(message.isSelf),
        time: padHour(timestamp),
        timestamp
      })
    }
    if (!message.isSelf && isNoticeCandidate(message)) {
      notices.push({
        text: text.slice(0, NOTICE_MAX_LENGTH),
        senderName: senderLabel(message),
        time: padHour(timestamp),
        timestamp
      })
    }
  }

  const ranking = Array.from(senders.values())
    .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name, 'zh-CN'))
    .slice(0, RANKING_LIMIT)
    .map((entry) => ({ name: entry.name, count: entry.count }))

  const total = messages.length
  const peakHour = hourly.indexOf(Math.max(...hourly))
  return {
    total,
    textMessages,
    selfMessages,
    activeMembers: senders.size,
    byType,
    ranking,
    hourly,
    peakHour: total > 0 && hourly[peakHour] > 0 ? peakHour : null,
    links: links.slice(-30).reverse(),
    noticeCandidates: notices.slice(-20).reverse()
  }
}

function formatRangeLabel(startTime, endTime) {
  const format = (timestamp) =>
    new Date(timestamp).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    })
  return `${format(startTime)} 至 ${format(endTime)}`
}

module.exports = {
  MAX_PAGE_SIZE,
  DEFAULT_MAX_MESSAGES,
  TYPE_LABELS,
  RANKING_LIMIT,
  queryAllMessages,
  computeStats,
  extractUrls,
  senderLabel,
  padHour,
  formatRangeLabel,
  createAbortError,
  throwIfAborted
}
