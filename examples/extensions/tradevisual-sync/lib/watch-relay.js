/**
 * 盯盘转发：把微信 B 收到的私聊指令推给 trade-visual 盯盘收件接口。
 *
 * 数据通路与群消息同步一致——按会话从断点升序查询 → 推送 → 成功才推进断点，
 * 所以 TraceMemo 重启、断网、trade-visual 宕机期间的指令恢复后都会补推，不会丢。
 * 区别在于私聊会话不能预先配置，要靠发现：
 *
 * - 实时事件：任意好友发来私聊，就把该会话登记为联系人并标记待同步，约 3 秒后推送；
 * - 兜底轮询：对最近 activeDays 天说过话的联系人定时补扫，覆盖重启期间漏掉的事件。
 *
 * 只推「启用之后」收到的消息（state.since）：开启转发时不会把历史聊天当成新指令重放。
 * 自己发的消息（含 Bot B 的回复）按 isSelf 过滤，不再需要文本规则猜回声。
 */

const { fingerprintOf, toShanghaiIso, SOURCE } = require('./mapper.js')
const { createIngestClient, WATCH_PATHS } = require('./client.js')
const { isWatchRunnable, isWatchConversation } = require('./watch-config.js')

const DAY_MS = 24 * 60 * 60 * 1000
const WINDOW_MS = 30 * DAY_MS
const QUERY_LIMIT = 500
const OVERLAP_MS = 5 * 60 * 1000
const BATCH_SIZE = 100
const MAX_CONTACTS = 300
const WATCH_TYPES = ['text', 'voice']
const WATCH_STATE_KEY = 'watchState'
const WATCH_TOKEN_KEY = 'watchToken'
const VOICE_PLACEHOLDER = '[语音]'
/** 事件先到、微信库还没写入时，最多为这条消息重试这么久，之后交给兜底轮询。 */
const AWAIT_EVENT_MS = 60 * 1000

function emptyState() {
  return { since: 0, contacts: {}, lastRunAt: 0, lastSuccessAt: 0, lastError: null, failures: 0 }
}

function emptyContact() {
  return {
    name: '',
    checkpoint: 0,
    lastSeenAt: 0,
    sent: 0,
    inserted: 0,
    skipped: 0,
    lastSyncAt: 0,
    lastError: null
  }
}

function normalizeWatchState(raw) {
  const base = emptyState()
  if (!raw || typeof raw !== 'object') return base
  base.since = Number(raw.since) || 0
  if (raw.contacts && typeof raw.contacts === 'object') {
    for (const [id, value] of Object.entries(raw.contacts)) {
      if (!isWatchConversation(id) || !value || typeof value !== 'object') continue
      base.contacts[id] = { ...emptyContact(), ...value }
    }
  }
  base.lastRunAt = Number(raw.lastRunAt) || 0
  base.lastSuccessAt = Number(raw.lastSuccessAt) || 0
  base.lastError = raw.lastError || null
  base.failures = Math.max(0, Number(raw.failures) || 0)
  return base
}

function describeError(error) {
  return error && error.message ? error.message : String(error)
}

/** trade-visual 用这个名字建任务、回复、推告警，所以手工映射优先于微信库里的名字。 */
function resolveFriendName(config, contactId, contact, message) {
  return (
    config.nameOverrides[contactId] ||
    (message && message.senderName) ||
    (contact && contact.name) ||
    contactId
  )
}

function createWatchRelay({
  tm,
  loadConfig,
  fetchImpl = globalThis.fetch,
  now = () => Date.now()
}) {
  let state = null
  let running = null
  /** 有新消息、等待同步的联系人：contactId → 事件里最新一条消息的时间戳。 */
  const dirty = new Map()
  /** contactId → Map(fingerprint → timestamp)：重叠窗口内已推送的消息。 */
  const recentlySent = new Map()

  async function loadState() {
    if (!state) state = normalizeWatchState(await tm.storage.get(WATCH_STATE_KEY))
    return state
  }

  async function saveState() {
    await tm.storage.set(WATCH_STATE_KEY, state)
  }

  function contactOf(id) {
    if (!state.contacts[id]) state.contacts[id] = emptyContact()
    return state.contacts[id]
  }

  /** 联系人数量封顶：淘汰最久没说话的，防止 storage 无限增长。 */
  function evictContacts() {
    const ids = Object.keys(state.contacts)
    if (ids.length <= MAX_CONTACTS) return
    ids
      .sort((a, b) => state.contacts[a].lastSeenAt - state.contacts[b].lastSeenAt)
      .slice(0, ids.length - MAX_CONTACTS)
      .forEach((id) => {
        delete state.contacts[id]
        recentlySent.delete(id)
        dirty.delete(id)
      })
  }

  async function transcribe(message, config) {
    if (!config.transcribeVoice || !message.messageRef) return ''
    try {
      const result = await tm.media.transcribeVoice({
        messageRef: message.messageRef,
        waitMs: 20_000
      })
      if (result && result.state === 'transcribed' && result.transcript) {
        return String(result.transcript).trim()
      }
      tm.log.warn(`语音未能转写（${(result && result.state) || '无结果'}），按占位推送`)
    } catch (error) {
      tm.log.warn(`语音转写失败，按占位推送：${describeError(error)}`)
    }
    return ''
  }

  async function toRecord(message, contactId, contact, config) {
    let content = typeof message.text === 'string' ? message.text.trim() : ''
    if (message.type === 'voice') content = (await transcribe(message, config)) || VOICE_PLACEHOLDER
    if (!content) return null
    return {
      fingerprint: fingerprintOf(message),
      wx_friend: resolveFriendName(config, contactId, contact, message),
      wx_id: contactId,
      content,
      content_type: message.type,
      timestamp: toShanghaiIso(message.timestamp)
    }
  }

  async function flush(contactId, config, client, messages) {
    if (!messages.length) return
    const contact = contactOf(contactId)
    const records = []
    const delivered = []
    for (const message of messages) {
      const record = await toRecord(message, contactId, contact, config)
      if (!record) continue
      records.push(record)
      delivered.push(message)
    }
    if (records.length) {
      const result = await client.ingest({
        source: SOURCE,
        count: records.length,
        messages: records
      })
      contact.sent += result.received
      contact.inserted += result.inserted
      contact.skipped += result.skipped
      let seen = recentlySent.get(contactId)
      if (!seen) recentlySent.set(contactId, (seen = new Map()))
      delivered.forEach((m, i) => seen.set(records[i].fingerprint, m.timestamp))
    }
    for (const message of messages) {
      if (message.senderName) contact.name = message.senderName
    }
    const maxTs = messages.reduce((max, m) => Math.max(max, Number(m.timestamp) || 0), 0)
    contact.checkpoint = Math.max(contact.checkpoint, maxTs)
    contact.lastSeenAt = Math.max(contact.lastSeenAt, maxTs)
    await saveState()
  }

  async function syncContact(contactId, config, client) {
    const contact = contactOf(contactId)
    const runEnd = now()
    const floor = state.since
    let windowStart = Math.max(0, Math.max(floor, contact.checkpoint || floor) - OVERLAP_MS)
    const seen = recentlySent.get(contactId)
    let pending = []
    let newestTs = 0

    while (windowStart < runEnd) {
      const windowEnd = Math.min(runEnd, windowStart + WINDOW_MS)
      let cursor
      do {
        const page = await tm.messages.query({
          conversationId: contactId,
          startTime: windowStart,
          endTime: windowEnd,
          limit: QUERY_LIMIT,
          order: 'asc',
          types: WATCH_TYPES,
          ...(cursor ? { cursor } : {})
        })
        for (const message of (page && page.messages) || []) {
          newestTs = Math.max(newestTs, Number(message.timestamp) || 0)
          if (message.isSelf) continue
          if (!WATCH_TYPES.includes(message.type)) continue
          if (Number(message.timestamp) < floor) continue
          if (seen && seen.has(fingerprintOf(message))) continue
          pending.push(message)
          if (pending.length >= BATCH_SIZE) {
            await flush(contactId, config, client, pending)
            pending = []
          }
        }
        cursor = page && page.hasMore ? page.nextCursor : undefined
      } while (cursor)
      windowStart = windowEnd
    }
    await flush(contactId, config, client, pending)

    contact.checkpoint = Math.max(contact.checkpoint, runEnd)
    if (seen) {
      const cutoff = contact.checkpoint - OVERLAP_MS * 2
      for (const [fp, ts] of seen) if (ts < cutoff) seen.delete(fp)
    }
    contact.lastSyncAt = now()
    contact.lastError = null
    return newestTs
  }

  async function run() {
    const config = await loadConfig()
    await loadState()
    if (!isWatchRunnable(config)) return { ok: true, skipped: true }
    if (!state.since) state.since = now()

    state.lastRunAt = now()
    const activeFloor = now() - config.activeDays * DAY_MS
    const targets = new Map(dirty)
    for (const [id, contact] of Object.entries(state.contacts)) {
      if (contact.lastSeenAt >= activeFloor && !targets.has(id)) targets.set(id, 0)
    }
    const token = await tm.secrets.get(WATCH_TOKEN_KEY).catch(() => null)
    let current = null
    try {
      const client = createIngestClient({
        endpoint: config.endpoint,
        token,
        fetchImpl,
        ...WATCH_PATHS
      })
      for (const [id, awaitTs] of targets) {
        current = id
        // 先摘掉标记：同步期间又来新消息会重新标记，下一轮再补。
        if (dirty.get(id) === awaitTs) dirty.delete(id)
        const newestTs = await syncContact(id, config, client)
        // 事件到了但库里还查不到这条消息（微信写库有延迟）：保留标记，几秒后再查一次。
        if (awaitTs && newestTs < awaitTs && now() - awaitTs < AWAIT_EVENT_MS && !dirty.has(id)) {
          dirty.set(id, awaitTs)
        }
      }
      current = null
    } catch (error) {
      if (current) {
        if (!dirty.has(current)) dirty.set(current, targets.get(current) || 0)
        contactOf(current).lastError = describeError(error)
      }
      state.failures += 1
      state.lastError = { at: now(), message: describeError(error), code: error.code || null }
      await saveState()
      tm.log.error(`盯盘转发失败：${describeError(error)}`)
      return { ok: false, error: describeError(error), retryable: error.retryable !== false }
    }
    state.failures = 0
    state.lastError = null
    state.lastSuccessAt = now()
    await saveState()
    return { ok: true, synced: targets.size }
  }

  return {
    /**
     * 实时事件入口：登记联系人并标记待同步。返回 true 表示这条消息需要转发。
     * 不在这里推送，推送统一走断点查询，保证顺序与补推逻辑只有一份。
     */
    async noteMessage(event) {
      if (!event || event.simulated || event.isGroup || event.isSelf) return false
      if (!WATCH_TYPES.includes(event.type)) return false
      if (!isWatchConversation(event.conversationId)) return false
      await loadState()
      const contact = contactOf(event.conversationId)
      if (event.senderName) contact.name = event.senderName
      contact.lastSeenAt = Math.max(contact.lastSeenAt, Number(event.timestamp) || now())
      const ts = Number(event.timestamp) || 0
      dirty.set(event.conversationId, Math.max(dirty.get(event.conversationId) || 0, ts))
      evictContacts()
      return true
    },
    /** 从停用切到启用：只转发此刻之后收到的消息。 */
    async markEnabled() {
      await loadState()
      if (running) await running.catch(() => undefined)
      state.since = now()
      dirty.clear()
      await saveState()
    },
    runOnce() {
      if (!running) running = run().finally(() => (running = null))
      return running
    },
    isRunning: () => Boolean(running),
    hasPending: () => dirty.size > 0,
    async getState() {
      return normalizeWatchState(JSON.parse(JSON.stringify(await loadState())))
    }
  }
}

module.exports = {
  createWatchRelay,
  normalizeWatchState,
  resolveFriendName,
  WATCH_STATE_KEY,
  WATCH_TOKEN_KEY,
  WATCH_TYPES,
  VOICE_PLACEHOLDER,
  OVERLAP_MS
}
