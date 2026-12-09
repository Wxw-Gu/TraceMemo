/**
 * trade-visual 推送接口客户端。默认是群消息入库（`POST /api/wechat/messages` 与
 * `GET /api/wechat/messages/status`）；盯盘转发传入 `WATCH_PATHS` 走
 * `/api/wechat-watch/inbound`。两个接口的请求/响应约定一致：`{count, messages}` →
 * `{received, inserted, skipped}`。
 *
 * 错误统一抛 `IngestError`，带 `retryable`：鉴权失败、请求格式错误重试也没用，
 * 交给调用方停下来提示用户；网络与 5xx 才进入退避重试。
 */

const INGEST_PATH = '/api/wechat/messages'
const STATUS_PATH = '/api/wechat/messages/status'
const WATCH_PATHS = Object.freeze({
  ingestPath: '/api/wechat-watch/inbound',
  statusPath: '/api/wechat-watch/inbound/status'
})
const DEFAULT_TIMEOUT_MS = 15_000

class IngestError extends Error {
  constructor(message, { status = 0, retryable = true, code = 'INGEST_FAILED' } = {}) {
    super(message)
    this.name = 'IngestError'
    this.status = status
    this.retryable = retryable
    this.code = code
  }
}

function authHeaders(token) {
  const headers = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  return headers
}

async function request(fetchImpl, url, init, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let response
  try {
    response = await fetchImpl(url, { ...init, signal: controller.signal })
  } catch (error) {
    const aborted = error && error.name === 'AbortError'
    throw new IngestError(
      aborted ? `请求超时（${timeoutMs}ms）` : `网络错误：${error && error.message}`,
      {
        retryable: true,
        code: aborted ? 'TIMEOUT' : 'NETWORK'
      }
    )
  } finally {
    clearTimeout(timer)
  }

  const raw = await response.text().catch(() => '')
  let body = null
  try {
    body = raw ? JSON.parse(raw) : null
  } catch {
    body = null
  }
  if (!response.ok) {
    const detail = body && body.detail ? JSON.stringify(body.detail) : raw.slice(0, 300)
    const status = response.status
    const auth = status === 401 || status === 403
    throw new IngestError(`HTTP ${status}${detail ? `：${detail}` : ''}`, {
      status,
      // 4xx（除 408/429）是请求本身有问题，原样重发只会一直失败。
      retryable: status >= 500 || status === 408 || status === 429,
      code: auth ? 'UNAUTHORIZED' : status >= 500 ? 'SERVER_ERROR' : 'BAD_REQUEST'
    })
  }
  return body
}

function createIngestClient({
  endpoint,
  token,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  ingestPath = INGEST_PATH,
  statusPath = STATUS_PATH
}) {
  if (!endpoint)
    throw new IngestError('未配置 trade-visual 地址', { retryable: false, code: 'NOT_CONFIGURED' })
  if (typeof fetchImpl !== 'function') {
    throw new IngestError('当前运行环境没有 fetch', { retryable: false, code: 'NO_FETCH' })
  }

  return {
    /** @returns {{ received: number, inserted: number, skipped: number }} */
    async ingest(payload) {
      const body = await request(
        fetchImpl,
        endpoint + ingestPath,
        {
          method: 'POST',
          headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        },
        timeoutMs
      )
      if (!body || typeof body.received !== 'number') {
        throw new IngestError('入库接口返回格式不符合预期', {
          retryable: true,
          code: 'BAD_RESPONSE'
        })
      }
      if (body.received !== payload.count) {
        throw new IngestError(`入库接口确认 ${body.received} 条，实际发送 ${payload.count} 条`, {
          retryable: true,
          code: 'BAD_RESPONSE'
        })
      }
      return { received: body.received, inserted: body.inserted || 0, skipped: body.skipped || 0 }
    },

    async status() {
      return request(
        fetchImpl,
        endpoint + statusPath,
        { method: 'GET', headers: authHeaders(token) },
        timeoutMs
      )
    }
  }
}

module.exports = { IngestError, createIngestClient, INGEST_PATH, STATUS_PATH, WATCH_PATHS }
