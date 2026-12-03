'use strict'

/**
 * 判定的纯函数层：范围筛选、关键词匹配、免打扰时段与限频。
 *
 * 全部函数无副作用、不读写存储、不调用 AI；输入一律容忍 `undefined` 与错误类型。
 */

/**
 * 只看消息是否落在规则声明的范围内，不做内容匹配；判断顺序固定为
 * 群聊 → 群范围 → 消息类型 → 本人发送 → 仅 @ 我 → 发送者，返回顺序与规则顺序一致。
 */
function selectRulesInScope(config, event) {
  if (!config || !event || event.isGroup !== true) return []
  const rules = Array.isArray(config.rules) ? config.rules : []
  return rules.filter((rule) => isRuleInScope(rule, event))
}

function isRuleInScope(rule, event) {
  if (!rule || rule.enabled === false) return false
  if (event.ignoreConversationScope !== true) {
    const groups = Array.isArray(rule.conversationIds) ? rule.conversationIds : []
    // 空范围一律视为「不监控」：默认不监听全部群聊。
    if (groups.length === 0 || !groups.includes(event.conversationId)) return false
  }
  const types = Array.isArray(rule.messageTypes) ? rule.messageTypes : []
  if (!types.includes(event.type)) return false
  if (event.isSelf === true && rule.includeSelf !== true) return false
  if (rule.mentionOnly === true && event.mentionsMe !== true) return false
  return matchesSender(rule, event)
}

function matchesSender(rule, event) {
  const senders = Array.isArray(rule.senders) ? rule.senders : []
  if (senders.length === 0) return true
  const candidates = [event.senderId, event.senderName]
    .map((value) => String(value == null ? '' : value).trim())
    .filter(Boolean)
  return candidates.some((candidate) => senders.includes(candidate))
}

function prepareKeyword(keyword, caseSensitive) {
  const value = String(keyword == null ? '' : keyword).trim()
  return caseSensitive ? value : value.toLowerCase()
}

/**
 * 关键词判定：排除词优先于命中词；`matchAll` 要求全部关键词出现。
 *
 * 返回的 `source` 标明命中的文字来自哪一层（正文 / OCR / 转写），`matched` 只列出实际出现的关键词。
 */
function matchKeywords(text, rule) {
  const keywords = Array.isArray(rule && rule.keywords) ? rule.keywords : []
  const excludes = Array.isArray(rule && rule.excludeKeywords) ? rule.excludeKeywords : []
  if (!keywords.length) return { hit: false, matched: [], excluded: false, excludedBy: [] }
  const caseSensitive = rule.caseSensitive === true
  const haystack = prepareKeyword(text, caseSensitive)
  if (!haystack) return { hit: false, matched: [], excluded: false, excludedBy: [] }
  const excludedBy = excludes.filter((keyword) =>
    haystack.includes(prepareKeyword(keyword, caseSensitive))
  )
  if (excludedBy.length > 0) return { hit: false, matched: [], excluded: true, excludedBy }
  const matched = keywords.filter((keyword) => {
    const needle = prepareKeyword(keyword, caseSensitive)
    return needle.length > 0 && haystack.includes(needle)
  })
  const hit = rule.matchAll === true ? matched.length === keywords.length : matched.length > 0
  return { hit, matched, excluded: false, excludedBy: [] }
}

/** 关键词模式与混合模式都需要文字：任一层命中即算命中，记录首个命中层。 */
function matchKeywordsAcrossLayers(layers, rule) {
  const result = { hit: false, matched: [], excluded: false, excludedBy: [], source: '' }
  for (const layer of layers) {
    const verdict = matchKeywords(layer.text, rule)
    if (verdict.excluded) return { ...result, excluded: true, excludedBy: verdict.excludedBy }
    if (verdict.hit) return { ...verdict, source: layer.source }
  }
  return result
}

/** 本地时间的 `HH:mm` 是否落在免打扰区间；区间可跨午夜（如 22:00–08:00）。 */
function isInQuietHours(quietHours, now) {
  if (!quietHours || quietHours.enabled !== true) return false
  const date = new Date(Number.isFinite(now) ? now : Date.now())
  const minutes = date.getHours() * 60 + date.getMinutes()
  const start = parseClock(quietHours.start)
  const end = parseClock(quietHours.end)
  if (start === null || end === null) return false
  if (start === end) return false
  if (start < end) return minutes >= start && minutes < end
  return minutes >= start || minutes < end
}

function parseClock(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value || ''))
  if (!match) return null
  return Number(match[1]) * 60 + Number(match[2])
}

/** 滑动窗口限频器：键独立计数，时间由调用方注入以便测试。 */
class SlidingWindowLimiter {
  constructor(limit, windowMs) {
    this.limit = Math.max(1, Math.floor(limit) || 1)
    this.windowMs = Math.max(1, windowMs)
    this.history = new Map()
  }

  allow(key, now) {
    const recent = (this.history.get(key) || []).filter((at) => now - at < this.windowMs)
    if (recent.length >= this.limit) {
      this.history.set(key, recent)
      return false
    }
    recent.push(now)
    this.history.set(key, recent)
    return true
  }

  prune(now) {
    for (const [key, entries] of this.history) {
      const recent = entries.filter((at) => now - at < this.windowMs)
      if (recent.length) this.history.set(key, recent)
      else this.history.delete(key)
    }
  }
}

/** 简单并发闸：同一时刻最多 `limit` 个任务在跑，超出则排队等待。 */
class Semaphore {
  constructor(limit) {
    this.limit = Math.max(1, Math.floor(limit) || 1)
    this.active = 0
    this.waiters = []
  }

  async run(task) {
    if (this.active >= this.limit) {
      await new Promise((resolve) => this.waiters.push(resolve))
    }
    this.active += 1
    try {
      return await task()
    } finally {
      this.active -= 1
      const next = this.waiters.shift()
      if (next) next()
    }
  }
}

module.exports = {
  Semaphore,
  SlidingWindowLimiter,
  isInQuietHours,
  isRuleInScope,
  matchKeywords,
  matchKeywordsAcrossLayers,
  selectRulesInScope
}
