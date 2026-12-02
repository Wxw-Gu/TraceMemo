'use strict'

/**
 * 事件处理器必须立即返回：宿主对单个处理器有 10 秒超时，媒体与 AI 都放进队列异步执行。
 * 范围外的消息不进队列、不计数、不落盘；同一 eventId 只处理一次。
 */

const crypto = require('node:crypto')
const path = require('node:path')
const { createDefaultConfig, normalizeConfig, normalizeRule } = require('./rules')
const {
  Semaphore,
  SlidingWindowLimiter,
  isInQuietHours,
  matchKeywordsAcrossLayers,
  selectRulesInScope
} = require('./matcher')
const { CATEGORY_LABELS, buildJudgeMessages, highestLevel, parseJudgeOutput } = require('./ai-judge')
const { BoundedQueue } = require('./queue')
const { InboxStore, RunLog, SeenSet, StatsStore } = require('./store')
const {
  DEDUPE_PREFIX,
  buildNotificationContent,
  createNotifier,
  decideNotification
} = require('./notifier')

const CONFIG_KEY = 'config'
const DATA_SUBDIR = 'smart-monitor'
const MAX_TEXT = 1000
const CONFIG_TTL_MS = 3000
const CAPABILITY_TTL_MS = 60_000
const READ_SYNC_INTERVAL_MS = 2000
const RETRY_DELAY_MS = 1500
const AI_UNAVAILABLE_LOG_INTERVAL_MS = 10 * 60 * 1000
const INBOX_STATUSES = ['new', 'done', 'ignored']

function clip(value, maxLength) {
  return String(value == null ? '' : value).trim().slice(0, maxLength)
}

function describeError(error) {
  return error && error.message ? error.message : String(error)
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 宿主媒体并发满载是暂时状态，稍等后重试一次即可。 */
async function withRetry(task) {
  try {
    return await task()
  } catch (error) {
    if (!error || error.code !== 'CONCURRENCY_LIMITED') throw error
    await delay(RETRY_DELAY_MS)
    return task()
  }
}

function createEngine(options) {
  const tm = options.tm
  const now = options.now || (() => Date.now())
  const dataDir = path.join(options.dataDir, DATA_SUBDIR)
  const writer = options.writer

  const inbox = new InboxStore(dataDir)
  const stats = new StatsStore(dataDir, writer ? { writer } : {})
  const runLog = new RunLog(dataDir, writer ? { writer } : {})
  const seen = new SeenSet(dataDir, writer ? { writer } : {})
  const notifier = createNotifier({ tm, now })
  const aiSemaphore = new Semaphore(2)
  const ruleLimiter = new SlidingWindowLimiter(20, 60_000)

  let config = createDefaultConfig()
  let configLoadedAt = 0
  let configLoading = null
  let capability = null
  let capabilityAt = 0
  let lastReadSyncAt = 0
  let lastAiUnavailableLogAt = 0
  let lastAiReason = ''

  const queue = new BoundedQueue({ concurrency: 3, capacity: config.settings.queueCapacity })

  function hasPermission(permission) {
    const permissions = (tm.extension && tm.extension.permissions) || []
    return permissions.includes(permission)
  }

  async function refreshConfig(force) {
    if (!force && configLoadedAt && now() - configLoadedAt < CONFIG_TTL_MS) return config
    if (configLoading) return configLoading
    configLoading = tm.storage
      .get(CONFIG_KEY)
      .then((stored) => {
        config = stored ? normalizeConfig(stored) : config
        configLoadedAt = now()
        applyConfig()
        return config
      })
      .catch((error) => {
        configLoadedAt = now()
        tm.log.warn(`读取配置失败：${describeError(error)}`)
        return config
      })
      .finally(() => {
        configLoading = null
      })
    return configLoading
  }

  function applyConfig() {
    notifier.configure(config.settings)
    queue.capacity = config.settings.queueCapacity
    aiSemaphore.limit = config.settings.aiConcurrency
    ruleLimiter.limit = config.settings.aiPerRulePerMinute
  }

  async function saveConfig(raw) {
    const normalized = normalizeConfig(raw)
    await tm.storage.set(CONFIG_KEY, normalized)
    config = normalized
    configLoadedAt = now()
    applyConfig()
    return config
  }

  /** 群名称只有页面能拿到，页面加载群列表后同步给后台，收件箱据此显示群名。 */
  async function cacheGroupNames(names) {
    if (!names || typeof names !== 'object') return config.groupNames
    const groupNames = { ...config.groupNames }
    let changed = false
    for (const [groupId, name] of Object.entries(names).slice(0, 2000)) {
      if (typeof name !== 'string' || !name.trim()) continue
      if (groupNames[groupId] === name) continue
      groupNames[groupId] = clip(name, 64)
      changed = true
    }
    if (changed) {
      await refreshConfig()
      config = { ...config, groupNames }
      await tm.storage.set(CONFIG_KEY, config)
    }
    return config.groupNames
  }

  async function refreshCapabilities(force) {
    if (!force && capability && now() - capabilityAt < CAPABILITY_TTL_MS) return capability
    try {
      capability = await tm.capabilities.get()
      capabilityAt = now()
    } catch (error) {
      tm.log.warn(`读取宿主能力失败：${describeError(error)}`)
    }
    return capability
  }

  function groupName(conversationId) {
    return config.groupNames[conversationId] || ''
  }

  function log(level, event, detail) {
    runLog.append({ level, event, ...detail }, now())
  }

  /** 事件入口：只做同步判断，耗时工作全部交给队列。 */
  function onEvent(event) {
    if (!event || !event.eventId) return
    if (!config.enabled) return
    const scoped = selectRulesInScope(config, event)
    if (scoped.length === 0) {
      stats.bump('ignoredScope', 1, now())
      return
    }
    stats.markReceived(now())
    stats.bump('received', 1, now())
    if (seen.has(event.eventId) || inbox.hasEvent(event.eventId)) {
      stats.bump('duplicates', 1, now())
      return
    }
    seen.add(event.eventId, now())
    const accepted = queue.push(() => processEvent(event, 0))
    if (!accepted) {
      seen.delete(event.eventId)
      stats.bump('droppedQueueFull', 1, now())
      log('warn', 'queue-full', {})
    }
    void refreshConfig()
    void refreshCapabilities()
  }

  async function processEvent(event, attempt) {
    try {
      await refreshConfig()
      const rules = selectRulesInScope(config, event)
      if (rules.length === 0) {
        finishProcessed()
        return
      }
      const context = await resolveMedia(event, rules)
      if (context.retryPending) {
        scheduleVoiceRetry(event, attempt)
        return
      }
      const verdicts = await Promise.all(rules.map((rule) => judge(rule, event, context)))
      const hits = verdicts.filter((verdict) => verdict.hit)
      if (hits.length === 0) {
        log('info', 'no-match', { conversationId: event.conversationId, type: event.type })
        finishProcessed()
        return
      }
      await recordHit(event, context, hits)
      finishProcessed()
    } catch (error) {
      tm.log.error(`消息处理失败：${describeError(error)}`)
      log('error', 'process-failed', { error: describeError(error) })
      finishProcessed()
    }
  }

  function finishProcessed() {
    stats.bump('processed', 1, now())
    stats.markProcessed(now())
  }

  /** 语音转写是宿主的异步队列：pending 时延时重排，超过次数后如实记为未就绪。 */
  function scheduleVoiceRetry(event, attempt) {
    if (attempt < config.settings.voiceMaxRetries) {
      log('info', 'transcribe-pending', { attempt: attempt + 1 })
      const timer = setTimeout(() => {
        queue.push(() => processEvent(event, attempt + 1))
      }, config.settings.voiceRetrySeconds * 1000)
      if (typeof timer.unref === 'function') timer.unref()
      return
    }
    stats.bump('transcribePending', 1, now())
    log('warn', 'transcribe-pending-giveup', {})
    finishProcessed()
  }

  async function resolveMedia(event, rules) {
    const context = {
      text: clip(event.text, MAX_TEXT),
      ocrText: '',
      transcript: '',
      visionDescription: '',
      retryPending: false
    }
    if (event.type === 'image') {
      if (hasPermission('media.ocr') && rules.some((rule) => rule.ocrImages !== false)) {
        try {
          const result = await withRetry(() => tm.media.ocrImage({ messageRef: event.messageRef }))
          context.ocrText = clip(result && result.text, MAX_TEXT)
          stats.bump('ocrOk', 1, now())
          if (result && result.cached) stats.bump('ocrCached', 1, now())
        } catch (error) {
          stats.bump('ocrFailed', 1, now())
          log('warn', 'ocr-failed', { error: describeError(error) })
        }
      }
      const wantsVision =
        config.settings.aiVisionEnabled &&
        hasPermission('ai.vision') &&
        rules.some((rule) => rule.aiVision === true)
      if (wantsVision) {
        try {
          const result = await tm.ai.analyzeImage({ messageRef: event.messageRef })
          context.visionDescription = clip(result && result.description, MAX_TEXT)
          stats.bump('visionOk', 1, now())
        } catch (error) {
          stats.bump('visionFailed', 1, now())
          log('warn', 'vision-failed', { error: describeError(error) })
        }
      }
    }
    if (event.type === 'voice') {
      if (hasPermission('media.transcribe') && rules.some((rule) => rule.transcribeVoice !== false)) {
        try {
          const result = await withRetry(() =>
            tm.media.transcribeVoice({ messageRef: event.messageRef, waitMs: 8000 })
          )
          if (result && result.state === 'transcribed') {
            context.transcript = clip(result.transcript, MAX_TEXT)
            stats.bump('transcribeOk', 1, now())
            if (result.cached) stats.bump('transcribeCached', 1, now())
          } else if (result && result.state === 'pending') {
            context.retryPending = true
          } else {
            stats.bump('transcribeFailed', 1, now())
            log('warn', 'transcribe-failed', { error: (result && result.error) || '' })
          }
        } catch (error) {
          stats.bump('transcribeFailed', 1, now())
          log('warn', 'transcribe-failed', { error: describeError(error) })
        }
      }
    }
    return context
  }

  /**
   * `forTest` 表示规则测试或历史试运行：不受限额约束，也不计入统计与运行记录。
   * `reasonCode` 固定为 keyword / excluded / no-match / ai / ai-not-important，`ai-*` 是 AI 不可用原因。
   */
  async function judge(rule, event, context, options = {}) {
    const time = now()
    const layers = [
      { source: 'text', text: context.text },
      { source: 'ocr', text: context.ocrText },
      { source: 'transcript', text: context.transcript }
    ]
    const base = {
      ruleId: rule.id,
      ruleName: rule.name,
      mode: rule.mode,
      hit: false,
      matchedKeywords: [],
      source: '',
      level: rule.level,
      category: '',
      title: '',
      summary: '',
      reason: '',
      announcement: 'none',
      reasonCode: '',
      notify: rule.notify,
      quiet: isInQuietHours(rule.quietHours, time)
    }
    if (rule.mode === 'keyword') {
      return keywordVerdict(base, matchKeywordsAcrossLayers(layers, rule))
    }
    let keyword = { hit: false, matched: [] }
    if (rule.mode === 'hybrid') {
      keyword = matchKeywordsAcrossLayers(layers, rule)
      if (keyword.excluded) return { ...base, reasonCode: 'excluded', excludedBy: keyword.excludedBy }
      if (keyword.hit && rule.hybridHitAction !== 'aiReview') return keywordVerdict(base, keyword)
      if (!keyword.hit && rule.hybridAiOnMiss !== true) return { ...base, reasonCode: 'no-match' }
    }
    if (options.skipAi) return { ...base, reasonCode: 'ai-skipped', matchedKeywords: keyword.matched }
    const verdict = await aiJudge(rule, event, context, options)
    if (!verdict) return { ...base, reasonCode: lastAiReason, matchedKeywords: keyword.matched }
    if (!verdict.important) {
      return { ...base, reasonCode: 'ai-not-important', matchedKeywords: keyword.matched }
    }
    return {
      ...base,
      hit: true,
      matchedKeywords: keyword.matched,
      source: 'ai',
      level: verdict.priority,
      category: verdict.category,
      title: verdict.title,
      summary: verdict.summary,
      reason: verdict.reason,
      announcement: verdict.announcement,
      reasonCode: 'ai'
    }
  }

  function keywordVerdict(base, matched) {
    if (matched.excluded) return { ...base, reasonCode: 'excluded', excludedBy: matched.excludedBy }
    if (!matched.hit) return { ...base, reasonCode: 'no-match' }
    return {
      ...base,
      hit: true,
      matchedKeywords: matched.matched,
      source: matched.source,
      reasonCode: 'keyword'
    }
  }

  async function aiJudge(rule, event, context, options) {
    const time = now()
    const snapshot = await refreshCapabilities()
    const aiConfigured = Boolean(snapshot && snapshot.ai && snapshot.ai.configured)
    if (!hasPermission('ai.chat') || !aiConfigured) {
      return aiUnavailable('ai-unavailable', options.forTest)
    }
    if (!options.forTest) {
      if (stats.snapshot(time).today.aiCalls >= config.settings.aiDailyLimit) {
        stats.bump('aiLimited', 1, time)
        return aiUnavailable('ai-limit-daily')
      }
      if (!ruleLimiter.allow(rule.id, time)) {
        stats.bump('aiLimited', 1, time)
        return aiUnavailable('ai-limit-rule')
      }
    }
    const messages = buildJudgeMessages(rule, {
      groupName: groupName(event.conversationId),
      senderName: event.senderName,
      mentionsMe: event.mentionsMe === true,
      text: context.text,
      ocrText: context.ocrText,
      transcript: context.transcript,
      visionDescription: context.visionDescription
    })
    const cache = context.aiCache || (context.aiCache = new Map())
    const cacheKey = crypto.createHash('sha1').update(JSON.stringify(messages)).digest('hex')
    if (cache.has(cacheKey)) return cache.get(cacheKey)
    if (!options.forTest) stats.bump('aiCalls', 1, time)
    if (typeof options.onAiCall === 'function') options.onAiCall()
    const pending = (async () => {
      try {
        const response = await aiSemaphore.run(() => tm.ai.chat(messages))
        const verdict = parseJudgeOutput(response && response.text)
        if (!verdict) {
          if (!options.forTest) stats.bump('aiFailed', 1, time)
          lastAiReason = 'ai-invalid-output'
          return null
        }
        return verdict
      } catch (error) {
        if (!options.forTest) stats.bump('aiFailed', 1, time)
        lastAiReason = 'ai-error'
        return null
      }
    })()
    cache.set(cacheKey, pending)
    return pending
  }

  function aiUnavailable(reason, silent) {
    const time = now()
    if (!silent && reason === 'ai-unavailable' && time - lastAiUnavailableLogAt > AI_UNAVAILABLE_LOG_INTERVAL_MS) {
      lastAiUnavailableLogAt = time
      log('warn', 'ai-unavailable', {})
    }
    lastAiReason = reason
    return null
  }

  async function recordHit(event, context, hits) {
    const time = now()
    const aiHit = hits.find((hit) => hit.reasonCode === 'ai') || null
    const record = {
      id: event.eventId,
      eventId: event.eventId,
      messageId: String(event.messageId == null ? '' : event.messageId),
      accountId: event.accountId || '',
      conversationId: event.conversationId,
      groupName: groupName(event.conversationId),
      senderId: event.senderId || '',
      senderName: event.senderName || '',
      isSelf: event.isSelf === true,
      type: event.type,
      timestamp: event.timestamp || time,
      receivedAt: time,
      mentionsMe: event.mentionsMe === true,
      messageRef: event.messageRef || '',
      text: context.text,
      ocrText: context.ocrText,
      transcript: context.transcript,
      visionDescription: context.visionDescription,
      hits: hits.map(toStoredHit),
      level: highestLevel(hits.map((hit) => hit.level)),
      category: aiHit ? aiHit.category : '',
      title: aiHit ? aiHit.title : '',
      summary: aiHit ? aiHit.summary : '',
      reason: aiHit ? aiHit.reason : '',
      announcement: hits.some((hit) => hit.announcement === 'inferred') ? 'inferred' : 'none',
      read: false,
      status: 'new',
      repeatCount: 1,
      createdAt: time,
      updatedAt: time
    }
    const repeat = notifier.findRepeat(record, time)
    if (repeat && inbox.get(repeat.recordId)) {
      await mergeRepeat(repeat.recordId, record, hits)
      return
    }
    inbox.add(record)
    notifier.rememberRecord(record, time)
    stats.bump('important', 1, time)
    log('info', 'hit', {
      level: record.level,
      rules: hits.map((hit) => hit.ruleName).join('、')
    })
    await deliverNotification(record, hits)
  }

  /** 重复合并：不新建收件箱记录与通知，只累加次数并更新原通知文案。 */
  async function mergeRepeat(recordId, record, hits) {
    const time = now()
    const existing = inbox.get(recordId)
    const updated = inbox.update(recordId, { repeatCount: (existing.repeatCount || 1) + 1 })
    notifier.rememberRecord(record, time)
    log('info', 'repeat-merged', {})
    const decision = decideNotification({ settings: config.settings, hits, now: time })
    if (!decision.notify) return
    try {
      await tm.notifications.create(
        buildNotificationContent(updated, { detailed: config.settings.detailedNotification })
      )
    } catch (error) {
      stats.bump('notificationsSuppressed', 1, time)
      log('warn', 'notify-failed', { error: describeError(error) })
    }
  }

  async function deliverNotification(record, hits) {
    const time = now()
    const decision = decideNotification({ settings: config.settings, hits, now: time })
    if (!decision.notify) {
      stats.bump('notificationsSuppressed', 1, time)
      log('info', 'hit-suppressed', { reason: decision.reason })
      return
    }
    try {
      const result = await notifier.send(record, time)
      if (result.sent) {
        stats.bump('notificationsCreated', 1, time)
        if (result.notificationId) inbox.update(record.id, { notificationId: result.notificationId })
      } else {
        stats.bump('notificationsSuppressed', 1, time)
        log('info', 'notify-aggregated', { reason: result.reason })
      }
    } catch (error) {
      stats.bump('notificationsSuppressed', 1, time)
      if (error && error.code === 'CONCURRENCY_LIMITED') stats.bump('notifyRateLimited', 1, time)
      log('warn', 'notify-failed', { error: describeError(error) })
    }
  }

  function toStoredHit(hit) {
    return {
      ruleId: hit.ruleId,
      ruleName: hit.ruleName,
      mode: hit.mode,
      matchedKeywords: hit.matchedKeywords || [],
      source: hit.source,
      level: hit.level,
      category: hit.category || '',
      title: hit.title || '',
      summary: hit.summary || '',
      reason: hit.reason || '',
      announcement: hit.announcement || 'none',
      reasonCode: hit.reasonCode
    }
  }

  /** 宿主通知中心已读 → 收件箱已读；宿主没有已读事件，只能在读取收件箱时对账。 */
  async function syncNotificationReadState(force) {
    const time = now()
    if (!force && time - lastReadSyncAt < READ_SYNC_INTERVAL_MS) return 0
    lastReadSyncAt = time
    if (!hasPermission('notifications.create')) return 0
    try {
      const items = await tm.notifications.list()
      const readKeys = new Set(
        (items || [])
          .filter((item) => item && item.read === true && typeof item.dedupeKey === 'string')
          .map((item) => item.dedupeKey)
      )
      const ids = []
      for (const record of inbox.all()) {
        if (!record.read && readKeys.has(`${DEDUPE_PREFIX}${record.eventId}`)) ids.push(record.id)
      }
      if (ids.length === 0) return 0
      inbox.markRead({ ids })
      return ids.length
    } catch {
      return 0
    }
  }

  function toSummary(record) {
    return {
      id: record.id,
      conversationId: record.conversationId,
      groupName: record.groupName,
      senderName: record.senderName,
      type: record.type,
      timestamp: record.timestamp,
      level: record.level,
      category: record.category,
      categoryLabel: CATEGORY_LABELS[record.category] || '',
      title: clip(record.title, 60),
      summary: clip(record.summary || record.text || record.ocrText || record.transcript, 120),
      read: record.read,
      status: record.status,
      repeatCount: record.repeatCount,
      ruleNames: (record.hits || []).map((hit) => hit.ruleName),
      announcement: record.announcement
    }
  }

  function toDetail(record) {
    return {
      ...record,
      hits: (record.hits || []).map((hit) => ({
        ...hit,
        categoryLabel: CATEGORY_LABELS[hit.category] || ''
      })),
      categoryLabel: CATEGORY_LABELS[record.category] || '',
      canPreview: record.type === 'image' && hasPermission('media.read')
    }
  }

  /** 收件箱已读 → 宿主通知已读，角标随之减少；宿主删除接口不存在，删除记录也走已读。 */
  function markInboxRead(options = {}) {
    const ids = Array.isArray(options.ids) ? options.ids.map(String) : []
    const changed = inbox.markRead({ all: options.all === true, ids })
    for (const record of changed) {
      if (record.notificationId) notifier.markRead(record.notificationId).catch(() => undefined)
    }
    return changed.length
  }

  function markInboxStatus(id, status) {
    if (!INBOX_STATUSES.includes(status)) throw new Error('处理状态不合法')
    const record = inbox.update(String(id || ''), { status })
    if (!record) throw new Error('记录不存在')
    return toSummary(record)
  }

  async function deleteRecord(id) {
    const record = inbox.get(String(id || ''))
    if (!record) return { removed: false }
    if (record.notificationId) {
      await notifier.markRead(record.notificationId).catch(() => undefined)
    }
    inbox.remove(record.id)
    log('info', 'inbox-deleted', {})
    return { removed: true }
  }

  async function clearInbox() {
    const records = inbox.all()
    await notifier.markAllRead().catch(() => undefined)
    for (const record of records) inbox.deleteInternal(record.id)
    inbox.persist()
    log('info', 'inbox-cleared', { count: records.length })
    return { removed: records.length }
  }

  async function previewImage(id) {
    const record = inbox.get(String(id || ''))
    if (!record) throw new Error('记录不存在')
    if (record.type !== 'image') throw new Error('只有图片消息可以预览')
    if (!hasPermission('media.read')) throw new Error('没有图片读取权限')
    if (record.previewUrl) return { previewUrl: record.previewUrl }
    const result = await tm.media.readImage({ messageRef: record.messageRef, quality: 'thumbnail' })
    if (!result || !result.previewUrl) throw new Error('宿主没有返回预览地址')
    inbox.update(record.id, { previewUrl: result.previewUrl })
    return { previewUrl: result.previewUrl }
  }

  async function testRules(params) {
    const text = clip(params && params.text, MAX_TEXT)
    const rule = normalizeRule(params && params.rule, 0)
    const pseudoEvent = {
      eventId: 'fixture-test-event',
      conversationId: rule.conversationIds[0] || 'fixture-group@chatroom',
      type: 'text',
      text,
      senderName: '测试成员',
      mentionsMe: (params && params.mentionsMe) === true,
      isGroup: true,
      timestamp: now()
    }
    const startedAt = now()
    const verdict = await judge(rule, pseudoEvent, { text, ocrText: '', transcript: '' }, { forTest: true })
    return {
      ruleId: rule.id,
      ruleName: rule.name,
      mode: rule.mode,
      hit: verdict.hit,
      important: verdict.hit,
      matchedKeywords: verdict.matchedKeywords,
      excluded: verdict.reasonCode === 'excluded',
      excludedBy: verdict.excludedBy || [],
      source: verdict.source,
      level: verdict.level,
      category: verdict.category,
      categoryLabel: CATEGORY_LABELS[verdict.category] || '',
      title: verdict.title,
      summary: verdict.summary,
      reason: verdict.reason,
      announcement: verdict.announcement,
      reasonCode: verdict.reasonCode,
      aiUsed: verdict.reasonCode === 'ai' || verdict.reasonCode.startsWith('ai-'),
      elapsedMs: now() - startedAt
    }
  }

  function prune() {
    return inbox.purge(now(), config.settings.retentionDays, config.settings.maxInboxRecords)
  }

  function status() {
    const snapshot = stats.snapshot(now())
    const monitored = new Map()
    for (const rule of config.rules) {
      if (rule.enabled === false) continue
      for (const groupId of rule.conversationIds) {
        const entry = monitored.get(groupId) || { id: groupId, name: groupName(groupId), ruleNames: [] }
        if (!entry.ruleNames.includes(rule.name)) entry.ruleNames.push(rule.name)
        monitored.set(groupId, entry)
      }
    }
    return {
      stats: snapshot,
      unread: inbox.unreadCount(),
      inboxTotal: inbox.size(),
      queue: { pending: queue.size, active: queue.active, capacity: queue.capacity },
      monitoredGroups: [...monitored.values()],
      ruleCounts: {
        total: config.rules.length,
        enabled: config.rules.filter((rule) => rule.enabled !== false).length,
        ai: config.rules.filter((rule) => rule.enabled !== false && rule.mode !== 'keyword').length
      },
      enabled: config.enabled,
      capability: capability
        ? {
            ai: capability.ai,
            databaseReady: capability.databaseReady,
            platform: capability.platform,
            permissions: capability.permissions
          }
        : null
    }
  }

  function flush() {
    stats.flush()
    runLog.flush()
    seen.flush()
  }

  return {
    cacheGroupNames,
    clearInbox,
    deleteRecord,
    flush,
    getConfig: () => config,
    getCapability: () => capability,
    inbox,
    judge,
    log,
    markInboxRead,
    markInboxStatus,
    onEvent,
    previewImage,
    prune,
    queue,
    refreshCapabilities,
    refreshConfig,
    runLog,
    saveConfig,
    seen,
    stats,
    status,
    syncNotificationReadState,
    testRules,
    toDetail,
    toSummary
  }
}

module.exports = { DATA_SUBDIR, MAX_TEXT, createEngine }
