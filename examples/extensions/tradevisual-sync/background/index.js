/**
 * trade-visual 微信消息同步 —— 后台入口。
 *
 * 两个互相独立的模块，各自有配置、Token、断点和调度：
 * - 群消息同步（`lib/sync-engine.js`）：选定群聊 → `/api/wechat/messages`（KB 归档）；
 * - 盯盘转发（`lib/watch-relay.js`）：别人发来的私聊 → `/api/wechat-watch/inbound`（盯盘指令）。
 * 一般 A 机器只开前者，Bot B 那台机器只开后者。
 *
 * 这里只做编排：定时调度、新消息提前触发、配置页请求。
 * 本扩展只读消息、只往用户配置的 trade-visual 地址推送，不发送任何微信消息。
 */

const { normalizeConfig, normalizeEndpoint, isRunnable } = require('../lib/config.js')
const { createIngestClient, WATCH_PATHS } = require('../lib/client.js')
const { createSyncEngine, TOKEN_KEY } = require('../lib/sync-engine.js')
const { normalizeWatchConfig, isWatchRunnable } = require('../lib/watch-config.js')
const { createWatchRelay, resolveFriendName, WATCH_TOKEN_KEY } = require('../lib/watch-relay.js')

const CONFIG_KEY = 'config'
const WATCH_CONFIG_KEY = 'watchConfig'
const CONFIG_TTL_MS = 2000
/** 新消息到达后等几秒再同步，把一阵连发的消息攒成一批。 */
const EVENT_DEBOUNCE_MS = 3000
const MAX_BACKOFF_MS = 15 * 60 * 1000
const MAX_TOKEN_LENGTH = 512

let tm = null
let engine = null
let cachedConfig = null
let cachedAt = 0
let timer = null
let nextRunAt = 0
let lastResult = null

let relay = null
let watchTimer = null
let watchNextRunAt = 0
let watchLastResult = null

async function loadConfig(force = false) {
  if (!force && cachedConfig && Date.now() - cachedAt < CONFIG_TTL_MS) return cachedConfig
  try {
    cachedConfig = normalizeConfig(await tm.storage.get(CONFIG_KEY))
  } catch (error) {
    tm.log.warn(`读取配置失败，按未启用处理：${describeError(error)}`)
    cachedConfig = normalizeConfig(null)
  }
  cachedAt = Date.now()
  return cachedConfig
}

async function loadWatchConfig() {
  try {
    return normalizeWatchConfig(await tm.storage.get(WATCH_CONFIG_KEY))
  } catch (error) {
    tm.log.warn(`读取盯盘转发配置失败，按未启用处理：${describeError(error)}`)
    return normalizeWatchConfig(null)
  }
}

function describeError(error) {
  return error && error.message ? error.message : String(error)
}

function schedule(delayMs) {
  if (timer) clearTimeout(timer)
  nextRunAt = Date.now() + delayMs
  timer = setTimeout(() => void tick(), delayMs)
  // 宿主 IPC 通道本身会让进程常驻；unref 只是不让定时器单独拖住进程退出。
  if (timer && typeof timer.unref === 'function') timer.unref()
}

async function tick() {
  timer = null
  const config = await loadConfig(true)
  const interval = config.intervalSeconds * 1000
  if (!isRunnable(config)) {
    schedule(interval)
    return
  }
  try {
    lastResult = await engine.runOnce()
  } catch (error) {
    lastResult = { ok: false, error: describeError(error), retryable: true }
  }
  if (lastResult.ok) {
    schedule(interval)
    return
  }
  const { failures } = await engine.getState()
  // 鉴权/请求格式错误不会自己好：按最长间隔慢慢试，等用户改配置后立即重排。
  const backoff =
    lastResult.retryable === false ? MAX_BACKOFF_MS : interval * 2 ** Math.min(failures, 6)
  schedule(Math.min(MAX_BACKOFF_MS, backoff))
}

function scheduleWatch(delayMs) {
  if (watchTimer) clearTimeout(watchTimer)
  watchNextRunAt = Date.now() + delayMs
  watchTimer = setTimeout(() => void watchTick(), delayMs)
  if (watchTimer && typeof watchTimer.unref === 'function') watchTimer.unref()
}

async function watchTick() {
  watchTimer = null
  const config = await loadWatchConfig()
  const interval = config.intervalSeconds * 1000
  if (!isWatchRunnable(config)) {
    scheduleWatch(interval)
    return
  }
  try {
    watchLastResult = await relay.runOnce()
  } catch (error) {
    watchLastResult = { ok: false, error: describeError(error), retryable: true }
  }
  if (watchLastResult.ok) {
    // 同步期间又有新私聊：不等整个间隔，按事件节奏再跑一轮。
    scheduleWatch(relay.hasPending() ? EVENT_DEBOUNCE_MS : interval)
    return
  }
  const { failures } = await relay.getState()
  const backoff =
    watchLastResult.retryable === false
      ? MAX_BACKOFF_MS
      : Math.min(interval, 30_000) * 2 ** Math.min(failures, 6)
  scheduleWatch(Math.min(MAX_BACKOFF_MS, backoff))
}

async function onWatchMessage(event) {
  try {
    const config = await loadWatchConfig()
    if (!isWatchRunnable(config)) return
    if (!(await relay.noteMessage(event))) return
    if (watchLastResult && !watchLastResult.ok) return
    if (!watchTimer || watchNextRunAt - Date.now() > EVENT_DEBOUNCE_MS) {
      scheduleWatch(EVENT_DEBOUNCE_MS)
    }
  } catch (error) {
    tm.log.warn(`处理私聊事件失败：${describeError(error)}`)
  }
}

async function onMessage(event) {
  try {
    if (!event || event.simulated) return
    const config = await loadConfig()
    if (!isRunnable(config)) return
    if (!config.groups.some((group) => group.id === event.conversationId)) return
    // 失败退避期间不被新消息打断，避免故障时每条消息都去撞一次入库接口。
    if (lastResult && !lastResult.ok) return
    if (!timer || nextRunAt - Date.now() > EVENT_DEBOUNCE_MS) schedule(EVENT_DEBOUNCE_MS)
  } catch (error) {
    tm.log.warn(`处理新消息事件失败：${describeError(error)}`)
  }
}

async function resolveToken(params) {
  if (typeof params.token === 'string' && params.token.trim()) return params.token.trim()
  return tm.secrets.get(TOKEN_KEY).catch(() => null)
}

function registerPageHandlers() {
  tm.page.onRequest('config.get', async () => {
    const config = await loadConfig(true)
    const hasToken = await tm.secrets.has(TOKEN_KEY).catch(() => false)
    return { config, hasToken }
  })

  tm.page.onRequest('config.save', async (params) => {
    const config = normalizeConfig(params && params.config)
    await tm.storage.set(CONFIG_KEY, config)
    // token 只在显式传入时变更：undefined 保留原值，空字符串表示清除。
    if (params && typeof params.token === 'string') {
      const token = params.token.trim()
      if (token.length > MAX_TOKEN_LENGTH) throw new Error('Token 过长')
      if (token) await tm.secrets.set(TOKEN_KEY, token)
      else await tm.secrets.delete(TOKEN_KEY)
    }
    cachedConfig = config
    cachedAt = Date.now()
    lastResult = null
    schedule(isRunnable(config) ? 500 : config.intervalSeconds * 1000)
    tm.log.info(`配置已保存：${config.enabled ? '启用' : '停用'}，${config.groups.length} 个群`)
    return { config }
  })

  tm.page.onRequest('connection.test', async (params) => {
    const config = await loadConfig(true)
    const endpoint = normalizeEndpoint((params && params.endpoint) || config.endpoint)
    if (!endpoint) return { ok: false, error: '地址无效：需要 http(s):// 开头' }
    try {
      const client = createIngestClient({ endpoint, token: await resolveToken(params || {}) })
      const status = await client.status()
      return { ok: true, endpoint, totalMessages: status && status.total_messages }
    } catch (error) {
      return { ok: false, endpoint, error: describeError(error), code: error.code || null }
    }
  })

  tm.page.onRequest('status.get', async () => {
    const config = await loadConfig()
    const state = await engine.getState()
    return {
      runnable: isRunnable(config),
      running: engine.isRunning(),
      nextRunAt: timer ? nextRunAt : 0,
      lastResult,
      state,
      groups: config.groups
    }
  })

  tm.page.onRequest('sync.now', async () => {
    const config = await loadConfig(true)
    if (!isRunnable(config)) return { started: false, reason: '请先启用并填写地址、选择群聊' }
    lastResult = null
    schedule(0)
    return { started: true }
  })

  tm.page.onRequest('checkpoint.reset', async (params) => {
    const groupId = String((params && params.groupId) || '').trim()
    if (!groupId) throw new Error('缺少 groupId')
    await engine.resetCheckpoint(groupId)
    return { reset: true }
  })
}

function registerWatchPageHandlers() {
  tm.page.onRequest('watch.config.get', async () => {
    const config = await loadWatchConfig()
    const hasToken = await tm.secrets.has(WATCH_TOKEN_KEY).catch(() => false)
    return { config, hasToken }
  })

  tm.page.onRequest('watch.config.save', async (params) => {
    const previous = await loadWatchConfig()
    const config = normalizeWatchConfig(params && params.config)
    if (params && typeof params.token === 'string') {
      const token = params.token.trim()
      if (token.length > MAX_TOKEN_LENGTH) throw new Error('Token 过长')
      if (token) await tm.secrets.set(WATCH_TOKEN_KEY, token)
      else await tm.secrets.delete(WATCH_TOKEN_KEY)
    }
    await tm.storage.set(WATCH_CONFIG_KEY, config)
    if (config.enabled && !previous.enabled) await relay.markEnabled()
    watchLastResult = null
    scheduleWatch(isWatchRunnable(config) ? 500 : config.intervalSeconds * 1000)
    tm.log.info(`盯盘转发配置已保存：${config.enabled ? '启用' : '停用'}`)
    return { config }
  })

  tm.page.onRequest('watch.connection.test', async (params) => {
    const config = await loadWatchConfig()
    const endpoint = normalizeEndpoint((params && params.endpoint) || config.endpoint)
    if (!endpoint) return { ok: false, error: '地址无效：需要 http(s):// 开头' }
    const token =
      typeof (params && params.token) === 'string' && params.token.trim()
        ? params.token.trim()
        : await tm.secrets.get(WATCH_TOKEN_KEY).catch(() => null)
    try {
      const client = createIngestClient({ endpoint, token, ...WATCH_PATHS })
      const status = await client.status()
      return {
        ok: true,
        endpoint,
        pending: status && status.pending,
        total: status && status.total
      }
    } catch (error) {
      return { ok: false, endpoint, error: describeError(error), code: error.code || null }
    }
  })

  tm.page.onRequest('watch.status.get', async () => {
    const config = await loadWatchConfig()
    const state = await relay.getState()
    const contacts = Object.entries(state.contacts)
      .map(([id, contact]) => ({
        id,
        ...contact,
        friendName: resolveFriendName(config, id, contact, null),
        overridden: Boolean(config.nameOverrides[id])
      }))
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
    return {
      runnable: isWatchRunnable(config),
      running: relay.isRunning(),
      nextRunAt: watchTimer ? watchNextRunAt : 0,
      lastResult: watchLastResult,
      since: state.since,
      lastSuccessAt: state.lastSuccessAt,
      lastError: state.lastError,
      contacts
    }
  })

  tm.page.onRequest('watch.sync.now', async () => {
    const config = await loadWatchConfig()
    if (!isWatchRunnable(config)) return { started: false, reason: '请先启用并填写地址' }
    watchLastResult = null
    scheduleWatch(0)
    return { started: true }
  })
}

module.exports = function activate(api) {
  tm = api
  engine = createSyncEngine({ tm, loadConfig: () => loadConfig(true) })
  relay = createWatchRelay({ tm, loadConfig: loadWatchConfig })
  registerPageHandlers()
  registerWatchPageHandlers()
  tm.events.on('message.received', (event) =>
    Promise.all([onMessage(event), onWatchMessage(event)])
  )
  // 启动后稍等宿主数据库就绪再跑第一轮；之后按配置间隔轮询。
  schedule(5000)
  scheduleWatch(5000)
  tm.log.info('trade-visual 同步扩展已加载')
}
