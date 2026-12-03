'use strict'

/**
 * 事件 handler 只做判定、去重与入队，下载和发送都在队列里执行：
 * 宿主对 handler 有 10 秒超时，任何网络等待都不能留在 handler 里。
 */

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const { normalizeConfig, collectConfigIssues } = require('../lib/config')
const {
  BUILTIN_CATEGORIES,
  cloneBuiltins,
  matchCategory,
  resolveCommand,
  removeCategory,
  upsertCategory
} = require('../lib/categories')
const { createLedger } = require('../lib/ledger')
const { createDownloader, cleanupCache, MAX_BYTES } = require('../lib/downloader')
const { getVideo, resolveEndpoint } = require('../lib/video-provider')
const { evaluateTrigger, REASONS } = require('../lib/trigger')
const {
  createCooldownTracker,
  normalizeRateState,
  checkSendAllowance,
  consumeSend,
  checkTrafficAllowance,
  addTraffic
} = require('../lib/rate-limit')
const { createJobQueue, createSemaphore } = require('../lib/queue')
const { appendRecord, normalizeRecords, pageRecords } = require('../lib/records')
const { decideDelivery, classifySendError, shouldDeferAfterSendFailure } = require('../lib/delivery')
const { resolveTestTarget, resolvePendingTarget, normalizeSelfWxid } = require('../lib/targets')

const CONFIG_KEY = 'config'
const RATE_KEY = 'rate'
const RECORDS_KEY = 'records'
const PENDING_KEY = 'pending'
const SELF_KEY = 'self'
const THEME_KEY = 'ui.theme'
const CONFIG_TTL_MS = 1_000
const MAX_PENDING = 50
const MAX_TEST_JOBS = 20
const CACHE_CLEAN_INTERVAL_MS = 30 * 60 * 1000
const CACHE_CLEAN_MIN_GAP_MS = 5 * 60 * 1000
const RETRY_DELAYS_MS = [800, 2_400]
const RETRYABLE_CODES = new Set([
  'NETWORK_ERROR',
  'TIMEOUT',
  'DNS_FAILED',
  'HTTP_408',
  'HTTP_429',
  'HTTP_500',
  'HTTP_502',
  'HTTP_503',
  'HTTP_504'
])

let tm = null
let configCache = null
let configCachedAt = 0
let rateState = normalizeRateState(null, Date.now())
let records = []
let pending = []
let selfWxid = ''
let ledger = null
let downloader = null
let queue = null
let semaphore = null
let storeChain = Promise.resolve()
let sendChain = Promise.resolve()
let consecutiveApiFailures = 0
let lastCacheCleanupAt = 0
let resolveStateReady = null
/** 宿主在 activator 返回后才把扩展标记为已激活；激活期读 storage 会一律失败。 */
const stateReady = new Promise((resolve) => {
  resolveStateReady = resolve
})
const cooldowns = createCooldownTracker()
const testJobs = new Map()

function safeLog(level, message) {
  try {
    const writer = tm && tm.log && tm.log[level]
    if (typeof writer === 'function') writer.call(tm.log, String(message))
  } catch {
    // 日志通道不可用时不影响主流程。
  }
}

function persist(key, value) {
  storeChain = storeChain
    .then(() => tm.storage.set(key, value))
    .catch((error) => {
      safeLog('warn', `写入 ${key} 失败：${error && error.code ? error.code : 'ERROR'}`)
    })
  return storeChain
}

async function readStorage(key, fallback) {
  try {
    const value = await tm.storage.get(key)
    return value === undefined || value === null ? fallback : value
  } catch (error) {
    safeLog('warn', `读取 ${key} 失败：${error && error.code ? error.code : 'ERROR'}`)
    return fallback
  }
}

async function loadConfig(force = false) {
  const now = Date.now()
  if (!force && configCache && now - configCachedAt < CONFIG_TTL_MS) return configCache
  const stored = await readStorage(CONFIG_KEY, null)
  configCache = normalizeConfig(stored)
  configCachedAt = now
  return configCache
}

function configSnapshot(config) {
  return {
    ...config,
    categories: config.categories.map((category) => ({ ...category, triggers: [...category.triggers] })),
    groups: [...config.groups],
    limits: { ...config.limits }
  }
}

async function saveConfig(next) {
  configCache = normalizeConfig(next)
  configCachedAt = Date.now()
  await persist(CONFIG_KEY, configCache)
  return configCache
}

async function saveRecords() {
  await persist(RECORDS_KEY, records)
}

async function savePending() {
  await persist(PENDING_KEY, pending)
}

async function addRecord(entry) {
  records = appendRecord(records, {
    id: `rec-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    at: Date.now(),
    ...entry
  })
  await saveRecords()
}

function notify(title, body, level, dedupeKey) {
  try {
    const result = tm.notifications.create({
      title,
      body,
      level,
      dedupeKey,
      pageId: 'main'
    })
    if (result && typeof result.catch === 'function') result.catch(() => undefined)
  } catch {
    // 通知失败不影响主流程。
  }
}

function describeError(error) {
  const code = String((error && error.code) || 'UNKNOWN').slice(0, 40)
  const message = String(
    (error && (error.userMessage || error.message)) || '未知错误'
  )
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 80)
  return { code, message: message || '未知错误' }
}

function isRetryable(error) {
  return Boolean(error && RETRYABLE_CODES.has(String(error.code || '')))
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function withRetry(task) {
  let attempt = 0
  for (;;) {
    try {
      return await task()
    } catch (error) {
      if (attempt >= RETRY_DELAYS_MS.length || !isRetryable(error)) throw error
      await sleep(RETRY_DELAYS_MS[attempt])
      attempt += 1
    }
  }
}

function rememberSelf(event) {
  const wxid = normalizeSelfWxid(event && event.accountId)
  if (!wxid || wxid === selfWxid) return
  selfWxid = wxid
  void persist(SELF_KEY, { wxid, at: Date.now() })
}

function categoryById(list, id) {
  return list.find((category) => category.id === id) || null
}

/** 测试接口统一按关键词现取参数，不再依赖分类表。 */
function keywordCategory(config, params) {
  const raw = String((params && params.keyword) || '').trim() || '汉服'
  const suffix = config.triggerSuffix || '视频'
  const text = raw.endsWith(suffix) ? raw : `${raw}${suffix}`
  const resolved = resolveCommand(text, config)
  return resolved ? resolved.category : null
}

function pickCategory(config, categoryId) {
  if (categoryId) {
    const found = categoryById(config.categories, categoryId)
    if (found) return found
  }
  return config.categories.find((category) => category.enabled) || null
}

function buildJob(event, category, routeClaimToken = '') {
  return {
    id: event.eventId || event.messageRef,
    eventId: event.eventId || '',
    messageRef: event.messageRef || '',
    conversationId: event.conversationId,
    senderId: String(event.senderId || ''),
    routeClaimToken: String(routeClaimToken || ''),
    category: {
      id: category.id,
      name: category.name,
      apiParam: category.apiParam,
      reviewed: category.reviewed === true,
      enabled: category.enabled !== false
    },
    createdAt: Date.now()
  }
}

/** 匹配阶段只做无副作用判定，不下载、不写台账、不占配额。 */
async function matchEvent(event) {
  try {
    await stateReady
    const config = await loadConfig()
    if (!config.enabled) return { claim: false, reason: '未触发：扩展开关未开启' }
    const key = String((event && (event.eventId || event.messageRef)) || '')
    if (!key) return null
    const verdict = evaluateTrigger({
      event,
      config,
      now: Date.now(),
      duplicate: ledger.has(key),
      cooldowns,
      queueSize: queue.size(),
      ignoreScope: Boolean(event && event.ignoreConversationScope === true)
    })
    if (!verdict.trigger) {
      const detail = verdict.detail ? `（${verdict.detail}）` : ''
      return { claim: false, reason: `未触发：${verdict.message || verdict.reason}${detail}` }
    }
    return {
      claim: true,
      reason: `关键词「${verdict.keyword}」`,
      keyword: verdict.keyword,
      categoryId: verdict.category ? verdict.category.id : '',
      eventKey: key
    }
  } catch (error) {
    safeLog('warn', `匹配失败：${describeError(error).code}`)
    return null
  }
}

async function handleEvent(event, context) {
  try {
    await stateReady
    rememberSelf(event)
    const config = await loadConfig()
    if (!config.enabled) return
    const key = String((event && (event.eventId || event.messageRef)) || '')
    if (!key) return
    const now = Date.now()
    const verdict = evaluateTrigger({
      event,
      config,
      now,
      duplicate: ledger.has(key),
      cooldowns,
      queueSize: queue.size()
    })
    if (!verdict.trigger) return
    const claimToken = context && typeof context.claimToken === 'string' ? context.claimToken : ''
    const job = buildJob(event, verdict.category, claimToken)
    const ticket = queue.push(job, { key })
    if (!ticket.accepted) return
    cooldowns.mark({ conversationId: job.conversationId, senderId: job.senderId }, config.limits, now)
    await ledger.remember(key, now)
  } catch (error) {
    safeLog('warn', `事件处理失败：${describeError(error).code}`)
  }
}

async function downloadForCategory(category) {
  const config = await loadConfig()
  return withRetry(() =>
    getVideo({
      category,
      config,
      download: (url, options) => downloader.download(url, options)
    })
  )
}

function checkTrafficBeforeBytes() {
  const config = configCache || normalizeConfig(null)
  const verdict = checkTrafficAllowance(rateState, 0, config.limits, Date.now())
  rateState = verdict.state
  return verdict
}

async function cleanupCacheIfDue(force = false) {
  const now = Date.now()
  if (!force && now - lastCacheCleanupAt < CACHE_CLEAN_MIN_GAP_MS) return null
  lastCacheCleanupAt = now
  const config = await loadConfig()
  return cleanupCache(path.join(tm.extension.dataDir, 'cache'), {
    maxAgeMs: config.limits.cacheMaxAgeHours * 60 * 60 * 1000,
    maxBytes: config.limits.cacheMaxMB * 1024 * 1024,
    now,
    protectPaths: pending.map((entry) => entry.path)
  })
}

function makePendingEntry(job, file) {
  return {
    id: `pending-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    eventId: job.eventId,
    conversationId: job.conversationId,
    categoryId: job.category.id,
    categoryName: job.category.name,
    path: file.path,
    bytes: file.bytes,
    sha256: file.sha256,
    mime: file.mime,
    createdAt: Date.now(),
    dedupeKey: `video-bot:auto:${job.eventId || job.id}`,
    source: 'auto'
  }
}

function checkSendCapability(capabilities) {
  const send = (capabilities && capabilities.send) || {}
  const permissions = capabilities && Array.isArray(capabilities.permissions) ? capabilities.permissions : []
  if (!permissions.includes('wechat.send.video')) {
    return { ok: false, reason: '扩展没有微信视频发送权限' }
  }
  if (!send.supported) return { ok: false, reason: send.message || '当前环境不支持微信发送' }
  if (!send.ready) return { ok: false, reason: send.message || '微信发送组件未就绪' }
  if (!send.canSendVideo) return { ok: false, reason: '当前微信发送通道不支持视频' }
  if (!send.licensed) return { ok: false, reason: '微信发送需要有效的 Pro 授权' }
  return { ok: true, reason: '' }
}

function serializeSend(task) {
  const next = sendChain.then(task, task)
  sendChain = next.then(
    () => undefined,
    () => undefined
  )
  return next
}

async function sendVideo({ to, filePath, dedupeKey, routeClaimToken }) {
  return serializeSend(async () => {
    let capabilities = null
    try {
      capabilities = await tm.capabilities.get()
    } catch {
      return { ok: false, status: 'failed', code: 'CAPABILITY_UNAVAILABLE', message: '无法确认微信发送能力' }
    }
    const capability = checkSendCapability(capabilities)
    if (!capability.ok) {
      return { ok: false, status: 'failed', code: 'CAPABILITY_UNAVAILABLE', message: capability.reason }
    }
    const config = await loadConfig()
    const allowance = checkSendAllowance(rateState, config.limits, Date.now())
    rateState = allowance.state
    if (!allowance.ok) {
      return {
        ok: false,
        status: 'failed',
        code: 'HOURLY_LIMIT',
        message: `每小时最多发送 ${allowance.limit} 条`
      }
    }
    try {
      await tm.wechat.send({
        type: 'video',
        to,
        path: filePath,
        dedupeKey,
        ...(routeClaimToken ? { routeClaimToken } : {})
      })
      rateState = consumeSend(rateState, Date.now())
      void persist(RATE_KEY, rateState)
      return { ok: true, status: 'sent', code: '', message: '' }
    } catch (error) {
      return { ok: false, ...classifySendError(error) }
    }
  })
}

async function runJob(job) {
  const startedAt = Date.now()
  const config = await loadConfig()
  // 关键词指令会带一个不在配置表里的临时分类，按 job 内联定义取用。
  const inline = job.category && String(job.category.id || '').startsWith('keyword-') ? job.category : null
  const category = inline || categoryById(config.categories, job.category.id)
  if (!category || !category.enabled) {
    await addRecord({
      kind: 'auto',
      status: 'skipped',
      categoryId: job.category.id,
      categoryName: job.category.name,
      conversationId: job.conversationId,
      errorCode: 'CATEGORY_DISABLED',
      errorMessage: '分类已停用或删除',
      durationMs: Date.now() - startedAt
    })
    return
  }
  const traffic = checkTrafficBeforeBytes()
  if (!traffic.ok) {
    await addRecord({
      kind: 'auto',
      status: 'failed',
      categoryId: category.id,
      categoryName: category.name,
      conversationId: job.conversationId,
      errorCode: 'DAILY_TRAFFIC_LIMIT',
      errorMessage: '已达到每日下载流量上限',
      durationMs: Date.now() - startedAt
    })
    return
  }

  let file = null
  const release = await semaphore.acquire()
  try {
    file = await downloadForCategory(category)
  } catch (error) {
    const described = describeError(error)
    consecutiveApiFailures += 1
    if (consecutiveApiFailures >= 2) {
      notify('视频接口连续失败', described.message, 'error', 'video-bot:api-failure')
    }
    await addRecord({
      kind: 'auto',
      status: 'failed',
      categoryId: category.id,
      categoryName: category.name,
      conversationId: job.conversationId,
      errorCode: described.code,
      errorMessage: described.message,
      durationMs: Date.now() - startedAt
    })
    return
  } finally {
    release()
  }

  consecutiveApiFailures = 0
  rateState = addTraffic(rateState, file.bytes, Date.now())
  void persist(RATE_KEY, rateState)
  void cleanupCacheIfDue()

  const fresh = await loadConfig(true)
  const delivery = decideDelivery({ category, config: fresh })
  if (delivery.mode === 'pending') {
    const entry = makePendingEntry(job, file)
    pending = [entry, ...pending].slice(0, MAX_PENDING)
    await savePending()
    await addRecord({
      kind: 'auto',
      status: 'pending',
      categoryId: category.id,
      categoryName: category.name,
      conversationId: job.conversationId,
      bytes: file.bytes,
      durationMs: Date.now() - startedAt
    })
    notify(
      '有视频等待确认',
      `「${category.name}」已下载，到运行记录确认后发送`,
      'info',
      `video-bot:pending:${entry.id}`
    )
    return
  }

  const outcome = await sendVideo({
    to: job.conversationId,
    filePath: file.path,
    dedupeKey: entryDedupeKey(job),
    routeClaimToken: job.routeClaimToken
  })
  // 能力或授权不满足时不能把视频丢掉：转成待确认，用户在能力恢复后手动发送。
  const needsManual = !outcome.ok && shouldDeferAfterSendFailure(outcome.code)
  let entry = null
  if (needsManual) {
    entry = makePendingEntry(job, file)
    pending = [entry, ...pending].slice(0, MAX_PENDING)
    await savePending()
  }
  await addRecord({
    kind: 'auto',
    status: needsManual ? 'pending' : outcome.status,
    categoryId: category.id,
    categoryName: category.name,
    conversationId: job.conversationId,
    bytes: file.bytes,
    errorCode: outcome.ok || needsManual ? '' : outcome.code,
    errorMessage: outcome.ok || needsManual ? '' : outcome.message,
    durationMs: Date.now() - startedAt
  })
  if (needsManual && entry) {
    notify(
      '视频等待手动发送',
      `「${category.name}」未能自动发送：${outcome.message}`,
      'warning',
      `video-bot:pending:${entry.id}`
    )
  } else if (!outcome.ok) {
    notify('视频发送失败', outcome.message, 'error', `video-bot:send-failure:${job.eventId || job.id}`)
  }
}

function entryDedupeKey(job) {
  return `video-bot:auto:${job.eventId || job.id}`
}

async function runTestFetch(jobId, category) {
  const job = testJobs.get(jobId)
  if (!job) return
  job.status = 'running'
  const startedAt = Date.now()
  const traffic = checkTrafficBeforeBytes()
  if (!traffic.ok) {
    job.status = 'failed'
    job.error = { code: 'DAILY_TRAFFIC_LIMIT', message: '已达到每日下载流量上限' }
    return
  }
  const release = await semaphore.acquire()
  try {
    const file = await downloadForCategory(category)
    rateState = addTraffic(rateState, file.bytes, Date.now())
    void persist(RATE_KEY, rateState)
    job.status = 'done'
    job.result = {
      path: file.path,
      bytes: file.bytes,
      mime: file.mime,
      sha256: file.sha256,
      mode: file.mode,
      redirects: file.redirects,
      elapsedMs: Date.now() - startedAt
    }
    await addRecord({
      kind: 'test',
      status: 'fetched',
      categoryId: category.id,
      categoryName: category.name,
      bytes: file.bytes,
      durationMs: Date.now() - startedAt
    })
    void cleanupCacheIfDue()
  } catch (error) {
    const described = describeError(error)
    job.status = 'failed'
    job.error = described
    consecutiveApiFailures += 1
    await addRecord({
      kind: 'test',
      status: 'failed',
      categoryId: category.id,
      categoryName: category.name,
      errorCode: described.code,
      errorMessage: described.message,
      durationMs: Date.now() - startedAt
    })
  } finally {
    release()
  }
}

async function confirmPending(params) {
  const id = String((params && params.id) || '').trim()
  const entry = pending.find((item) => item.id === id) || null
  if (!entry) return { ok: false, reason: '这条待确认记录不存在或已处理' }
  if (params.confirm !== true) return { ok: false, reason: '需要二次确认后才能发送' }
  const target = resolvePendingTarget(entry)
  if (!target.ok) return { ok: false, reason: target.reason }
  const outcome = await sendVideo({
    to: target.to,
    filePath: entry.path,
    dedupeKey: entry.dedupeKey
  })
  const startedAt = Date.now()
  await addRecord({
    kind: 'manual',
    status: outcome.status,
    categoryId: entry.categoryId,
    categoryName: entry.categoryName,
    conversationId: target.to,
    bytes: entry.bytes,
    errorCode: outcome.ok ? '' : outcome.code,
    errorMessage: outcome.ok ? '' : outcome.message,
    durationMs: Date.now() - startedAt
  })
  if (outcome.ok) {
    pending = pending.filter((item) => item.id !== id)
    await savePending()
  } else {
    notify('视频发送失败', outcome.message, 'error', `video-bot:send-failure:${entry.id}`)
  }
  return { ok: outcome.ok, status: outcome.status, reason: outcome.ok ? '' : outcome.message }
}

function sanitizeConfigForPage(config) {
  return configSnapshot(config)
}

async function respondConfig() {
  const config = await loadConfig(true)
  let capabilities = null
  try {
    capabilities = await tm.capabilities.get()
  } catch {
    capabilities = null
  }
  return {
    config: sanitizeConfigForPage(config),
    issues: collectConfigIssues(config),
    capabilities: capabilities
      ? {
          permissions: capabilities.permissions || [],
          send: capabilities.send || null,
          platform: capabilities.platform || ''
        }
      : null,
    selfKnown: Boolean(selfWxid),
    pendingCount: pending.length,
    queueSize: queue.size(),
    builtinCategoryIds: BUILTIN_CATEGORIES.map((category) => category.id)
  }
}

async function registerPageMethods() {
  const onPage = (method, handler) =>
    tm.page.onRequest(method, async (params) => {
      await stateReady
      return handler(params)
    })

  onPage('config.get', () => respondConfig())

  onPage('config.save', async (params) => {
    const draft = normalizeConfig(params && params.config)
    const draftIssues = collectConfigIssues({ ...draft, enabled: true, groups: ['x@chatroom'] })
    const templateIssue = draftIssues.find(
      (issue) => issue.includes('地址模板') || issue.includes('{msg}')
    )
    if (templateIssue) {
      return { ok: false, errors: [templateIssue], config: sanitizeConfigForPage(draft) }
    }
    const saved = await saveConfig(draft)
    return { ok: true, errors: [], config: sanitizeConfigForPage(saved), issues: collectConfigIssues(saved) }
  })

  onPage('test.connectivity', async (params) => {
    const config = await loadConfig(true)
    const category = keywordCategory(config, params)
    if (!category) return { ok: false, code: 'NO_KEYWORD', message: '请填写测试关键词' }
    let endpoint = null
    try {
      endpoint = resolveEndpoint({ category, config })
    } catch (error) {
      return { ok: false, code: String(error.code || 'PROVIDER_NOT_CONFIGURED'), message: error.message }
    }
    try {
      const result = await downloader.probe(endpoint.url, { timeoutMs: 20_000, maxBytes: 262_144 })
      return {
        ok: true,
        source: endpoint.source,
        apiParam: category.apiParam,
        endpointHost: new URL(endpoint.url).host,
        ...result
      }
    } catch (error) {
      const described = describeError(error)
      return { ok: false, code: described.code, message: described.message }
    }
  })

  onPage('test.fetchVideo', async (params) => {
    const config = await loadConfig(true)
    const category = keywordCategory(config, params)
    if (!category) return { ok: false, code: 'NO_KEYWORD', message: '请填写测试关键词' }
    const jobId = `fetch-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
    testJobs.set(jobId, { id: jobId, status: 'queued', startedAt: Date.now(), result: null, error: null })
    if (testJobs.size > MAX_TEST_JOBS) {
      const oldest = testJobs.keys().next()
      if (!oldest.done) testJobs.delete(oldest.value)
    }
    void runTestFetch(jobId, category)
    return { ok: true, jobId }
  })

  onPage('test.job', (params) => {
    const job = testJobs.get(String((params && params.jobId) || '')) || null
    if (!job) return { ok: false, message: '任务不存在或已过期' }
    return { ok: true, job }
  })

  // 测试发送走真实链路：取片 → 能力/限流校验 → 发给用户选定的目标。
  onPage('test.send', async (params) => {
    const config = await loadConfig(true)
    const keyword = String((params && params.keyword) || '').trim()
    const resolved = keyword ? resolveCommand(`${keyword}视频`, config) : null
    const category = resolved ? resolved.category : pickCategory(config, params && params.categoryId)
    const target = resolveTestTarget({
      kind: String((params && params.kind) || ''),
      groupId: params && params.groupId,
      groupName: params && params.groupName,
      selfWxid,
      config
    })
    if (!target.ok) return { ok: false, reason: target.reason }
    if (!category) return { ok: false, reason: '请先填写测试关键词或选择一个分类' }
    if (params.confirm !== true) return { ok: false, reason: '需要二次确认后才能发送' }
    const at = Date.now()
    const traffic = checkTrafficBeforeBytes()
    if (!traffic.ok) {
      await addRecord({ kind: 'test', status: 'failed', categoryId: category.id, categoryName: category.name, conversationId: target.to, errorCode: 'DAILY_TRAFFIC_LIMIT', errorMessage: '已达到每日下载流量上限', durationMs: 0 })
      return { ok: false, reason: '已达到每日下载流量上限' }
    }
    let file = null
    const release = await semaphore.acquire()
    try {
      file = await downloadForCategory(category)
    } catch (error) {
      const described = describeError(error)
      await addRecord({ kind: 'test', status: 'failed', categoryId: category.id, categoryName: category.name, conversationId: target.to, errorCode: described.code, errorMessage: described.message, durationMs: Date.now() - at })
      return { ok: false, reason: `获取视频失败：${described.message}`, code: described.code }
    } finally {
      release()
    }
    rateState = addTraffic(rateState, file.bytes, Date.now())
    void persist(RATE_KEY, rateState)
    const outcome = await sendVideo({ to: target.to, filePath: file.path, dedupeKey: `video-bot:test:${at}` })
    await addRecord({
      kind: 'test',
      status: outcome.ok ? 'sent' : outcome.status === 'uncertain' ? 'uncertain' : 'failed',
      categoryId: category.id,
      categoryName: category.name,
      conversationId: target.to,
      bytes: file.bytes,
      durationMs: Date.now() - at,
      errorCode: outcome.code || '',
      errorMessage: outcome.message || ''
    })
    return {
      ok: outcome.ok,
      sent: outcome.ok,
      status: outcome.status || (outcome.ok ? 'sent' : 'failed'),
      targetLabel: target.label,
      targetId: target.to,
      bytes: file.bytes,
      at,
      message: outcome.ok ? `已发送到${target.label}` : outcome.message || '发送失败'
    }
  })

  onPage('pending.list', () => ({
    ok: true,
    items: pending.map((entry) => ({
      id: entry.id,
      conversationId: entry.conversationId,
      categoryName: entry.categoryName,
      bytes: entry.bytes,
      mime: entry.mime,
      createdAt: entry.createdAt
    }))
  }))

  onPage('pending.confirm', (params) => confirmPending(params || {}))

  onPage('pending.discard', async (params) => {
    const id = String((params && params.id) || '').trim()
    const entry = pending.find((item) => item.id === id) || null
    if (!entry) return { ok: false, reason: '这条待确认记录不存在' }
    pending = pending.filter((item) => item.id !== id)
    await savePending()
    await addRecord({
      kind: 'manual',
      status: 'discarded',
      categoryId: entry.categoryId,
      categoryName: entry.categoryName,
      conversationId: entry.conversationId,
      bytes: entry.bytes,
      durationMs: 0
    })
    return { ok: true }
  })

  onPage('records.list', (params) =>
    pageRecords(records, {
      page: params && params.page,
      pageSize: params && params.pageSize,
      kind: params && params.kind,
      status: params && params.status
    })
  )

  onPage('records.clear', async () => {
    const cleared = records.length
    records = []
    await saveRecords()
    return { ok: true, cleared }
  })

  onPage('cache.clean', async () => {
    const result = await cleanupCacheIfDue(true)
    return { ok: true, ...(result || { removed: 0, freedBytes: 0 }) }
  })

  onPage('diagnostics.get', async () => {
    const config = await loadConfig(true)
    return {
      ok: true,
      queue: { size: queue.size(), active: queue.activeCount(), pending: queue.pendingCount() },
      rate: { ...rateState },
      ledgerSize: ledger.size(),
      selfKnown: Boolean(selfWxid),
      limits: { ...config.limits },
      maxBytes: MAX_BYTES,
      pendingCount: pending.length,
      recordCount: records.length,
      builtinCount: cloneBuiltins().length
    }
  })

  onPage('theme.get', async () => {
    const theme = await readStorage(THEME_KEY, 'system')
    return { theme: theme === 'light' || theme === 'dark' ? theme : 'system' }
  })

  onPage('theme.set', async (params) => {
    const theme = String((params && params.theme) || 'system')
    const next = theme === 'light' || theme === 'dark' ? theme : 'system'
    await persist(THEME_KEY, next)
    return { theme: next }
  })
}

function installQueue() {
  queue = createJobQueue({
    concurrency: 3,
    limit: 50,
    worker: (job) => runJob(job),
    onError: (error, job) => {
      safeLog('warn', `任务失败：${describeError(error).code}`)
      void addRecord({
        kind: 'auto',
        status: 'failed',
        categoryId: job && job.category ? job.category.id : '',
        categoryName: job && job.category ? job.category.name : '',
        conversationId: job ? job.conversationId : '',
        errorCode: describeError(error).code,
        errorMessage: describeError(error).message,
        durationMs: 0
      })
    }
  })
  semaphore = createSemaphore(() => (configCache ? configCache.limits.downloadConcurrency : 2))
}

async function initializeState() {
  const storedConfig = await readStorage(CONFIG_KEY, null)
  await loadConfig(true)
  if (!storedConfig) await saveConfig(configCache)
  rateState = normalizeRateState(await readStorage(RATE_KEY, null), Date.now())
  records = normalizeRecords(await readStorage(RECORDS_KEY, []))
  const storedPending = await readStorage(PENDING_KEY, [])
  pending = Array.isArray(storedPending)
    ? storedPending
        .filter(
          (entry) =>
            entry &&
            entry.id &&
            entry.conversationId &&
            entry.path &&
            fs.existsSync(String(entry.path))
        )
        .slice(0, MAX_PENDING)
    : []
  const storedSelf = await readStorage(SELF_KEY, null)
  selfWxid = normalizeSelfWxid(storedSelf && storedSelf.wxid)
  await cleanupCacheIfDue(true)
}

async function activate(api) {
  tm = api
  installQueue()
  ledger = createLedger({ file: path.join(tm.extension.dataDir, 'ledger', 'seen.jsonl') })
  try {
    ledger.load()
  } catch (error) {
    safeLog('warn', `台账加载失败：${describeError(error).code}`)
  }
  downloader = createDownloader({ cacheDir: path.join(tm.extension.dataDir, 'cache') })

  await registerPageMethods()

  // 两条订阅路径必须同时注册：路由开启时宿主只把认领到的消息交给 handle，
  // 关闭时则退回广播、只有 events.on 会收到消息。互斥由宿主保证，不会重复处理。
  if (tm.routing && typeof tm.routing.registerHandler === 'function') {
    tm.routing.registerHandler({
      id: 'video-keyword',
      match: (event) => matchEvent(event),
      handle: (event, context) => handleEvent(event, context)
    })
  }
  tm.events.on('message.received', (event) => {
    void handleEvent(event)
  })

  // 必须让 activator 先返回：宿主在那之后才允许 tm.storage 调用。
  const bootTimer = setTimeout(() => {
    initializeState()
      .catch((error) => safeLog('warn', `初始化失败：${describeError(error).code}`))
      .finally(() => resolveStateReady())
  }, 0)
  if (bootTimer.unref) bootTimer.unref()

  const timer = setInterval(() => void cleanupCacheIfDue(), CACHE_CLEAN_INTERVAL_MS)
  if (timer.unref) timer.unref()
  tm.log.info('趣味视频机器人已加载')
}

module.exports = activate
