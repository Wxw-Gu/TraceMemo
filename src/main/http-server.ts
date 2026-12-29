import crypto from 'crypto'
import fs, { existsSync } from 'fs'
import http, { IncomingMessage, ServerResponse, Server } from 'http'
import { app } from 'electron'
import {
  isReady,
  listContacts,
  listContactsAsync,
  listMessagesAsync,
  getGroupSnapshot,
  listRecentChat,
  resolveMd5,
  type FormattedMessage
} from './services/chat-service'
import { exportGroupReport } from './group-report-service'
import { GroupReportExportRequest } from '../shared/group-report'
import { generateAgentGroupReport } from './services/agent-group-report-service'
import { scheduledReportService } from './services/scheduled-report-service'
import { personalWechatCapabilityService } from './services/personal-wechat-capability-service'
import {
  ScheduledReportApiError,
  ScheduledReportApiService,
  type ScheduledReportApiDependencies
} from './services/scheduled-report-api-service'
import type {
  ScheduledReportApiCreateRequest,
  ScheduledReportApiUpdateRequest
} from '../shared/scheduled-report-api'
import { agentHubService } from './services/agent-hub-service'
import { safeError, safeLog, safeWarn } from './safe-log'
import { apiTokenStore } from './api-token-store'
import { READER_SKILL_NAME, skillResourceService } from './services/skill-resource-service'
import {
  HttpMediaError,
  readImageMedia,
  type HttpImageResult,
  type ReadMediaOptions
} from './http-media-service'
import { LocalQueryApiService } from './services/local-query-api-service'
import { automationRuleStore, AutomationRulePersistenceError } from './services/automation-rule-store'
import { automationExecutionLogService } from './services/automation-execution-log-service'
import { groupExitMonitorService } from './services/group-exit-monitor-service'
import { LocalAgentApiError, LocalAgentApiService } from './services/local-agent-api-service'
import { wechatActionGateway } from './services/wechat-action-gateway'
import type { WechatActionRequest, WechatActionResult } from '../shared/wechat-action'
import type { PersonalWechatSendCapability } from '../shared/personal-wechat'
import { WECHAT_SEND_TYPES, type WechatSendType } from '../shared/wechat-send'
import type { GroupStatsService } from './services/group-stats-service'
import { encodeMessageRef } from '../shared/local-query-api'
import type {
  VoiceMessageReference,
  VoiceTranscriptSnapshot,
  VoiceTranscriptState
} from '../shared/voice-recognition'
import { voiceMessageReferenceOf } from './voice-pipeline/voice-message-identity'
import type {
  MessageBackfillReport,
  MessageBrokerStatus,
  MessageEventBroker,
  MessageEventRecord,
  MessageGap,
  MessageSubscription
} from './services/message-event-broker'
import type { AgentTaskRecord, AgentTaskView } from '../shared/agent-task'

export const DEFAULT_HTTP_HOST = '127.0.0.1'
export const DEFAULT_HTTP_PORT = 6131

export interface HttpServerHandle {
  host: string
  port: number
  close(): Promise<void>
}

interface RouteContext {
  req: IncomingMessage
  res: ServerResponse
  url: URL
  body?: unknown
}

type HttpMethod = 'GET' | 'HEAD' | 'POST' | 'PATCH' | 'DELETE'
type RouteHandler = ((ctx: RouteContext) => void | Promise<void>) & {
  allowedMethods: readonly HttpMethod[]
}

export interface HttpServerOptions {
  tokenProvider?: () => string | null
  mediaProvider?: (messageId: string, options?: ReadMediaOptions) => Promise<HttpImageResult>
  scheduledReportService?: ScheduledReportApiDependencies['service']
  scheduledReportCapabilityProvider?: ScheduledReportApiDependencies['getCapability']
  scheduledReportContactsProvider?: ScheduledReportApiDependencies['listContacts']
  scheduledReportDatabaseReadyProvider?: ScheduledReportApiDependencies['isDatabaseReady']
  scheduledReportPlatform?: NodeJS.Platform
  queryApiService?: LocalQueryApiService
  agentApiService?: LocalAgentApiService
  groupStatsService?: Pick<GroupStatsService, 'getMemberStats'>
  appVersionProvider?: () => string
  wechatSendCapabilityProvider?: () => Promise<PersonalWechatSendCapability>
  wechatSendExecutor?: (request: WechatActionRequest) => Promise<WechatActionResult>
  /** 实时消息事件代理。未注入时 `/api/v1/events/messages` 返回 503。 */
  messageEventBroker?: MessageEventBroker
  /** SSE 心跳间隔（毫秒）。测试用；生产默认 15s。 */
  messageEventsHeartbeatMs?: number
}

let configuredQueryApiService: LocalQueryApiService | undefined
let configuredGroupStatsService: Pick<GroupStatsService, 'getMemberStats'> | undefined
let configuredMessageEventBroker: MessageEventBroker | undefined
export function setLocalQueryApiService(service: LocalQueryApiService | undefined): void {
  configuredQueryApiService = service
}

/**
 * 注入实时消息事件代理。
 *
 * 刻意用模块级注入而不是每次 `startHttpServer` 传参：API server 可能在数据库
 * 初始化之前启动，事件代理必须在数据库就绪前就存在，才能在 SSE 里如实报告
 * `database: unavailable` 而不是把连接直接打回 503。
 */
export function setMessageEventBroker(broker: MessageEventBroker | undefined): void {
  configuredMessageEventBroker = broker
}

export interface AgentTaskInspector {
  list(limit: number): AgentTaskRecord[]
  get(id: string): AgentTaskRecord | undefined
}

let configuredAgentTaskInspector: AgentTaskInspector | undefined
/** 注入只读任务视图。写入仍由 AgentTaskDispatcher 独占。 */
export function setAgentTaskInspector(inspector: AgentTaskInspector | undefined): void {
  configuredAgentTaskInspector = inspector
}

export function setLocalGroupStatsService(
  service: Pick<GroupStatsService, 'getMemberStats'> | undefined
): void {
  configuredGroupStatsService = service
}

let configuredVoiceTranscriptSnapshot:
  | ((reference: VoiceMessageReference) => VoiceTranscriptSnapshot)
  | undefined
export function setLocalVoiceTranscriptSnapshotProvider(
  provider: ((reference: VoiceMessageReference) => VoiceTranscriptSnapshot) | undefined
): void {
  configuredVoiceTranscriptSnapshot = provider
}

/**
 * chatlog 的语音消息补上本地已有的转写（只读缓存，不触发识别）与 messageRef，
 * 调用方据 `voiceTranscriptState` 决定是否调用 query/voice-transcribe。
 */
function withChatlogVoiceTranscript(
  conversationId: string,
  message: FormattedMessage
): FormattedMessage & { messageRef?: string; voiceTranscriptState?: VoiceTranscriptState } {
  const reference = voiceMessageReferenceOf(message)
  if (!reference || !configuredVoiceTranscriptSnapshot) return message
  const snapshot = configuredVoiceTranscriptSnapshot(reference)
  const transcript = snapshot.state === 'transcribed' ? snapshot.transcript?.trim() : undefined
  return {
    ...message,
    messageRef: encodeMessageRef(conversationId, message.id),
    voiceTranscriptState: snapshot.state,
    ...(transcript ? { voiceTranscript: transcript } : {})
  }
}

const MAX_JSON_BODY_BYTES = 1024 * 1024

class RequestBodyTooLargeError extends Error {
  constructor() {
    super('Request body exceeds the maximum size')
    this.name = 'RequestBodyTooLargeError'
  }
}

function withMethods(
  methods: readonly HttpMethod[],
  handler: (ctx: RouteContext) => void | Promise<void>
): RouteHandler {
  return Object.assign(handler, { allowedMethods: methods })
}

function sendMethodNotAllowed(res: ServerResponse, methods: readonly HttpMethod[]): void {
  res.setHeader('Allow', methods.join(', '))
  sendError(res, 405, `请求方法不受支持；允许的方法：${methods.join(', ')}`)
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const requestId = String(res.getHeader('X-Request-Id') || '')
  let responsePayload = payload
  if (status >= 400 && payload && typeof payload === 'object' && !('requestId' in payload)) {
    responsePayload = { ...(payload as Record<string, unknown>), requestId }
  }
  const body = JSON.stringify(responsePayload, null, 2)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...(requestId ? { 'X-Request-Id': requestId } : {})
  })
  res.end(body)
}

function isAllowedCorsOrigin(origin: string): boolean {
  if (!/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(origin)) return false
  try {
    const parsed = new URL(origin)
    if (parsed.protocol !== 'http:') return false
    if (parsed.username || parsed.password) return false
    return ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

function applyCorsHeaders(req: IncomingMessage, res: ServerResponse): boolean {
  const origin = req.headers.origin
  if (!origin) return true
  if (!isAllowedCorsOrigin(origin)) return false
  res.setHeader('Access-Control-Allow-Origin', origin)
  res.setHeader('Vary', 'Origin')
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PATCH, DELETE, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Request-Id')
  return true
}

function isAuthorized(req: IncomingMessage, expectedToken: string | null): boolean {
  const header = req.headers.authorization
  const match = typeof header === 'string' ? /^Bearer ([A-Za-z0-9_-]+)$/.exec(header) : null
  if (!match || !expectedToken) return false
  const actualDigest = crypto.createHash('sha256').update(match[1], 'utf8').digest()
  const expectedDigest = crypto.createHash('sha256').update(expectedToken, 'utf8').digest()
  return crypto.timingSafeEqual(actualDigest, expectedDigest)
}

function sendUnauthorized(res: ServerResponse): void {
  sendJson(res, 401, {
    error: 'unauthorized',
    message: 'Valid API token required'
  })
}

function sendAgentHttpError(
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
  details?: unknown
): void {
  const requestId = String(res.getHeader('X-Request-Id') || '')
  sendJson(res, status, {
    error: { code, message, ...(details !== undefined ? { details } : {}) },
    requestId
  })
}

function sendError(res: ServerResponse, status: number, message: string, extra?: unknown): void {
  sendJson(res, status, { error: message, status, ...(extra ? { details: extra } : {}) })
}

function buildMediaHeaders(result: HttpImageResult, contentLength: number, res: ServerResponse): Record<string, string | number> {
  const headers: Record<string, string | number> = {
    'Content-Type': result.mimeType,
    'Content-Length': contentLength,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Request-Id': String(res.getHeader('X-Request-Id') || '')
  }
  if (result.quality) headers['X-TraceMemo-Media-Quality'] = result.quality
  if (result.fileName) {
    headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(result.fileName)}`
  }
  return headers
}

function sendBinary(res: ServerResponse, status: number, result: HttpImageResult): void {
  if (result.filePath) {
    const stat = fs.statSync(result.filePath)
    res.writeHead(status, buildMediaHeaders(result, stat.size, res))
    const stream = fs.createReadStream(result.filePath)
    stream.on('error', () => {
      if (!res.writableEnded) res.destroy()
    })
    stream.pipe(res)
    return
  }
  const buffer = result.buffer || Buffer.alloc(0)
  res.writeHead(status, buildMediaHeaders(result, buffer.length, res))
  res.end(buffer)
}

function sanitizeChatlogMessage(message: Record<string, unknown>): Record<string, unknown> {
  const contentData = message.contentData
  if (!contentData || typeof contentData !== 'object' || !('aeskey' in contentData)) {
    return message
  }
  const safeContentData = { ...(contentData as Record<string, unknown>) }
  delete safeContentData.aeskey
  return { ...message, contentData: safeContentData }
}

function readBody(req: IncomingMessage, maxBytes = MAX_JSON_BODY_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    const contentLength = Number(req.headers['content-length'])
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      /*
       * 拒收，但**要先把请求体排空**。
       *
       * 直接 `pause()` 会让剩余数据留在 socket 缓冲里，而我们紧接着就会
       * 发 413 + `Connection: close` —— 客户端此时仍在写，收到连接关闭后会以
       * 传输层错误收场（undici 报 `ECONNRESET`；Windows 的 TCP 栈比 macOS
       * 更倾向回 RST，所以先在那里暴露）。改成 `resume()`：不再收集数据，
       * 只是把客户端已经/正在发的字节丢掉，让它正常写完并读到这个 413。
       * 上限仍是 maxBytes，所以不会有人靠超大 body 拖住我们。
       */
      req.resume()
      reject(new RequestBodyTooLargeError())
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > maxBytes) {
        chunks.length = 0
        // 同上：排空而不是暂停，否则客户端拿不到这个 413。
        req.resume()
        reject(new RequestBodyTooLargeError())
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')))
    req.on('error', reject)
  })
}

function rangeToSec(input: string, endOfUnit = false): number | null {
  const m = input.match(/^(\d{4})-(\d{2})-(\d{2})(?:\/(\d{2}):(\d{2}))?$/)
  if (!m) return null
  const [, y, mo, d, hStr, miStr] = m
  const hasTime = hStr !== undefined

  let hh: number, mi: number, ss: number, ms: number
  if (hasTime) {
    hh = Number(hStr)
    mi = Number(miStr)
    ss = endOfUnit ? 59 : 0
    ms = endOfUnit ? 999 : 0
  } else if (endOfUnit) {
    hh = 23
    mi = 59
    ss = 59
    ms = 999
  } else {
    hh = 0
    mi = 0
    ss = 0
    ms = 0
  }

  const date = new Date(Number(y), Number(mo) - 1, Number(d), hh, mi, ss, ms)
  return Math.floor(date.getTime() / 1000)
}

function parseTimeRange(value: string | null): { startTime?: number; endTime?: number } {
  if (!value) return {}
  const trimmed = value.trim()
  if (!trimmed) return {}

  if (/^\d{10,13}$/.test(trimmed)) {
    const n = Number(trimmed)
    if (!Number.isFinite(n)) return {}
    return { startTime: n > 1e12 ? Math.floor(n / 1000) : Math.floor(n) }
  }

  if (trimmed.includes('~')) {
    const [a, b] = trimmed.split('~').map((s) => s.trim())
    const start = rangeToSec(a, false)
    const end = rangeToSec(b, true)
    return {
      startTime: start ?? undefined,
      endTime: end ?? undefined
    }
  }

  const start = rangeToSec(trimmed, false)
  const end = rangeToSec(trimmed, true)
  return {
    startTime: start ?? undefined,
    endTime: end ?? undefined
  }
}

function parseNumeric(value: string | null, fallback: number): number {
  if (!value) return fallback
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function getApplicationVersion(): string {
  try {
    return typeof app.getVersion === 'function' ? app.getVersion() : 'unknown'
  } catch {
    return 'unknown'
  }
}

const routes: Record<string, RouteHandler> = {
  '/api/v1/health': withMethods(['GET'], ({ res }) => {
    const skill = skillResourceService.getStatus()
    sendJson(res, 200, {
      ok: true,
      ready: isReady(),
      service: 'TraceMemo Reader',
      version: getApplicationVersion(),
      skill: {
        name: skill.name || READER_SKILL_NAME,
        version: skill.version || null,
        available: skill.available
      },
      timestamp: new Date().toISOString()
    })
  }),

  // 外部 Agent 的版本自检与自助更新入口：返回当前 SKILL.md 全文，不返回本地路径。
  '/api/v1/skill/tracememo-reader': withMethods(['GET'], ({ res }) => {
    const document = skillResourceService.getDocument()
    if (!document) {
      return sendJson(res, 503, {
        error: 'skill_unavailable',
        message: '未找到本机 TraceMemo Reader Skill 文件，请确认应用安装是否完整。'
      })
    }
    const files = skillResourceService.getReaderFiles()
    sendJson(res, 200, {
      name: document.name,
      version: document.version || null,
      contentHash: document.contentHash,
      modifiedAt: document.modifiedAt,
      markdown: document.markdown,
      ...(files.length > 0 ? { files } : {})
    })
  }),

  // 返回找歌 Skill 与配套脚本全文（不暴露本机绝对路径），供 Agent 按需拉取使用。
  '/api/v1/skill/wechat-music-finder': withMethods(['GET'], ({ res }) => {
    const bundle = skillResourceService.getMusicFinderBundle()
    if (!bundle) {
      return sendJson(res, 503, {
        error: 'skill_unavailable',
        message: '未找到本机 WeChat Music Finder Skill 文件，请确认应用安装是否完整。'
      })
    }
    sendJson(res, 200, {
      name: bundle.name,
      version: bundle.version || null,
      contentHash: bundle.contentHash,
      modifiedAt: bundle.modifiedAt,
      markdown: bundle.markdown,
      files: bundle.files
    })
  }),

  '/api/v1/current_time': withMethods(['GET'], ({ res }) => {
    const now = new Date()
    sendJson(res, 200, {
      time: now.toISOString(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      timestamp: Math.floor(now.getTime() / 1000),
      localDate: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
        now.getDate()
      ).padStart(2, '0')}`
    })
  }),

  '/api/v1/contact': withMethods(['GET'], async ({ res, url }) => {
    if (!isReady()) return sendError(res, 503, 'TraceMemo 数据库未初始化')
    const filter = url.searchParams.get('filter') || undefined
    const type = url.searchParams.get('type') || undefined
    // Use the hydrated data source: on macOS the session cache only carries raw
    // ids until display names / contact identities are hydrated, so the sync
    // `listContacts` would miss nickname and remark matches (Issue #51).
    let contacts = await listContactsAsync(filter)
    if (type === 'user' || type === 'group') {
      contacts = contacts.filter((c) => c.type === type)
    }
    sendJson(res, 200, { count: contacts.length, contacts })
  }),

  '/api/v1/chatroom': withMethods(['GET'], async ({ res, url }) => {
    if (!isReady()) return sendError(res, 503, 'TraceMemo 数据库未初始化')
    const keyword = url.searchParams.get('keyword') || ''
    // Same hydration requirement as /api/v1/contact: group display names are
    // exactly the fields that stay un-hydrated on macOS.
    let groups = (await listContactsAsync()).filter((c) => c.type === 'group')
    if (keyword) {
      const lower = keyword.toLowerCase()
      groups = groups.filter(
        (c) =>
          c.m_nsNickName.toLowerCase().includes(lower) ||
          c.m_nsUsrName.toLowerCase().includes(lower)
      )
    }
    sendJson(res, 200, { count: groups.length, chatrooms: groups })
  }),

  '/api/v1/recent_chat': withMethods(['GET'], ({ res, url }) => {
    if (!isReady()) return sendError(res, 503, 'TraceMemo 数据库未初始化')
    const limit = parseNumeric(url.searchParams.get('limit'), 50)
    const items = listRecentChat(limit)
    sendJson(res, 200, { count: items.length, items })
  }),

  '/api/v1/chatlog': withMethods(['GET'], async ({ res, url }) => {
    if (!isReady()) return sendError(res, 503, 'TraceMemo 数据库未初始化')
    const talker = url.searchParams.get('talker')
    if (!talker) return sendError(res, 400, '缺少必要参数 talker')

    const limitParams = url.searchParams.getAll('limit')
    let limit: number | undefined
    if (limitParams.length > 0) {
      if (limitParams.length > 1) {
        return sendError(res, 400, '参数 limit 必须是正整数')
      }
      const trimmedLimit = limitParams[0].trim()
      if (!/^[1-9]\d*$/.test(trimmedLimit)) {
        return sendError(res, 400, '参数 limit 必须是正整数')
      }
      const parsedLimit = Number(trimmedLimit)
      if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1) {
        return sendError(res, 400, '参数 limit 必须是正整数')
      }
      limit = Math.min(parsedLimit, 5000)
    }

    const resolved = resolveMd5(talker)
    if (!resolved) return sendError(res, 404, `未找到会话: ${talker}`)

    const timeParam = url.searchParams.get('time')
    const startParam = url.searchParams.get('startTime')
    const endParam = url.searchParams.get('endTime')

    let startTime: number | undefined
    let endTime: number | undefined
    if (timeParam) {
      const range = parseTimeRange(timeParam)
      startTime = range.startTime
      endTime = range.endTime
    } else {
      if (startParam) {
        const r = parseTimeRange(startParam)
        startTime = r.startTime
      }
      if (endParam) {
        const r = parseTimeRange(endParam)
        endTime = r.endTime
      }
    }

    // A quiet time window can fall back to a long native history scan. Use the
    // asynchronous, time-filtered shard reader so it cannot block /health or the UI.
    const messages = await listMessagesAsync(
      resolved.md5,
      startTime,
      endTime,
      limit !== undefined ? { limit } : undefined,
      String(res.getHeader('X-Request-Id') || '')
    )
    sendJson(res, 200, {
      contact: resolved,
      query: {
        talker,
        time: timeParam,
        startTime,
        endTime,
        ...(limit !== undefined ? { limit } : {})
      },
      count: messages.length,
      messages: messages.map((message) =>
        sanitizeChatlogMessage(
          withChatlogVoiceTranscript(resolved.md5, message) as unknown as Record<string, unknown>
        )
      )
    })
  }),

  '/api/v1/group_snapshot': withMethods(['GET'], ({ res, url }) => {
    if (!isReady()) return sendError(res, 503, 'TraceMemo 数据库未初始化')
    const md5 = url.searchParams.get('md5')
    if (!md5) return sendError(res, 400, '缺少必要参数 md5')
    const snapshot = getGroupSnapshot(md5)
    if (!snapshot) return sendError(res, 404, `未找到群聊: ${md5}`)
    sendJson(res, 200, snapshot)
  }),

  '/api/v1/resolve': withMethods(['GET'], ({ res, url }) => {
    if (!isReady()) return sendError(res, 503, 'TraceMemo 数据库未初始化')
    const q = url.searchParams.get('q')
    if (!q) return sendError(res, 400, '缺少必要参数 q')
    const contact = resolveMd5(q)
    if (!contact) return sendError(res, 404, `未匹配到联系人: ${q}`)
    sendJson(res, 200, contact)
  }),

  '/api/v1/report': withMethods(['POST'], async ({ req, res, body }) => {
    if (req.method !== 'POST') return sendError(res, 405, '需要 POST 请求')
    if (!isReady()) return sendError(res, 503, 'TraceMemo 数据库未初始化')
    if (typeof body !== 'string' || !body.trim()) {
      return sendError(res, 400, '请求体为空,需 POST GroupReportExportRequest JSON')
    }
    let request: GroupReportExportRequest
    try {
      request = JSON.parse(body) as GroupReportExportRequest
    } catch (error) {
      return sendError(
        res,
        400,
        '请求体 JSON 解析失败',
        error instanceof Error ? error.message : String(error)
      )
    }
    if (!request?.report || !request?.metadata) {
      return sendError(res, 400, '请求体需包含 report 和 metadata 字段')
    }
    if (request.templateRef !== undefined) {
      return sendError(res, 400, 'HTTP API 暂不支持外部日报模板，请使用内置 templateId', {
        code: 'external_template_unsupported'
      })
    }
    const result = await exportGroupReport(request)
    sendJson(res, result.success ? 200 : 500, result)
  }),

  '/api/v1/agent/group-report': withMethods(['POST'], async ({ req, res, body }) => {
    if (req.method !== 'POST') return sendError(res, 405, '需要 POST 请求')
    if (!isReady()) return sendError(res, 503, 'TraceMemo 数据库未初始化')
    let request: {
      group?: string
      range?: 'today' | 'yesterday' | '7days'
      protocolVersion?: 1 | 2
      presetId?: string
      skipExport?: boolean
    }
    try {
      request = JSON.parse(typeof body === 'string' ? body : '{}')
    } catch {
      return sendError(res, 400, '请求体 JSON 解析失败')
    }
    const result = await generateAgentGroupReport({
      group: request.group || '',
      range: request.range,
      ...(request.protocolVersion === 2 ? { protocolVersion: 2 as const } : {}),
      ...(request.presetId ? { presetId: request.presetId } : {}),
      ...(request.skipExport ? { skipExport: true } : {})
    })
    sendJson(res, result.success ? 200 : 400, result)
  }),

  '/api/v1/agent/status': withMethods(['GET'], ({ res }) => {
    const status = agentHubService.getStatus()
    sendJson(res, 200, {
      ok: status.hub === 'online' && status.connector === 'online',
      hub: status.hub,
      connector: status.connector,
      dataApi: status.dataApi,
      databaseReady: status.databaseReady,
      accountId: status.accountId
    })
  }),

  '/api/v1/agent/send': withMethods(['POST'], async ({ req, res, body }) => {
    if (req.method !== 'POST') return sendError(res, 405, '需要 POST 请求')
    let request: { to?: string; text?: string; media_url?: string }
    try {
      request = JSON.parse(typeof body === 'string' ? body : '{}')
    } catch {
      return sendError(res, 400, '请求体 JSON 解析失败')
    }
    const result = await agentHubService.testSend({
      to: request.to,
      text: request.text,
      mediaUrl: request.media_url
    })
    sendJson(res, result.success ? 200 : result.status === 'token_expired' ? 401 : 503, result)
  })
}

const SCHEDULED_REPORTS_ROUTE = '/api/v1/scheduled-reports'
const WECHAT_SEND_CAPABILITY_ROUTE = '/api/v1/wechat-personal/send-capability'
const WECHAT_SEND_ROUTE = '/api/v1/wechat/send'

/**
 * 文本上限必须与 `wechat-action-gateway.ts` 的 `normalizeActionRequest` 一致，
 * 否则本层放过的请求会被网关静默拒绝；在此先拦是为了返回实际长度。
 */
const WECHAT_SEND_MAX_TEXT_LENGTH = 2_000
const WECHAT_SEND_MAX_RECIPIENT_LENGTH = 512
const WECHAT_SEND_MAX_IDEMPOTENCY_KEY_LENGTH = 200

// 白名单真源在 `shared/wechat-send.ts`；这里只做别名，避免第二份清单漂移。
const WECHAT_SEND_CONTENT_TYPES = WECHAT_SEND_TYPES
type WechatSendContentType = WechatSendType

// 类型名必须查表：三元链每漏一个类型，报错文案就会与实际请求的类型对不上。
const WECHAT_SEND_TYPE_LABELS: Record<string, string> = {
  text: '文字',
  image: '图片',
  voice: '语音',
  video: '视频',
  file: '文件',
  music: '音乐'
}

interface WechatSendApiDependencies {
  getCapability: () => Promise<PersonalWechatSendCapability>
  execute: (request: WechatActionRequest) => Promise<WechatActionResult>
}

type ParsedWechatSend =
  | {
      ok: true
      recipient: WechatActionRequest['recipient']
      content: WechatActionRequest['content']
      idempotencyKey?: string
    }
  | { ok: false; status: number; code: string; message: string }

function readSendString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 请求体 → Gateway 动作。
 *
 * 字段在本层先校验：`WechatActionGateway` 对不合格请求只回一个 `INVALID_REQUEST`，
 * 调用方拿不到具体是哪个字段的问题。
 */
function parseWechatSendPayload(payload: unknown): ParsedWechatSend {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, status: 400, code: 'INVALID_REQUEST', message: '请求体必须是 JSON 对象' }
  }
  const body = payload as Record<string, unknown>

  const to = readSendString(body.to)
  if (!to) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_RECIPIENT',
      message: '缺少 to：接收者 wxid、群 id 或 filehelper'
    }
  }
  if (to.length > WECHAT_SEND_MAX_RECIPIENT_LENGTH) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_RECIPIENT',
      message: `to 长度 ${to.length} 超过上限 ${WECHAT_SEND_MAX_RECIPIENT_LENGTH} 字符`
    }
  }
  if (body.isGroup !== undefined && typeof body.isGroup !== 'boolean') {
    return { ok: false, status: 400, code: 'INVALID_REQUEST', message: 'isGroup 必须是布尔值' }
  }

  const rawType = body.type === undefined ? 'text' : body.type
  if (
    typeof rawType !== 'string' ||
    !WECHAT_SEND_CONTENT_TYPES.includes(rawType as WechatSendContentType)
  ) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_REQUEST',
      message: `type 必须是 ${WECHAT_SEND_CONTENT_TYPES.join(' / ')} 之一`
    }
  }
  const type = rawType as WechatSendContentType

  const rawKey = body.idempotencyKey
  if (rawKey !== undefined && typeof rawKey !== 'string') {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_REQUEST',
      message: 'idempotencyKey 必须是字符串'
    }
  }
  const idempotencyKey = readSendString(rawKey)
  if (idempotencyKey.length > WECHAT_SEND_MAX_IDEMPOTENCY_KEY_LENGTH) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_REQUEST',
      message: `idempotencyKey 长度 ${idempotencyKey.length} 超过上限 ${WECHAT_SEND_MAX_IDEMPOTENCY_KEY_LENGTH} 字符`
    }
  }

  const recipient: WechatActionRequest['recipient'] = {
    type: body.isGroup === true || to.endsWith('@chatroom') ? 'group' : 'contact',
    id: to
  }

  let content: WechatActionRequest['content']
  if (type === 'text') {
    const text = typeof body.text === 'string' ? body.text.trim() : ''
    if (!text) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_REQUEST',
        message: 'type=text 时 text 不能为空'
      }
    }
    if (text.length > WECHAT_SEND_MAX_TEXT_LENGTH) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_REQUEST',
        message: `text 长度 ${text.length} 超过上限 ${WECHAT_SEND_MAX_TEXT_LENGTH} 字符`
      }
    }
    let at: Record<string, string> | undefined
    if (body.at !== undefined) {
      if (!body.at || typeof body.at !== 'object' || Array.isArray(body.at)) {
        return { ok: false, status: 400, code: 'INVALID_REQUEST', message: 'at 必须是 wxid 到显示名称的对象' }
      }
      const entries = Object.entries(body.at as Record<string, unknown>)
      if (entries.length > 50 || entries.some(([wxid, name]) => !wxid.trim() || typeof name !== 'string')) {
        return { ok: false, status: 400, code: 'INVALID_REQUEST', message: 'at 最多支持 50 个有效成员' }
      }
      if (recipient.type !== 'group') {
        return { ok: false, status: 400, code: 'INVALID_REQUEST', message: 'at 只能用于群聊' }
      }
      at = Object.fromEntries(entries.map(([wxid, name]) => [wxid.trim(), String(name).trim()]))
    }
    content = { type: 'text', text, ...(at ? { at } : {}) }
  } else if (type === 'music') {
    const title = readSendString(body.title)
    if (!title) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_REQUEST',
        message: 'type=music 时 title（歌曲名）必填'
      }
    }
    if (title.length > 200) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_REQUEST',
        message: `title 长度 ${title.length} 超过上限 200 字符`
      }
    }
    const rawUrl = readSendString(body.url)
    const rawDataUrl = readSendString(body.dataurl) || readSendString(body.stream_url)
    const dataurl = rawDataUrl || rawUrl
    const shareUrl = rawUrl || dataurl
    if (!shareUrl) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_REQUEST',
        message: 'type=music 时 url 或 dataurl 至少填写一个有效链接'
      }
    }
    if (!/^https?:\/\//i.test(shareUrl) || (dataurl && !/^https?:\/\//i.test(dataurl))) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_REQUEST',
        message: 'url 与 dataurl 必须以 http:// 或 https:// 开头'
      }
    }
    const lowdataurl = readSendString(body.lowdataurl)
    const des = readSendString(body.des) || readSendString(body.singer) || readSendString(body.artist)
    const albumUrl =
      readSendString(body.album_url) ||
      readSendString(body.albumUrl) ||
      readSendString(body.img) ||
      readSendString(body.cover) ||
      readSendString(body.thumb_url)
    const lyric = readSendString(body.lyric)
    const appid = readSendString(body.appid)
    content = {
      type: 'music',
      title,
      url: shareUrl,
      ...(dataurl ? { dataurl } : {}),
      ...(lowdataurl ? { lowdataurl } : {}),
      ...(des ? { des } : {}),
      ...(albumUrl ? { albumUrl } : {}),
      ...(lyric ? { lyric } : {}),
      ...(appid ? { appid } : {})
    }
  } else {
    const filePath = readSendString(body.filePath)
    if (!filePath) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_REQUEST',
        message: `type=${type} 时 filePath 必填，且必须是本机绝对路径（不接受 URL）`
      }
    }
    if (!existsSync(filePath)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_REQUEST',
        message: `filePath 指向的文件不存在：${filePath}`
      }
    }
    if (type === 'file') {
      const fileName = readSendString(body.fileName)
      content = { type: 'file', path: filePath, ...(fileName ? { name: fileName } : {}) }
    } else {
      content = { type, path: filePath }
    }
  }

  return {
    ok: true,
    recipient,
    content,
    ...(idempotencyKey ? { idempotencyKey } : {})
  }
}

function wechatActionResultStatus(result: WechatActionResult): number {
  if (result.status === 'sent') return 200
  switch (result.errorCode) {
    case 'INVALID_REQUEST':
    case 'INVALID_RECIPIENT':
      return 400
    case 'ACTION_NOT_ALLOWED':
    case 'POLICY_BLOCKED':
    case 'RECIPIENT_SCOPE_VIOLATION':
      return 403
    case 'SEND_CAPABILITY_UNAVAILABLE':
    case 'SEND_NOT_READY':
      return 503
    default:
      return 502
  }
}

function actionDurationMs(result: WechatActionResult): number {
  const started = Date.parse(result.startedAt)
  const finished = Date.parse(result.finishedAt)
  if (!Number.isFinite(started) || !Number.isFinite(finished)) return 0
  return Math.max(0, finished - started)
}

/**
 * 本地个人微信发送：用本机登录的微信账号把消息发给**别人**（好友 / 群 / 文件传输助手）。
 *
 * 与 `/api/v1/agent/send` 的区别是传输通道：这个端点走本机 runtime/hook，
 * 不依赖 Agent Hub 连接器在线，也不消耗机器人身份。
 */
function createWechatSendRoute(
  pathname: string,
  deps: WechatSendApiDependencies
): RouteHandler | undefined {
  // 语音发送必须带「当前账号 wxid」：Windows hook 的语音对象需要它。
  // IPC 路径一直有（index.ts 里的 chat.getSelfAccountInfoAsync），HTTP 路径漏了，
  // 表现为 type=voice 一律 SEND_FAILED「无法识别当前微信账号 wxid」。
  // 懒加载，避免 http-server 与 chat-service 形成静态循环依赖。
  const resolveSelfWxid = async (): Promise<string> => {
    try {
      const chat = await import('./services/chat-service')
      const self = await chat.getSelfAccountInfoAsync()
      return String(self?.wxid || '').trim()
    } catch {
      return ''
    }
  }
  if (pathname !== WECHAT_SEND_ROUTE) return undefined

  return withMethods(['POST'], async ({ res, body }) => {
    let payload: unknown
    try {
      payload = JSON.parse(typeof body === 'string' && body.trim() ? body : '{}')
    } catch {
      return sendWechatSendError(res, 400, 'INVALID_REQUEST', '请求体 JSON 解析失败')
    }

    const parsed = parseWechatSendPayload(payload)
    if (!parsed.ok) {
      return sendWechatSendError(res, parsed.status, parsed.code, parsed.message)
    }

    // 发送能力必须在真正投递前确认：否则失败只能等到 runtime 超时后才知道。
    let capability: PersonalWechatSendCapability
    try {
      capability = await deps.getCapability()
    } catch (error) {
      return sendWechatSendError(
        res,
        503,
        'SEND_CAPABILITY_UNAVAILABLE',
        '个人微信发送能力探测失败',
        { reason: error instanceof Error ? error.message : String(error) }
      )
    }
    if (!capability.supported) {
      return sendWechatSendError(
        res,
        503,
        'UNSUPPORTED_PLATFORM',
        capability.message || '当前平台不支持个人微信发送',
        { capabilityStatus: capability.status }
      )
    }
    if (!capability.ready) {
      return sendWechatSendError(
        res,
        503,
        'SEND_CAPABILITY_UNAVAILABLE',
        capability.message || '个人微信发送能力未就绪',
        {
          capabilityStatus: capability.status,
          ...(capability.error ? { reason: capability.error } : {})
        }
      )
    }
    const contentType = parsed.content.type
    if (!capability.capabilities[contentType]) {
      const label = WECHAT_SEND_TYPE_LABELS[contentType] ?? contentType
      return sendWechatSendError(res, 503, 'SEND_NOT_READY', `当前微信发送能力不支持发送${label}`, {
        capabilityStatus: capability.status,
        capabilities: capability.capabilities
      })
    }

    let result: WechatActionResult
    try {
      const fromId = contentType === 'voice' ? await resolveSelfWxid() : ''
      result = await deps.execute({
        origin: 'http_api',
        purpose: `api_${contentType}` as WechatActionRequest['purpose'],
        triggerType: 'user',
        recipient: parsed.recipient,
        content: parsed.content,
        ...(parsed.idempotencyKey ? { idempotencyKey: parsed.idempotencyKey } : {}),
        ...(fromId ? { metadata: { fromId } } : {})
      })
    } catch (error) {
      return sendWechatSendError(res, 500, 'INTERNAL_ERROR', '微信发送执行失败', {
        reason: error instanceof Error ? error.message : String(error)
      })
    }

    const status = wechatActionResultStatus(result)
    sendJson(res, status, {
      success: result.status === 'sent',
      status: result.status,
      actionId: result.actionId,
      recipient: parsed.recipient,
      contentType,
      durationMs: actionDurationMs(result),
      ...(result.errorCode ? { errorCode: result.errorCode } : {}),
      ...(result.reason ? { error: result.reason } : {})
    })
  })
}

/**
 * 发送端点的错误响应保持扁平：Agent 读 `errorCode` 就能分支，
 * 不需要再往 `details` 里翻一层（`sendError` 的通用结构会多包一层）。
 */
function sendWechatSendError(
  res: ServerResponse,
  status: number,
  errorCode: string,
  message: string,
  extra?: Record<string, unknown>
): void {
  sendJson(res, status, {
    success: false,
    errorCode,
    error: message,
    ...(extra || {})
  })
}

function parseJsonBody(body: unknown): unknown {
  if (typeof body !== 'string' || !body.trim()) {
    throw new ScheduledReportApiError(400, 'invalid_request', '请求体不能为空')
  }
  try {
    return JSON.parse(body)
  } catch {
    throw new ScheduledReportApiError(400, 'invalid_request', '请求体 JSON 解析失败')
  }
}

function sendScheduledError(res: ServerResponse, error: unknown): void {
  if (error instanceof ScheduledReportApiError) {
    sendJson(res, error.status, {
      error: error.code,
      message: error.message,
      ...(error.details !== undefined ? { details: error.details } : {})
    })
    return
  }
  safeError('[HttpServer] scheduled report request failed:', error)
  sendJson(res, 500, {
    error: 'internal_error',
    message: '定时日报 API 执行失败'
  })
}

function createScheduledReportApi(options: HttpServerOptions): ScheduledReportApiService {
  return new ScheduledReportApiService({
    service: options.scheduledReportService || scheduledReportService,
    getCapability:
      options.scheduledReportCapabilityProvider ||
      (() => personalWechatCapabilityService.getPersonalWechatSendCapability()),
    listContacts: options.scheduledReportContactsProvider || listContacts,
    isDatabaseReady: options.scheduledReportDatabaseReadyProvider || isReady,
    platform: options.scheduledReportPlatform
  })
}

function createScheduledReportRoute(
  pathname: string,
  api: ScheduledReportApiService
): RouteHandler | undefined {
  if (pathname === WECHAT_SEND_CAPABILITY_ROUTE) {
    return withMethods(['GET'], async ({ req, res }) => {
      if (req.method !== 'GET') return sendError(res, 405, '需要 GET 请求')
      try {
        sendJson(res, 200, { capability: await api.getCapability() })
      } catch (error) {
        sendScheduledError(res, error)
      }
    })
  }

  if (pathname === SCHEDULED_REPORTS_ROUTE) {
    return withMethods(['GET', 'POST'], async ({ req, res, body }) => {
      try {
        if (req.method === 'GET') {
          const tasks = await api.list()
          sendJson(res, 200, { count: tasks.length, tasks })
          return
        }
        if (req.method !== 'POST') {
          sendError(res, 405, '需要 GET 或 POST 请求')
          return
        }
        const task = await api.create(parseJsonBody(body) as ScheduledReportApiCreateRequest)
        sendJson(res, 201, { created: true, task })
      } catch (error) {
        sendScheduledError(res, error)
      }
    })
  }

  const retryPrefix = `${SCHEDULED_REPORTS_ROUTE}/executions/`
  if (pathname.startsWith(retryPrefix)) {
    const segments = pathname.slice(retryPrefix.length).split('/').filter(Boolean)
    if (segments.length !== 2 || segments[1] !== 'retry-send') return undefined
    let executionId: string
    try {
      executionId = decodeURIComponent(segments[0])
    } catch {
      return undefined
    }
    return withMethods(['POST'], async ({ req, res }) => {
      if (req.method !== 'POST') return sendError(res, 405, '需要 POST 请求')
      try {
        const execution = await api.retrySend(executionId)
        sendJson(res, 200, { success: execution.status !== 'failed', execution })
      } catch (error) {
        sendScheduledError(res, error)
      }
    })
  }

  const prefix = `${SCHEDULED_REPORTS_ROUTE}/`
  if (!pathname.startsWith(prefix)) return undefined
  const segments = pathname.slice(prefix.length).split('/').filter(Boolean)
  if (!segments.length || segments.length > 2) return undefined
  let taskId: string
  try {
    taskId = decodeURIComponent(segments[0])
  } catch {
    return undefined
  }
  const action = segments[1]
  if (action && !['enable', 'disable', 'run', 'executions'].includes(action)) return undefined

  const methods: HttpMethod[] = !action
    ? ['GET', 'PATCH', 'DELETE']
    : action === 'executions'
      ? ['GET']
      : ['POST']

  return withMethods(methods, async ({ req, res, body }) => {
    try {
      if (!action && req.method === 'GET') {
        sendJson(res, 200, { task: await api.get(taskId) })
        return
      }
      if (!action && req.method === 'PATCH') {
        const task = await api.update(
          taskId,
          parseJsonBody(body) as ScheduledReportApiUpdateRequest
        )
        sendJson(res, 200, { updated: true, task })
        return
      }
      if (!action && req.method === 'DELETE') {
        sendJson(res, 200, { deleted: true, ...(await api.delete(taskId)) })
        return
      }
      if (action === 'enable' && req.method === 'POST') {
        sendJson(res, 200, { updated: true, task: await api.setEnabled(taskId, true) })
        return
      }
      if (action === 'disable' && req.method === 'POST') {
        sendJson(res, 200, { updated: true, task: await api.setEnabled(taskId, false) })
        return
      }
      if (action === 'run' && req.method === 'POST') {
        const execution = await api.run(taskId)
        sendJson(res, 200, { success: execution.status !== 'failed', execution })
        return
      }
      if (action === 'executions' && req.method === 'GET') {
        const executions = await api.executions(taskId)
        sendJson(res, 200, { count: executions.length, executions })
        return
      }
      sendError(res, 405, '请求方法或定时日报操作不受支持')
    } catch (error) {
      sendScheduledError(res, error)
    }
  })
}

const MEDIA_ROUTE_PREFIX = '/api/v1/media/'
const QUERY_ROUTE_PREFIX = '/api/v1/query/'

function queryStatusCode(status: string): number {
  if (status === 'completed') return 200
  if (status === 'contact_not_found') return 404
  if (status === 'ambiguous_contact') return 409
  if (status === 'knowledge_unavailable') return 503
  if (status === 'voice_model_not_ready' || status === 'voice_transcription_unavailable') return 503
  if (status === 'busy') return 429
  if (status === 'retrieval_incomplete') return 206
  return 400
}

function createQueryRoute(pathname: string, api: LocalQueryApiService): RouteHandler | undefined {
  if (pathname === '/api/v1/query/capabilities') {
    return withMethods(['GET'], ({ res }) => {
      return sendJson(res, 200, api.capabilities())
    })
  }
  type QueryOperationResult =
    | Awaited<ReturnType<LocalQueryApiService['messages']>>
    | Awaited<ReturnType<LocalQueryApiService['search']>>
    | Awaited<ReturnType<LocalQueryApiService['context']>>
    | Awaited<ReturnType<LocalQueryApiService['overview']>>
    | Awaited<ReturnType<LocalQueryApiService['transcribeVoice']>>
  const operations: Record<string, (payload: unknown) => Promise<QueryOperationResult>> = {
    '/api/v1/query/messages': (payload) =>
      api.messages(payload as Parameters<LocalQueryApiService['messages']>[0]),
    '/api/v1/query/search': (payload) =>
      api.search(payload as Parameters<LocalQueryApiService['search']>[0]),
    '/api/v1/query/message-context': (payload) =>
      api.context(payload as Parameters<LocalQueryApiService['context']>[0]),
    '/api/v1/query/conversation-overview': (payload) =>
      api.overview(payload as Parameters<LocalQueryApiService['overview']>[0]),
    '/api/v1/query/voice-transcribe': (payload) =>
      api.transcribeVoice(payload as Parameters<LocalQueryApiService['transcribeVoice']>[0])
  }
  const operation = operations[pathname]
  if (!operation) return undefined
  return withMethods(['POST'], async ({ res, body }) => {
    let payload: unknown
    try { payload = JSON.parse(typeof body === 'string' ? body : '') } catch { return sendError(res, 400, 'invalid_request') }
    if (!payload || typeof payload !== 'object') return sendError(res, 400, 'invalid_request')
    try {
      const result = await operation(payload)
      if ('retryAfterSeconds' in result && typeof result.retryAfterSeconds === 'number') {
        res.setHeader('Retry-After', String(result.retryAfterSeconds))
      }
      return sendJson(res, queryStatusCode(result.status), result)
    } catch (error) {
      return sendError(res, 400, error instanceof Error ? error.message : 'invalid_request')
    }
  })
}

function createMediaRoute(
  mediaProvider: (messageId: string, options?: ReadMediaOptions) => Promise<HttpImageResult>
): RouteHandler {
  return withMethods(['GET', 'HEAD'], async ({ req, res, url }) => {
    const encodedMessageId = url.pathname.slice(MEDIA_ROUTE_PREFIX.length)
    let messageId: string
    try {
      messageId = decodeURIComponent(encodedMessageId)
    } catch {
      return sendError(res, 422, 'messageId 格式无效')
    }
    if (!messageId || messageId.includes('/') || messageId.includes('\\')) {
      return sendError(res, 422, 'messageId 格式无效')
    }
    const downloadParam = url.searchParams.get('download')
    const qualityParam = url.searchParams.get('quality')
    const formatParam = url.searchParams.get('format')
    const options: ReadMediaOptions = {
      downloadOriginal: qualityParam === 'original' || downloadParam === '1',
      allowDownload: downloadParam === '0' ? false : true
    }
    try {
      const result = await mediaProvider(messageId, options)
      if (formatParam === 'json') {
        const size = result.fileSize ?? (result.filePath ? fs.statSync(result.filePath).size : result.buffer?.length || 0)
        return sendJson(res, 200, {
          success: true,
          type: result.kind || 'image',
          mimeType: result.mimeType,
          size,
          ...(result.fileName ? { fileName: result.fileName } : {}),
          ...(result.quality ? { quality: result.quality } : {}),
          ...(result.verification ? { verification: result.verification } : {}),
          ...(result.source ? { source: result.source } : {})
        })
      }
      const size = result.fileSize ?? (result.filePath ? fs.statSync(result.filePath).size : result.buffer?.length || 0)
      if (req.method === 'HEAD') {
        res.writeHead(200, buildMediaHeaders(result, size, res))
        res.end()
        return
      }
      sendBinary(res, 200, result)
    } catch (error) {
      if (error instanceof HttpMediaError) {
        const status =
          error.code === 'NOT_READY'
            ? 503
            : error.code === 'TIMEOUT'
              ? 504
              : error.code === 'NOT_IMAGE'
                ? 422
                : error.code === 'NOT_FOUND'
                  ? 404
                  : 500
        return sendError(res, status, error.message)
      }
      safeError('[HttpServer] media request failed:', error)
      return sendError(res, 500, '媒体读取失败')
    }
  })
}

function createAgentApiService(options: HttpServerOptions): LocalAgentApiService {
  const groupStats = options.groupStatsService || configuredGroupStatsService
  return options.agentApiService || new LocalAgentApiService({
    automationRuleStore,
    automationExecutionLogService,
    listContacts: listContactsAsync,
    isDatabaseReady: isReady,
    getVersion: options.appVersionProvider || getApplicationVersion,
    getPersonalWechatCapability: () =>
      personalWechatCapabilityService.getPersonalWechatSendCapability(),
    getAgentHubStatus: () => agentHubService.getStatus(),
    getGroupExitMonitorState: () => {
      const state = groupExitMonitorService.getState()
      return { ...state, monitoredRoomIds: state.monitoredRoomIds || [] }
    },
    configureGroupExitMonitor: (configuration) =>
      groupExitMonitorService.configure(configuration),
    setGroupExitMonitorRoomIds: (roomIds) => groupExitMonitorService.setMonitoredRoomIds(roomIds),
    setGroupExitMonitorEnabled: (enabled) => groupExitMonitorService.setEnabled(enabled),
    listGroupExitMonitorEvents: (query) => groupExitMonitorService.listEvents(query),
    ...(groupStats ? { getGroupMemberStats: (query) => groupStats.getMemberStats(query) } : {})
  })
}

function sendAgentApiError(res: ServerResponse, error: unknown): void {
  const requestId = String(res.getHeader('X-Request-Id') || '')
  if (error instanceof LocalAgentApiError) {
    sendAgentHttpError(res, error.status, error.code, error.message, error.details)
    return
  }
  if (error instanceof AutomationRulePersistenceError) {
    sendAgentHttpError(res, 500, 'PERSISTENCE_FAILED', '自动化规则未能保存到本地')
    return
  }
  safeError(`[HttpServer requestId=${requestId}] Agent API request failed:`, error)
  sendAgentHttpError(res, 500, 'INTERNAL_ERROR', 'Agent API 请求失败')
}

async function handleAgentApi<T>(
  res: ServerResponse,
  operation: () => Promise<T> | T,
  respond: (value: T) => void
): Promise<void> {
  try {
    respond(await operation())
  } catch (error) {
    sendAgentApiError(res, error)
  }
}

function parseAgentJson(body: unknown): unknown {
  if (typeof body !== 'string' || !body.trim()) {
    throw new LocalAgentApiError(400, 'INVALID_ARGUMENT', '请求体不能为空')
  }
  try {
    return JSON.parse(body)
  } catch {
    throw new LocalAgentApiError(400, 'INVALID_ARGUMENT', '请求体 JSON 格式无效')
  }
}

function createAgentApiRoute(
  pathname: string,
  api: LocalAgentApiService
): RouteHandler | undefined {
  if (pathname === '/api/v1/capabilities') {
    return withMethods(['GET'], ({ res }) =>
      void handleAgentApi(res, () => api.getCapabilities(), (capabilities) =>
        sendJson(res, 200, capabilities)
      )
    )
  }

  const groupExitMonitorPath = '/api/v1/monitors/group-exits'
  if (pathname === groupExitMonitorPath) {
    return withMethods(['GET', 'PATCH'], async ({ req, res, body }) => {
      if (req.method === 'GET') {
        await handleAgentApi(res, () => api.getGroupExitMonitorState(), (state) =>
          sendJson(res, 200, state)
        )
        return
      }
      await handleAgentApi(res, () => api.updateGroupExitMonitor(parseAgentJson(body)), (state) =>
        sendJson(res, 200, state)
      )
    })
  }

  if (pathname === `${groupExitMonitorPath}/events`) {
    return withMethods(['GET'], ({ res, url }) =>
      void handleAgentApi(res, () => api.listGroupExitMonitorEvents(url.searchParams), (result) =>
        sendJson(res, 200, result)
      )
    )
  }

  const groupStatsPrefix = '/api/v1/groups/'
  if (pathname.startsWith(groupStatsPrefix)) {
    const segments = pathname.slice(groupStatsPrefix.length).split('/')
    if (segments.length === 2 && segments[1] === 'member-stats' && segments[0]) {
      let conversationId: string
      try {
        conversationId = decodeURIComponent(segments[0])
      } catch {
        return undefined
      }
      return withMethods(['GET'], ({ res, url }) =>
        void handleAgentApi(
          res,
          () => api.getGroupMemberStats(conversationId, url.searchParams),
          (result) => sendJson(res, 200, result)
        )
      )
    }
  }

  const automationCollection = '/api/v1/automations'
  if (pathname === automationCollection) {
    return withMethods(['GET', 'POST'], async ({ req, res, url, body }) => {
      if (req.method === 'GET') {
        await handleAgentApi(
          res,
          () => api.listAutomations({
            type: url.searchParams.get('type'),
            enabled: url.searchParams.get('enabled')
          }),
          (rules) => sendJson(res, 200, { count: rules.length, rules })
        )
        return
      }
      await handleAgentApi(res, () => api.createAutomation(parseAgentJson(body)), (rule) =>
        sendJson(res, 201, { created: true, rule })
      )
    })
  }

  if (pathname === `${automationCollection}/validate`) {
    return withMethods(['POST'], async ({ res, body }) => {
      await handleAgentApi(res, () => api.validateAutomation(parseAgentJson(body)), (result) =>
        sendJson(res, 200, result)
      )
    })
  }

  if (pathname === `${automationCollection}/executions`) {
    return withMethods(['GET'], ({ res, url }) =>
      void handleAgentApi(res, () => api.listExecutions(url.searchParams), (result) =>
        sendJson(res, 200, result)
      )
    )
  }

  const prefix = `${automationCollection}/`
  if (!pathname.startsWith(prefix)) return undefined
  const segments = pathname.slice(prefix.length).split('/').filter(Boolean)
  if (segments.length < 1 || segments.length > 2) return undefined
  let id: string
  try {
    id = decodeURIComponent(segments[0])
  } catch {
    return undefined
  }
  if (!id || id.includes('/') || id.includes('\\')) return undefined
  const action = segments[1]
  if (action && action !== 'enable' && action !== 'disable') return undefined

  if (action) {
    return withMethods(['POST'], ({ res }) =>
      void handleAgentApi(res, () => api.setAutomationEnabled(id, action === 'enable'), (rule) =>
        sendJson(res, 200, { updated: true, rule })
      )
    )
  }

  return withMethods(['GET', 'PATCH', 'DELETE'], async ({ req, res, body }) => {
    if (req.method === 'GET') {
      await handleAgentApi(res, () => api.getAutomation(id), (rule) =>
        sendJson(res, 200, { rule })
      )
      return
    }
    if (req.method === 'PATCH') {
      await handleAgentApi(
        res,
        () => api.updateAutomation(id, parseAgentJson(body)),
        (rule) => sendJson(res, 200, { updated: true, rule })
      )
      return
    }
    await handleAgentApi(res, () => api.deleteAutomation(id), (result) =>
      sendJson(res, 200, { deleted: true, ...result })
    )
  })
}

const MESSAGE_EVENTS_ROUTE = '/api/v1/events/messages'
const AGENT_TASKS_ROUTE = '/api/v1/agent-tasks'
const DEFAULT_MESSAGE_EVENTS_HEARTBEAT_MS = 15_000
const MESSAGE_EVENTS_MAX_FILTERS = 20

/** SSE 连接句柄：`close` 优雅结束，`destroy` 用于服务停止时强制释放。 */
interface MessageEventStreamHandle {
  close(): void
  destroy(): void
}

function writeSseFrame(
  res: ServerResponse,
  frame: { id?: string; event?: string; data?: unknown }
): boolean {
  try {
    let text = ''
    if (frame.id) text += `id: ${frame.id}\n`
    if (frame.event) text += `event: ${frame.event}\n`
    if (frame.data !== undefined) text += `data: ${JSON.stringify(frame.data)}\n`
    res.write(`${text}\n`)
    return true
  } catch {
    return false
  }
}

/**
 * 解析会话过滤参数。
 *
 * 只接受 `conversation_id` / `conversation_ids`（可重复、可逗号分隔），
 * 值必须是会话 md5 —— 与 `messageRef.c` 同口径。username 不接受：
 * 事件层无法把 username 当作稳定会话标识交给下游。
 */
function parseConversationFilter(url: URL): string[] {
  const raw = [
    ...url.searchParams.getAll('conversation_id'),
    ...url.searchParams.getAll('conversation_ids')
  ]
  const ids: string[] = []
  for (const value of raw) {
    for (const part of value.split(',')) {
      const trimmed = part.trim()
      if (!trimmed) continue
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(trimmed)) {
        throw new Error('会话标识格式无效：需要 conversation md5')
      }
      if (!ids.includes(trimmed)) ids.push(trimmed)
    }
  }
  if (ids.length > MESSAGE_EVENTS_MAX_FILTERS) {
    throw new Error(`conversation_id 最多 ${MESSAGE_EVENTS_MAX_FILTERS} 个`)
  }
  return ids
}

function createMessageEventsRoute(
  pathname: string,
  brokerProvider: () => MessageEventBroker | undefined,
  trackStream: (handle: MessageEventStreamHandle) => () => void,
  heartbeatMs: number
): RouteHandler | undefined {
  if (pathname !== MESSAGE_EVENTS_ROUTE) return undefined

  return withMethods(['GET'], async ({ req, res, url }) => {
    const broker = brokerProvider()
    if (!broker) {
      return sendJson(res, 503, {
        error: 'events_unavailable',
        message: '实时消息事件服务尚未就绪'
      })
    }

    let conversationIds: string[]
    try {
      conversationIds = parseConversationFilter(url)
    } catch (error) {
      return sendError(res, 400, error instanceof Error ? error.message : String(error))
    }

    const headerLastEventId = req.headers['last-event-id']
    const lastEventId =
      (typeof headerLastEventId === 'string' ? headerLastEventId : undefined) ||
      url.searchParams.get('last_event_id') ||
      undefined
    const backfillEnabled = url.searchParams.get('backfill') !== '0'
    const filterMode = conversationIds.length > 0 ? 'conversation' : 'all'

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Request-Id': String(res.getHeader('X-Request-Id') || '')
    })
    res.flushHeaders?.()
    req.socket?.setNoDelay(true)
    // 重连间隔由服务端给出，客户端不必自己猜。
    res.write('retry: 3000\n\n')

    let closed = false
    let subscription: MessageSubscription | null = null
    let heartbeat: ReturnType<typeof setInterval> | null = null
    let untrack: (() => void) | null = null

    const cleanup = (): void => {
      if (closed) return
      closed = true
      if (heartbeat) {
        clearInterval(heartbeat)
        heartbeat = null
      }
      subscription?.close()
      untrack?.()
      try {
        res.end()
      } catch {
        // 连接可能已经被对端关掉，这里只是幂等收尾。
      }
    }

    const destroy = (): void => {
      cleanup()
      try {
        res.destroy()
      } catch {
        // 同上。
      }
    }

    untrack = trackStream({ close: cleanup, destroy })
    req.on('close', cleanup)
    res.on('close', cleanup)
    res.on('error', cleanup)

    try {
      subscription = broker.subscribe(
        { conversationIds, lastEventId, backfill: backfillEnabled },
        {
          onStatus(status: MessageBrokerStatus & { subscriptionId: string }) {
            writeSseFrame(res, {
              event: 'status',
              data: {
                ...status,
                filter: filterMode,
                conversationCount: conversationIds.length,
                heartbeatMs,
                backfill: backfillEnabled ? 'enabled' : 'disabled'
              }
            })
          },
          onEvent(event: MessageEventRecord, origin: 'live' | 'replay' | 'db_backfill') {
            if (closed) return
            if (
              !writeSseFrame(res, {
                id: String(event.seq),
                event: 'message',
                data: { ...event, origin }
              })
            ) {
              cleanup()
            }
          },
          onGap(gap: MessageGap) {
            writeSseFrame(res, { event: 'gap', data: gap })
          },
          onBackfill(report: MessageBackfillReport) {
            // 明确告知客户端这次回补是否被上限截断，不能把部分回补当成全部。
            writeSseFrame(res, { event: 'backfill', data: report })
          }
        }
      )
    } catch (error) {
      writeSseFrame(res, {
        event: 'error',
        data: {
          error: 'too_many_subscribers',
          message: error instanceof Error ? error.message : String(error)
        }
      })
      cleanup()
      return
    }

    let lastDatabase = broker.status().database
    heartbeat = setInterval(() => {
      if (closed) return
      res.write(`: heartbeat ${Date.now()}\n\n`)
      /*
       * 数据库断开/重连不是错误，是订阅状态的一部分：
       * 只在这个状态真的变化时补发一条 status，避免每 15s 刷一次无信息事件。
       */
      const nextDatabase = broker.status().database
      if (nextDatabase !== lastDatabase) {
        lastDatabase = nextDatabase
        writeSseFrame(res, {
          event: 'status',
          data: { ...broker.status(), subscriptionId: subscription?.id ?? '', filter: filterMode }
        })
      }
    }, heartbeatMs)
    heartbeat.unref?.()
  })
}

/** 记录 → 对外视图。`triggerKey` 属于内部幂等键，不对外暴露。 */
function toAgentTaskView(record: AgentTaskRecord): AgentTaskView {
  return {
    id: record.id,
    provider: record.provider,
    conversationId: record.conversationId,
    status: record.status,
    prompt: record.prompt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.submittedAt !== undefined ? { submittedAt: record.submittedAt } : {}),
    ...(record.completedAt !== undefined ? { completedAt: record.completedAt } : {}),
    ...(record.externalMessageId ? { externalMessageId: record.externalMessageId } : {}),
    ...(record.errorKind ? { errorKind: record.errorKind } : {}),
    ...(record.errorMessage ? { errorMessage: record.errorMessage } : {}),
    replies: record.replies
  }
}

function createAgentTaskRoute(
  pathname: string,
  inspectorProvider: () => AgentTaskInspector | undefined
): RouteHandler | undefined {
  if (pathname === AGENT_TASKS_ROUTE) {
    return withMethods(['GET'], ({ res, url }) => {
      const inspector = inspectorProvider()
      if (!inspector) return sendError(res, 503, '任务服务尚未就绪')
      const requested = Number(url.searchParams.get('limit') ?? '20')
      const limit = Number.isFinite(requested)
        ? Math.max(1, Math.min(Math.floor(requested), 100))
        : 20
      const tasks = inspector.list(limit).map(toAgentTaskView)
      sendJson(res, 200, { count: tasks.length, tasks })
    })
  }

  const prefix = `${AGENT_TASKS_ROUTE}/`
  if (!pathname.startsWith(prefix)) return undefined
  const rawId = pathname.slice(prefix.length)
  if (!rawId || rawId.includes('/')) return undefined

  return withMethods(['GET'], ({ res }) => {
    const inspector = inspectorProvider()
    if (!inspector) return sendError(res, 503, '任务服务尚未就绪')
    let id: string
    try {
      id = decodeURIComponent(rawId)
    } catch {
      return sendError(res, 400, '任务 ID 无效')
    }
    const task = inspector.get(id)
    if (!task) return sendError(res, 404, '任务不存在')
    sendJson(res, 200, { task: toAgentTaskView(task) })
  })
}

function requestIdFor(req: IncomingMessage): string {
  const incoming = req.headers['x-request-id']
  return typeof incoming === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(incoming)
    ? incoming
    : crypto.randomUUID()
}

function isAgentApiPath(pathname: string): boolean {
  return pathname === '/api/v1/capabilities' ||
    pathname === '/api/v1/monitors/group-exits' ||
    pathname.startsWith('/api/v1/monitors/group-exits/') ||
    pathname.startsWith('/api/v1/groups/') ||
    pathname === '/api/v1/automations' ||
    pathname.startsWith('/api/v1/automations/')
}

export function startHttpServer(
  host: string = DEFAULT_HTTP_HOST,
  port: number = DEFAULT_HTTP_PORT,
  options: HttpServerOptions = {}
): Promise<HttpServerHandle> {
  const tokenProvider = options.tokenProvider || (() => apiTokenStore.getTokenForAuthentication())
  const mediaProvider = options.mediaProvider || readImageMedia
  const scheduledReportApi = createScheduledReportApi(options)
  const queryApi = options.queryApiService || configuredQueryApiService || new LocalQueryApiService()
  const agentApi = createAgentApiService(options)
  const wechatSendApi: WechatSendApiDependencies = {
    getCapability:
      options.wechatSendCapabilityProvider ||
      (() => personalWechatCapabilityService.getPersonalWechatSendCapability()),
    execute: options.wechatSendExecutor || ((request) => wechatActionGateway.execute(request))
  }
  const messageEventBroker = options.messageEventBroker
    ? () => options.messageEventBroker
    : () => configuredMessageEventBroker
  const messageEventsHeartbeatMs =
    options.messageEventsHeartbeatMs ?? DEFAULT_MESSAGE_EVENTS_HEARTBEAT_MS
  /** 活着的 SSE 连接。`server.close()` 会等长连接自然结束，必须先主动释放。 */
  const eventStreams = new Set<MessageEventStreamHandle>()
  return new Promise((resolve, reject) => {
    const server: Server = http.createServer(async (req, res) => {
      const requestId = requestIdFor(req)
      res.setHeader('X-Request-Id', requestId)
      let agentApiRequest = false
      try {
        const url = new URL(req.url || '/', `http://${host}:${port}`)
        agentApiRequest = isAgentApiPath(url.pathname)
        if (!applyCorsHeaders(req, res)) {
          if (agentApiRequest) {
            return sendAgentHttpError(res, 403, 'FORBIDDEN', 'Origin 不允许访问本地 API')
          }
          return sendError(res, 403, 'Origin 不允许访问本地 API')
        }
        if (req.method === 'OPTIONS') {
          res.writeHead(204)
          return res.end()
        }
        const handler =
          routes[url.pathname] ||
          createAgentApiRoute(url.pathname, agentApi) ||
          createWechatSendRoute(url.pathname, wechatSendApi) ||
          createScheduledReportRoute(url.pathname, scheduledReportApi) ||
          createMessageEventsRoute(
            url.pathname,
            messageEventBroker,
            (handle) => {
              eventStreams.add(handle)
              return () => eventStreams.delete(handle)
            },
            messageEventsHeartbeatMs
          ) ||
          createAgentTaskRoute(url.pathname, () => configuredAgentTaskInspector) ||
          (url.pathname.startsWith(QUERY_ROUTE_PREFIX)
            ? createQueryRoute(url.pathname, queryApi)
            : undefined) ||
          (url.pathname.startsWith(MEDIA_ROUTE_PREFIX)
            ? createMediaRoute(mediaProvider)
            : undefined)
        if (!handler) {
          if (agentApiRequest) {
            return sendAgentHttpError(res, 404, 'NOT_FOUND', `端点不存在: ${url.pathname}`)
          }
          return sendError(res, 404, `端点不存在: ${url.pathname}`)
        }
        if (!handler.allowedMethods.includes(req.method as HttpMethod)) {
          if (agentApiRequest) {
            res.setHeader('Allow', handler.allowedMethods.join(', '))
            return sendAgentHttpError(
              res,
              405,
              'METHOD_NOT_ALLOWED',
              `请求方法不受支持；允许的方法：${handler.allowedMethods.join(', ')}`,
              { allowedMethods: handler.allowedMethods }
            )
          }
          return sendMethodNotAllowed(res, handler.allowedMethods)
        }
        if (url.pathname !== '/api/v1/health' && !isAuthorized(req, tokenProvider())) {
          if (agentApiRequest) {
            return sendAgentHttpError(res, 401, 'UNAUTHORIZED', 'Valid API token required')
          }
          return sendUnauthorized(res)
        }
        let body: string | undefined
        if (req.method && req.method !== 'GET' && req.method !== 'HEAD') {
          body = await readBody(req)
        }
        const ctx: RouteContext = { req, res, url, body }
        await handler(ctx)
      } catch (error) {
        if (error instanceof RequestBodyTooLargeError) {
          res.setHeader('Connection', 'close')
          res.shouldKeepAlive = false
          if (agentApiRequest) {
            sendAgentHttpError(res, 413, 'PAYLOAD_TOO_LARGE', '请求体不能超过 1 MiB')
            return
          }
          sendError(res, 413, '请求体不能超过 1 MiB')
          return
        }
        safeError(`[HttpServer requestId=${requestId}] 请求处理失败:`, error)
        if (!res.headersSent) {
          if (agentApiRequest) {
            sendAgentHttpError(res, 500, 'INTERNAL_ERROR', 'Agent API 请求失败')
            return
          }
          sendError(res, 500, error instanceof Error ? error.message : String(error))
        }
      }
    })

    server.once('error', (error: NodeJS.ErrnoException) => {
      const message =
        error.code === 'EADDRINUSE'
          ? `端口 ${port} 已被占用,请关闭占用进程或在设置中更换端口`
          : error.message
      reject(Object.assign(error, { friendlyMessage: message }))
    })
    server.listen(port, host, () => {
      server.off('error', () => undefined)
      const actualPort = (server.address() as { port: number } | null)?.port ?? port
      safeLog(`[HttpServer] Listening on http://${host}:${actualPort}`)
      resolve({
        host,
        port: actualPort,
        close: () =>
          new Promise<void>((res) => {
            let settled = false
            const finish = (): void => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              res()
            }
            // HTTP keep-alive 或长连接会阻塞 server.close()，退出时主动断开全部连接。
            const timer = setTimeout(finish, 1_500)
            // SSE 是长连接：先按订阅句柄释放，再交给 server.close 收尾。
            for (const stream of eventStreams) stream.destroy()
            eventStreams.clear()
            server.close(() => finish())
            server.closeIdleConnections?.()
            server.closeAllConnections?.()
          })
      })
    })
  })
}

export interface ApiServerState {
  running: boolean
  host: string
  port: number
  error?: string
}

let singleton: HttpServerHandle | null = null
let singletonState: ApiServerState = {
  running: false,
  host: DEFAULT_HTTP_HOST,
  port: DEFAULT_HTTP_PORT
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export const apiServer = {
  isRunning(): boolean {
    return singleton !== null
  },

  getState(): ApiServerState {
    return { ...singletonState }
  },

  async start(
    host: string = DEFAULT_HTTP_HOST,
    port: number = DEFAULT_HTTP_PORT
  ): Promise<ApiServerState> {
    if (singleton) {
      return this.getState()
    }

    const token = apiTokenStore.ensureToken()
    if (!token.success) {
      singletonState = {
        running: false,
        host,
        port,
        error: token.error || 'API Token 安全存储不可用'
      }
      return { ...singletonState }
    }

    const maxAttempts = 4
    let lastError: (NodeJS.ErrnoException & { friendlyMessage?: string }) | null = null
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        singleton = await startHttpServer(host, port, {
          tokenProvider: () => apiTokenStore.getTokenForAuthentication()
        })
        singletonState = {
          running: true,
          host: singleton.host,
          port: singleton.port
        }
        safeLog(`[ApiServer] started on http://${singleton.host}:${singleton.port}`)
        return { ...singletonState }
      } catch (error) {
        lastError = error as NodeJS.ErrnoException & { friendlyMessage?: string }
        if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || attempt === maxAttempts) break
        // Brief wait to let the OS release the port (TIME_WAIT / concurrent dev session).
        await sleep(400 * attempt)
      }
    }

    const message =
      lastError?.friendlyMessage ||
      (lastError instanceof Error ? lastError.message : String(lastError)) ||
      'API 启动失败'
    singletonState = {
      running: false,
      host,
      port,
      error: message
    }
    safeError('[ApiServer] start failed:', message)
    return { ...singletonState }
  },

  async stop(): Promise<ApiServerState> {
    if (!singleton) {
      return this.getState()
    }
    try {
      await singleton.close()
    } catch (error) {
      safeWarn('[ApiServer] close failed:', error)
    }
    singleton = null
    singletonState = { ...singletonState, running: false }
    safeLog('[ApiServer] stopped')
    return { ...singletonState }
  }
}
