/**
 * 宿主 SDK 的最小替身。`messages.query` 按宿主契约实现：时间范围闭区间、升序 / 降序、
 * 类型过滤、limit 分页与不透明游标，足够驱动同步引擎的断点与切窗逻辑。
 */

export const GROUP_A = 'fixture-a@chatroom'
export const GROUP_B = 'fixture-b@chatroom'

export function createFakeTm(options = {}) {
  const storage = new Map()
  const secrets = new Map(Object.entries(options.secrets || {}))
  const logs = []
  const queries = []
  const listeners = []
  const pageHandlers = new Map()
  const store = (options.messages || []).slice()
  const state = { queryError: null, ocrText: '公告：周五停牌', transcript: '明天看 600519' }

  function query(request) {
    queries.push({ ...request })
    if (state.queryError) return Promise.reject(state.queryError)
    const start = request.startTime ?? 0
    const end = request.endTime ?? Date.now()
    const types = request.types
    let rows = store
      .filter((m) => m.conversationId === request.conversationId)
      .filter((m) => m.timestamp >= start && m.timestamp <= end)
      .filter((m) => !types || types.includes(m.type))
      .sort((a, b) => a.timestamp - b.timestamp || Number(a.messageId) - Number(b.messageId))
    if (request.order === 'desc') rows.reverse()
    const offset = request.cursor ? Number(request.cursor) : 0
    const limit = request.limit || 100
    const page = rows.slice(offset, offset + limit)
    const hasMore = offset + limit < rows.length
    return Promise.resolve({
      messages: page.map((m) => ({ ...m })),
      hasMore,
      ...(hasMore ? { nextCursor: String(offset + limit) } : {})
    })
  }

  const tm = {
    extension: { id: 'com.tradevisual.wechat-sync', dataDir: '/tmp/fixture', permissions: [] },
    storage: {
      get: async (key) => (storage.has(key) ? structuredClone(storage.get(key)) : null),
      set: async (key, value) => void storage.set(key, structuredClone(value)),
      remove: async (key) => storage.delete(key),
      list: async () => [...storage].map(([key, value]) => ({ key, value }))
    },
    secrets: {
      get: async (key) => secrets.get(key) ?? null,
      set: async (key, value) => void secrets.set(key, value),
      delete: async (key) => void secrets.delete(key),
      has: async (key) => secrets.has(key)
    },
    messages: { query },
    media: {
      ocrImage: async ({ messageRef }) => ({ messageRef, text: state.ocrText, cached: false }),
      transcribeVoice: async ({ messageRef }) => ({
        messageRef,
        state: 'transcribed',
        transcript: state.transcript
      })
    },
    events: {
      on: (name, handler) => {
        listeners.push(handler)
        return () => undefined
      },
      off: () => undefined
    },
    page: { onRequest: (method, handler) => pageHandlers.set(method, handler) },
    log: {
      info: (m) => logs.push(['info', m]),
      warn: (m) => logs.push(['warn', m]),
      error: (m) => logs.push(['error', m])
    }
  }

  return {
    tm,
    storage,
    secrets,
    logs,
    queries,
    state,
    store,
    emit: (event) => Promise.all(listeners.map((h) => h(event))),
    request: (method, params = {}) => pageHandlers.get(method)(params),
    addMessages: (...messages) => store.push(...messages)
  }
}

let seq = 0
/** 构造一条查询结果形状的消息。 */
export function msg(overrides = {}) {
  seq += 1
  return {
    messageId: String(seq),
    messageRef: `ref-${seq}`,
    conversationId: GROUP_A,
    senderId: 'wxid_alice',
    senderName: 'Alice',
    isSelf: false,
    type: 'text',
    text: `消息 ${seq}`,
    timestamp: 1_765_000_000_000 + seq * 1000,
    ...overrides
  }
}

/** 记录请求的 fetch 替身；`responder(payload, call)` 决定每次响应。 */
export function createFakeFetch(responder) {
  const calls = []
  async function fetchImpl(url, init = {}) {
    const payload = init.body ? JSON.parse(init.body) : null
    const call = { url, method: init.method || 'GET', headers: init.headers || {}, payload }
    calls.push(call)
    const { status = 200, body } = await responder(payload, call)
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body ?? null))
    }
  }
  return { fetchImpl, calls }
}

/** 模拟服务端按 fingerprint 去重的入库接口。 */
export function createFakeServer() {
  const rows = new Map()
  const fake = createFakeFetch((payload, call) => {
    if (call.url.endsWith('/status')) return { body: { total_messages: rows.size } }
    let inserted = 0
    for (const m of payload.messages) {
      if (rows.has(m.fingerprint)) continue
      rows.set(m.fingerprint, m)
      inserted += 1
    }
    return {
      body: { success: true, received: payload.count, inserted, skipped: payload.count - inserted }
    }
  })
  return { ...fake, rows }
}
