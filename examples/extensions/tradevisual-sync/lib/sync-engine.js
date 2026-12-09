/**
 * 断点驱动的同步引擎。
 *
 * 只有一条数据通路：按群用 `tm.messages.query` 从断点往后升序拉取 → 映射 → 批量入库 →
 * 入库成功才推进断点。实时事件只负责「提前触发一次同步」，不直接推送，因此：
 *
 * - TraceMemo 重启、网络中断、trade-visual 宕机期间的消息，恢复后从断点补齐，不会丢；
 * - 不需要本地发件箱：断点之后的消息永远可以从微信库重新读出来；
 * - 重复由两层兜住：内存里记住重叠窗口内已发送的指纹；服务端按 id / fingerprint 幂等。
 *
 * 每次查询都从「断点 − 重叠窗口」开始，覆盖微信写库稍有延迟、同一秒多条消息等边界。
 */

const { toIngestRecord, buildPayload, fingerprintOf } = require('./mapper.js')
const { createIngestClient } = require('./client.js')
const { isRunnable } = require('./config.js')

const DAY_MS = 24 * 60 * 60 * 1000
/** 宿主单次查询最多 35 天，这里留余量按 30 天切窗。 */
const WINDOW_MS = 30 * DAY_MS
const QUERY_LIMIT = 500
const OVERLAP_MS = 5 * 60 * 1000
const STATE_KEY = 'state'
const TOKEN_KEY = 'ingestToken'

function emptyState() {
  return {
    checkpoints: {},
    groups: {},
    lastRunAt: 0,
    lastSuccessAt: 0,
    lastError: null,
    failures: 0
  }
}

function normalizeState(raw) {
  const base = emptyState()
  if (!raw || typeof raw !== 'object') return base
  if (raw.checkpoints && typeof raw.checkpoints === 'object') {
    for (const [id, value] of Object.entries(raw.checkpoints)) {
      const n = Number(value)
      if (Number.isFinite(n) && n > 0) base.checkpoints[id] = n
    }
  }
  if (raw.groups && typeof raw.groups === 'object') base.groups = { ...raw.groups }
  base.lastRunAt = Number(raw.lastRunAt) || 0
  base.lastSuccessAt = Number(raw.lastSuccessAt) || 0
  base.lastError = raw.lastError || null
  base.failures = Math.max(0, Number(raw.failures) || 0)
  return base
}

function describeError(error) {
  return error && error.message ? error.message : String(error)
}

function createSyncEngine({
  tm,
  loadConfig,
  fetchImpl = globalThis.fetch,
  now = () => Date.now()
}) {
  let state = null
  let running = null
  /** gid → Map(fingerprint → timestamp)：重叠窗口里已确认入库的消息，避免每轮重发。 */
  const recentlySent = new Map()

  async function loadState() {
    if (!state) state = normalizeState(await tm.storage.get(STATE_KEY))
    return state
  }

  async function saveState() {
    await tm.storage.set(STATE_KEY, state)
  }

  function groupStats(id) {
    if (!state.groups[id]) {
      state.groups[id] = { sent: 0, inserted: 0, skipped: 0, lastSyncAt: 0, lastError: null }
    }
    return state.groups[id]
  }

  function rememberSent(groupId, records, messages) {
    let seen = recentlySent.get(groupId)
    if (!seen) {
      seen = new Map()
      recentlySent.set(groupId, seen)
    }
    messages.forEach((message, index) => seen.set(records[index].fingerprint, message.timestamp))
  }

  function pruneSent(groupId, checkpoint) {
    const seen = recentlySent.get(groupId)
    if (!seen) return
    const floor = checkpoint - OVERLAP_MS * 2
    for (const [fp, ts] of seen) if (ts < floor) seen.delete(fp)
  }

  async function enrich(message, config) {
    try {
      if (config.ocrImages && message.type === 'image' && message.messageRef) {
        const result = await tm.media.ocrImage({ messageRef: message.messageRef })
        if (result && result.text) return { label: 'OCR', text: result.text }
      }
      if (config.transcribeVoice && message.type === 'voice' && message.messageRef) {
        const result = await tm.media.transcribeVoice({
          messageRef: message.messageRef,
          waitMs: 20_000
        })
        if (result && result.state === 'transcribed' && result.transcript) {
          return { label: '转写', text: result.transcript }
        }
      }
    } catch (error) {
      // 识别失败只影响正文丰富度，消息本身照常入库（带占位符）。
      tm.log.warn(`媒体识别失败，按占位符入库：${describeError(error)}`)
    }
    return null
  }

  async function flush(group, config, client, messages) {
    if (!messages.length) return
    const records = []
    for (const message of messages) {
      records.push(toIngestRecord(message, group, await enrich(message, config)))
    }
    const result = await client.ingest(buildPayload(records, now()))
    const stats = groupStats(group.id)
    stats.sent += result.received
    stats.inserted += result.inserted
    stats.skipped += result.skipped
    rememberSent(group.id, records, messages)
    // 升序拉取：本批最大时间戳之前的消息都已入库，断点可以推进到这里。
    const maxTs = messages.reduce((max, m) => Math.max(max, Number(m.timestamp) || 0), 0)
    state.checkpoints[group.id] = Math.max(state.checkpoints[group.id] || 0, maxTs)
    await saveState()
  }

  async function syncGroup(group, config, client) {
    const runEnd = now()
    const initial = state.checkpoints[group.id] || runEnd - config.backfillDays * DAY_MS
    let windowStart = Math.max(0, initial - OVERLAP_MS)
    const seen = recentlySent.get(group.id)
    const allowed = new Set(config.types)
    let pending = []

    while (windowStart < runEnd) {
      const windowEnd = Math.min(runEnd, windowStart + WINDOW_MS)
      let cursor
      do {
        const page = await tm.messages.query({
          conversationId: group.id,
          startTime: windowStart,
          endTime: windowEnd,
          limit: QUERY_LIMIT,
          order: 'asc',
          types: config.types,
          ...(cursor ? { cursor } : {})
        })
        for (const message of (page && page.messages) || []) {
          if (!allowed.has(message.type)) continue
          if (seen && seen.has(fingerprintOf(message))) continue
          pending.push(message)
          if (pending.length >= config.batchSize) {
            await flush(group, config, client, pending)
            pending = []
          }
        }
        cursor = page && page.hasMore ? page.nextCursor : undefined
      } while (cursor)
      windowStart = windowEnd
    }
    await flush(group, config, client, pending)

    // 整段扫描完成：即使没有新消息，也把断点推进到本轮查询的结束时间。
    state.checkpoints[group.id] = Math.max(state.checkpoints[group.id] || 0, runEnd)
    pruneSent(group.id, state.checkpoints[group.id])
    const stats = groupStats(group.id)
    stats.lastSyncAt = now()
    stats.lastError = null
  }

  async function run() {
    const config = await loadConfig()
    await loadState()
    if (!isRunnable(config)) return { ok: true, skipped: true }

    state.lastRunAt = now()
    const token = await tm.secrets.get(TOKEN_KEY).catch(() => null)
    let client
    try {
      client = createIngestClient({ endpoint: config.endpoint, token, fetchImpl })
      for (const group of config.groups) {
        try {
          await syncGroup(group, config, client)
        } catch (error) {
          groupStats(group.id).lastError = describeError(error)
          throw error
        }
      }
    } catch (error) {
      // 入库地址、鉴权、数据库未就绪都是全局问题：本轮直接停，交给调度退避。
      state.failures += 1
      state.lastError = { at: now(), message: describeError(error), code: error.code || null }
      await saveState()
      tm.log.error(`同步失败：${describeError(error)}`)
      return { ok: false, error: describeError(error), retryable: error.retryable !== false }
    }
    state.failures = 0
    state.lastError = null
    state.lastSuccessAt = now()
    await saveState()
    return { ok: true }
  }

  return {
    /** 单飞：同步进行中再次触发会复用同一个 Promise。 */
    runOnce() {
      if (!running) running = run().finally(() => (running = null))
      return running
    },
    isRunning: () => Boolean(running),
    async getState() {
      return normalizeState(JSON.parse(JSON.stringify(await loadState())))
    },
    async resetCheckpoint(groupId) {
      await loadState()
      if (running) await running.catch(() => undefined)
      delete state.checkpoints[groupId]
      delete state.groups[groupId]
      recentlySent.delete(groupId)
      await saveState()
    }
  }
}

module.exports = { createSyncEngine, normalizeState, OVERLAP_MS, WINDOW_MS, TOKEN_KEY, STATE_KEY }
