/** 扩展后台进程入口；这个文件**跑在子进程里**，不是主进程：它只负责加载扩展代码、构造受限 SDK、 把请求转成白名单 RPC。 */
import fs from 'node:fs'
import path from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { validateActionInput as validateWithSchema } from '../../shared/extensions/action-schema'
import {
  EXTENSION_HOST_PROTOCOL_VERSION,
  type ExtensionAutomationActionOutput,
  type ExtensionHostActivate,
  type ExtensionHostCall,
  type ExtensionHostCallResult,
  type ExtensionHostEvent,
  type ExtensionHostInboundMessage,
  type ExtensionHostInvocationSource,
  type ExtensionHostPageRequest,
  type ExtensionHostInvokeAction,
  type ExtensionHostTestSend,
  type ExtensionHostOutboundMessage,
  type ExtensionHostRegisterAction,
  type ExtensionHostRoutingMatch,
  type ExtensionHostRoutingExecute
} from '../../shared/extensions/rpc'
import type { ExtensionMessageEvent } from '../../shared/extensions/events'
import type { ExtensionRouteContext } from '../../shared/extensions/routing'

type MessageHandler = (event: ExtensionMessageEvent) => void | Promise<void>

interface RegisteredActionDefinition {
  id: string
  title: string
  description?: string
  inputSchema?: Record<string, unknown>
  handler: (input: Record<string, unknown>) => unknown
}

interface PendingCall {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const pendingCalls = new Map<string, PendingCall>()
const eventHandlers = new Set<MessageHandler>()
const actions = new Map<string, RegisteredActionDefinition>()
const pageHandlers = new Map<string, (params: Record<string, unknown>) => unknown>()
/** 页面请求方法名：小写开头，允许点号分段，长度受限。 */
const PAGE_REQUEST_METHOD = /^[a-z][a-zA-Z0-9]*(?:[._-][a-zA-Z0-9]+){0,3}$/
const PAGE_RESULT_MAX_BYTES = 64 * 1024
let permissions: string[] = []
let activated = false
let extensionDir = ''
let extensionDataDir = ''
let extensionId = process.env.TM_EXTENSION_ID || ''

function post(message: ExtensionHostOutboundMessage): void {
  if (typeof process.send !== 'function') return
  try {
    process.send(message)
  } catch {
    // 父进程已断开；子进程会在 shutdown 或退出时结束。
  }
}

function sendLog(level: 'info' | 'warn' | 'error', message: string): void {
  post({ type: 'log', version: EXTENSION_HOST_PROTOCOL_VERSION, level, message })
}

function requirePermission(permission: string): void {
  if (!permissions.includes(permission)) {
    const error = new Error(`扩展没有 ${permission} 权限`)
    ;(error as Error & { code?: string }).code = 'PERMISSION_DENIED'
    throw error
  }
}

/** 白名单 RPC：扩展只能申请这些能力，且每次都要过权限检查。 */
function callHost(
  method: ExtensionHostCall['method'],
  params: Record<string, unknown>,
  timeoutMs = 8_000
): Promise<unknown> {
  if (!activated) return Promise.reject(new Error('扩展尚未激活'))
  const callId = randomUUID()
  const invocationSource = currentInvocationSource()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingCalls.delete(callId)
      reject(Object.assign(new Error('宿主调用超时'), { code: 'ACTION_TIMEOUT' }))
    }, timeoutMs)
    pendingCalls.set(callId, { resolve, reject, timer })
    post({
      type: 'call',
      version: EXTENSION_HOST_PROTOCOL_VERSION,
      callId,
      method,
      params,
      invocationSource
    })
  })
}

type RoutingRegistration = {
  id: string
  match: (event: ExtensionMessageEvent, context: { timeoutMs: number }) => unknown
  handle: (event: ExtensionMessageEvent, context: ExtensionRouteContext) => unknown
}

const routingRegistrations = new Map<string, RoutingRegistration>()
interface InvocationContext {
  source: ExtensionHostInvocationSource
  routeContext: ExtensionRouteContext | null
}
/** 按异步调用链隔离来源与认领票据，避免并发执行或异步任务互相覆盖。 */
const invocationStorage = new AsyncLocalStorage<InvocationContext>()

function currentInvocationSource(): ExtensionHostInvocationSource {
  return invocationStorage.getStore()?.source ?? 'background'
}

function routeClaimToken(): string | undefined {
  return invocationStorage.getStore()?.routeContext?.claimToken
}

const tm = {
  extension: {
    get id(): string {
      return extensionId
    },
    /** 扩展私有数据目录；下载/生成的媒体应放在这里。 */
    get dataDir(): string {
      return extensionDataDir
    },
    get permissions(): string[] {
      return [...permissions]
    }
  },
  /** 页面 → 同扩展后台的通用请求处理器注册。 */
  page: {
    onRequest(method: string, handler: (params: Record<string, unknown>) => unknown): void {
      const name = String(method || '').trim()
      if (!PAGE_REQUEST_METHOD.test(name)) throw new Error(`页面请求方法名不合法：${name}`)
      if (typeof handler !== 'function') throw new Error('页面请求必须提供 handler')
      if (pageHandlers.has(name)) throw new Error(`页面请求重复注册：${name}`)
      pageHandlers.set(name, handler)
    }
  },
  /** 扩展私有凭据。 */
  secrets: {
    async get(key: string): Promise<string | null> {
      requirePermission('secrets')
      return (await callHost('secrets.get', { key })) as string | null
    },
    async set(key: string, value: string): Promise<void> {
      requirePermission('secrets')
      await callHost('secrets.set', { key, value })
    },
    async delete(key: string): Promise<void> {
      requirePermission('secrets')
      await callHost('secrets.delete', { key })
    },
    async has(key: string): Promise<boolean> {
      requirePermission('secrets')
      return (await callHost('secrets.has', { key })) as boolean
    }
  },
  /**
   * 独占路由协议。注册后该扩展不再走传统广播，必须由宿主在 match 阶段认领后
   * 才会收到 execute；match 内禁止任何副作用（AI / 下载 / 发送 / 通知）。
   */
  routing: {
    registerHandler(registration: RoutingRegistration): () => void {
      const id = String(registration && registration.id ? registration.id : '').trim()
      if (!id) throw new Error('routing.registerHandler 需要 id')
      if (typeof registration.match !== 'function' || typeof registration.handle !== 'function') {
        throw new Error('routing.registerHandler 需要 match 与 handle')
      }
      routingRegistrations.set(id, registration)
      post({
        type: 'routing-registered',
        version: EXTENSION_HOST_PROTOCOL_VERSION,
        id,
        modes: []
      })
      return () => {
        routingRegistrations.delete(id)
      }
    }
  },
  events: {
    on(name: 'message.received', handler: MessageHandler): () => void {
      if (name !== 'message.received' || typeof handler !== 'function') return () => undefined
      eventHandlers.add(handler)
      return () => eventHandlers.delete(handler)
    },
    off(name: 'message.received', handler: MessageHandler): void {
      if (name !== 'message.received') return
      eventHandlers.delete(handler)
    }
  },
  memory: {
    getGroupProfile: (req:Record<string,unknown>)=>callHost('memory.read',{...req,method:'getGroupProfile'}),
    getGroupMemories: (req:Record<string,unknown>)=>callHost('memory.read',{...req,method:'getGroupMemories'}),
    getMemberProfile: (req:Record<string,unknown>)=>callHost('memory.read',{...req,method:'getMemberProfile'}),
    getMemberMemories: (req:Record<string,unknown>)=>callHost('memory.read',{...req,method:'getMemberMemories'}),
    getRelevantContext: (req:Record<string,unknown>)=>callHost('memory.read',{...req,method:'getRelevantContext'}),
  },
  messages: {
    async query(request: {
      conversationId: string
      startTime?: number
      endTime?: number
      limit?: number
      cursor?: string
      order?: 'asc' | 'desc'
      types?: string[]
    }): Promise<{ messages: unknown[]; nextCursor?: string; hasMore?: boolean }> {
      requirePermission('messages.query')
      const result = (await callHost('messages.query', { ...request }, 25_000)) as {
        messages: unknown[]
        nextCursor?: string
        hasMore?: boolean
      }
      return result
    }
  },
  media: {
    async readImage(request: { messageRef: string; quality?: 'original' | 'thumbnail' }) {
      requirePermission('media.read')
      return callHost('media.readImage', { ...request }, 20_000)
    },
    async readVoice(request: { messageRef: string }) {
      requirePermission('media.read')
      return callHost('media.readVoice', { ...request }, 25_000)
    },
    async readVideo(request: { messageRef: string }) {
      requirePermission('media.read')
      return callHost('media.readVideo', { ...request }, 35_000)
    },
    async ocrImage(request: { messageRef: string; language?: string; force?: boolean }) {
      requirePermission('media.ocr')
      return callHost('media.ocrImage', { ...request }, 30_000)
    },
    async transcribeVoice(request: { messageRef: string; force?: boolean; waitMs?: number }) {
      requirePermission('media.transcribe')
      return callHost('media.transcribeVoice', { ...request }, 35_000)
    },
    async analyzeImage(request: { messageRef: string; prompt?: string; force?: boolean }) {
      requirePermission('ai.vision')
      return callHost('media.analyzeImage', { ...request }, 65_000)
    },
    async batch(request: {
      items: Array<{ op: string; messageRef: string; options?: Record<string, unknown> }>
      concurrency?: number
    }) {
      return callHost('media.batch', { ...request }, 120_000)
    }
  },
  render: {
    async htmlToImage(request: {
      html: string
      css?: string
      fileName?: string
      width?: number
      maxHeight?: number
      backgroundColor?: string
      timeoutMs?: number
    }) {
      requirePermission('render.html')
      return callHost('render.htmlToImage', { ...request }, 50_000)
    }
  },
  notifications: {
    async create(request: {
      title: string
      body?: string
      level?: 'info' | 'success' | 'warning' | 'error'
      dedupeKey?: string
      pageId?: string
    }) {
      requirePermission('notifications.create')
      return callHost('notifications.create', { ...request }, 8_000)
    },
    async list() {
      requirePermission('notifications.create')
      const result = (await callHost('notifications.list', {}, 8_000)) as { items?: unknown[] }
      return Array.isArray(result?.items) ? result.items : []
    },
    async markRead(request: { id?: string; all?: boolean } = {}) {
      requirePermission('notifications.create')
      return callHost('notifications.markRead', { ...request }, 8_000)
    }
  },
  wechat: {
    /** 发送文本、图片、视频或语音。 */
    async send(request: {
      type?: 'text' | 'image' | 'video' | 'voice'
      to: string
      text?: string
      path?: string
      voiceId?: string
      at?: Record<string, string>
      dedupeKey?: string
      /** 由宿主签发的认领票据；实时事件内的发送必须带，否则 Gateway 会拒绝。 */
      routeClaimToken?: string
    }) {
      const type =
        request &&
        (request.type === 'image' || request.type === 'video' || request.type === 'voice')
          ? request.type
          : 'text'
      if (type === 'voice') {
        requirePermission('wechat.send.voice')
        return (await callHost(
          'wechat.send.voice',
          {
            to: request.to,
            ...(request.path ? { path: request.path } : {}),
            ...(request.text ? { text: request.text } : {}),
            ...(request.voiceId ? { voiceId: request.voiceId } : {}),
            ...(request.dedupeKey ? { dedupeKey: request.dedupeKey } : {}),
            ...(request.routeClaimToken || routeClaimToken()
              ? { routeClaimToken: request.routeClaimToken || routeClaimToken() }
              : {})
          },
          150_000
        )) as {
          actionId: string
          status: 'sent'
        }
      }
      if (type === 'image' || type === 'video') {
        requirePermission(type === 'video' ? 'wechat.send.video' : 'wechat.send.image')
        return (await callHost(
          type === 'video' ? 'wechat.send.video' : 'wechat.send.image',
          {
            to: request.to,
            path: request.path,
            ...(request.dedupeKey ? { dedupeKey: request.dedupeKey } : {}),
            ...(request.routeClaimToken || routeClaimToken()
              ? { routeClaimToken: request.routeClaimToken || routeClaimToken() }
              : {})
          },
          180_000
        )) as {
          actionId: string
          status: 'sent'
        }
      }
      requirePermission('wechat.send.text')
      return (await callHost(
        'wechat.send.text',
        {
          to: request.to,
          text: request.text,
          ...(request.at ? { at: request.at } : {}),
          ...(request.dedupeKey ? { dedupeKey: request.dedupeKey } : {}),
          ...(request.routeClaimToken || routeClaimToken()
            ? { routeClaimToken: request.routeClaimToken || routeClaimToken() }
            : {})
        },
        20_000
      )) as {
        actionId: string
        status: 'sent'
      }
    }
  },
  ai: {
    async chat(messages: Array<{ role: string; content: string }>) {
      requirePermission('ai.chat')
      return (await callHost('ai.chat', { messages }, 60_000)) as { text: string }
    },
    async analyzeImage(request: { messageRef: string; prompt?: string; force?: boolean }) {
      requirePermission('ai.vision')
      return callHost('media.analyzeImage', { ...request }, 65_000)
    }
  },
  storage: {
    async get(key: string): Promise<unknown> {
      requirePermission('storage')
      return callHost('storage.get', { key })
    },
    async set(key: string, value: unknown): Promise<void> {
      requirePermission('storage')
      await callHost('storage.set', { key, value })
    },
    async remove(key: string): Promise<boolean> {
      requirePermission('storage')
      const result = (await callHost('storage.remove', { key })) as { removed?: boolean }
      return result.removed === true
    },
    async list(): Promise<Array<{ key: string; value: unknown }>> {
      requirePermission('storage')
      const result = (await callHost('storage.list', {})) as {
        entries?: Array<{ key: string; value: unknown }>
      }
      return result.entries ?? []
    }
  },
  automation: {
    registerAction(definition: {
      id: string
      title: string
      description?: string
      inputSchema?: Record<string, unknown>
      handler: (input: Record<string, unknown>) => unknown
    }): void {
      requirePermission('automation.action')
      const id = String(definition?.id || '').trim()
      if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(id)) throw new Error('动作 id 不合法')
      if (typeof definition.handler !== 'function') throw new Error('动作必须提供 handler')
      const title = String(definition.title || id)
        .trim()
        .slice(0, 60)
      if (!title) throw new Error('动作 title 不能为空')
      actions.set(id, {
        id,
        title,
        ...(definition.description
          ? { description: String(definition.description).slice(0, 200) }
          : {}),
        ...(definition.inputSchema ? { inputSchema: definition.inputSchema } : {}),
        handler: definition.handler
      })
      const message: ExtensionHostRegisterAction = {
        type: 'register-action',
        version: EXTENSION_HOST_PROTOCOL_VERSION,
        action: {
          id,
          title,
          ...(definition.description
            ? { description: String(definition.description).slice(0, 200) }
            : {}),
          hasInputSchema: Boolean(definition.inputSchema)
        }
      }
      post(message)
    }
  },
  capabilities: {
    async get(): Promise<unknown> {
      return callHost('capabilities.get', {})
    }
  },
  log: {
    info(message: unknown): void {
      sendLog('info', String(message ?? ''))
    },
    warn(message: unknown): void {
      sendLog('warn', String(message ?? ''))
    },
    error(message: unknown): void {
      sendLog('error', String(message ?? ''))
    }
  }
}

/** 入口文件必须真实位于扩展目录内；符号链接与越界路径都会被拒绝。 */
function resolveBackgroundEntry(dir: string): string | null {
  const manifestPath = path.join(dir, 'manifest.json')
  let manifest: { entrypoints?: { background?: unknown } }
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as typeof manifest
  } catch {
    return null
  }
  const relative = String(manifest.entrypoints?.background || '')
  if (!relative) return null
  const resolved = path.resolve(dir, relative)
  try {
    const realDir = fs.realpathSync(dir)
    const realEntry = fs.realpathSync(resolved)
    const inside = path.relative(realDir, realEntry)
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return null
    return realEntry
  } catch {
    return null
  }
}

function pickExportedActivator(loaded: unknown): ((api: typeof tm) => unknown) | null {
  if (typeof loaded === 'function') return loaded as (api: typeof tm) => unknown
  if (loaded && typeof loaded === 'object') {
    const candidate = (loaded as { activate?: unknown }).activate
    if (typeof candidate === 'function') return candidate as (api: typeof tm) => unknown
  }
  return null
}

async function activate(message: ExtensionHostActivate): Promise<void> {
  extensionId = message.extensionId
  extensionDir = message.extensionDir
  extensionDataDir = message.dataDir
  permissions = Array.isArray(message.permissions) ? message.permissions : []
  const entry = resolveBackgroundEntry(extensionDir)
  if (!entry) {
    post({
      type: 'activated',
      version: EXTENSION_HOST_PROTOCOL_VERSION,
      ok: false,
      error: { code: 'EXTENSION_INVALID_PATH', message: '后台入口文件不合法或不存在' }
    })
    return
  }
  try {
    // 宿主在发送 activate 前已监听 RPC；激活函数需要能立刻读 storage / capabilities。
    activated = true
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const loaded = require(entry) as unknown
    const activator = pickExportedActivator(loaded)
    if (activator) await activator(tm)
    post({ type: 'activated', version: EXTENSION_HOST_PROTOCOL_VERSION, ok: true })
  } catch (error) {
    activated = false
    post({
      type: 'activated',
      version: EXTENSION_HOST_PROTOCOL_VERSION,
      ok: false,
      error: {
        code: 'ACTION_FAILED',
        message: error instanceof Error ? error.message.slice(0, 300) : '扩展激活失败'
      }
    })
  }
}

async function dispatchEvent(message: ExtensionHostEvent): Promise<void> {
  if (!activated) return
  for (const handler of eventHandlers) {
    try {
      await invocationStorage.run({ source: 'event', routeContext: null }, () =>
        withTimeout(Promise.resolve(handler(message.envelope.event)), 10_000)
      )
    } catch (error) {
      sendLog('error', `消息处理失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

/** 与 UI 共用同一套校验规则。 */
function validateActionInput(
  schema: Record<string, unknown> | undefined,
  input: Record<string, unknown>
): void {
  if (!schema) return
  const result = validateWithSchema(schema as never, input)
  if (result.ok) return
  const [key, message] = Object.entries(result.errors)[0] ?? ['参数', '不合法']
  throw new Error(`参数 ${key} ${message}`)
}

async function handlePageRequest(message: ExtensionHostPageRequest): Promise<void> {
  const handler = pageHandlers.get(message.method)
  if (!handler) {
    post({
      type: 'page-result',
      version: EXTENSION_HOST_PROTOCOL_VERSION,
      requestId: message.requestId,
      ok: false,
      error: { code: 'ACTION_FAILED', message: `页面请求未注册：${message.method}` }
    })
    return
  }
  try {
    const raw = await invocationStorage.run({ source: 'page', routeContext: null }, () =>
      withTimeout(
        Promise.resolve(handler(message.params ?? {})),
        Math.max(1_000, Math.min(message.timeoutMs - 500, 90_000))
      )
    )
    // 只允许纯 JSON：函数、循环引用、类实例都在这一步被拒绝。
    const serialized = JSON.stringify(raw ?? null)
    if (new TextEncoder().encode(serialized).length > PAGE_RESULT_MAX_BYTES) {
      throw new Error('页面请求响应超过 64KB')
    }
    post({
      type: 'page-result',
      version: EXTENSION_HOST_PROTOCOL_VERSION,
      requestId: message.requestId,
      ok: true,
      result: JSON.parse(serialized) as unknown
    })
  } catch (error) {
    post({
      type: 'page-result',
      version: EXTENSION_HOST_PROTOCOL_VERSION,
      requestId: message.requestId,
      ok: false,
      error: {
        code: 'ACTION_FAILED',
        message: error instanceof Error ? error.message.slice(0, 200) : '页面请求失败'
      }
    })
  }
}

async function invokeAction(message: ExtensionHostInvokeAction): Promise<void> {
  const definition = actions.get(message.actionId)
  if (!definition) {
    post({
      type: 'action-result',
      version: EXTENSION_HOST_PROTOCOL_VERSION,
      requestId: message.requestId,
      ok: false,
      error: { code: 'ACTION_FAILED', message: `动作不存在：${message.actionId}` }
    })
    return
  }
  try {
    validateActionInput(definition.inputSchema, message.input)
    const raw = await invocationStorage.run({ source: 'action', routeContext: null }, () =>
      withTimeout(
        Promise.resolve(definition.handler(message.input)),
        Math.max(1_000, Math.min(message.timeoutMs - 500, 60_000))
      )
    )
    const output = normalizeActionOutput(raw)
    post({
      type: 'action-result',
      version: EXTENSION_HOST_PROTOCOL_VERSION,
      requestId: message.requestId,
      ok: output.success,
      output,
      ...(output.success
        ? {}
        : {
            error: { code: 'ACTION_FAILED' as const, message: output.error || '扩展动作返回失败' }
          })
    })
  } catch (error) {
    post({
      type: 'action-result',
      version: EXTENSION_HOST_PROTOCOL_VERSION,
      requestId: message.requestId,
      ok: false,
      error: {
        code:
          error instanceof Error && /超时/.test(error.message) ? 'ACTION_TIMEOUT' : 'ACTION_FAILED',
        message: error instanceof Error ? error.message.slice(0, 300) : '扩展动作执行失败'
      }
    })
  }
}

function normalizeActionOutput(raw: unknown): ExtensionAutomationActionOutput {
  if (!raw || typeof raw !== 'object') {
    return { success: false, error: '动作必须返回对象' }
  }
  const value = raw as Partial<ExtensionAutomationActionOutput>
  const reply = value.reply
  const hasReply =
    reply && reply.type === 'text' && typeof reply.text === 'string' && reply.text.trim().length > 0
  return {
    success: value.success !== false,
    ...(value.output && typeof value.output === 'object' ? { output: value.output } : {}),
    ...(hasReply
      ? {
          reply: {
            type: 'text' as const,
            text: reply!.text.trim().slice(0, 2_000),
            ...(reply!.at && typeof reply!.at === 'object' ? { at: reply!.at } : {})
          }
        }
      : {}),
    ...(typeof value.error === 'string' && value.error.trim()
      ? { error: value.error.trim().slice(0, 300) }
      : {})
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('扩展处理超时')), timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

process.on('message', (raw: unknown) => {
  if (!raw || typeof raw !== 'object') return
  const message = raw as ExtensionHostInboundMessage
  if (message.version !== EXTENSION_HOST_PROTOCOL_VERSION) return
  switch (message.type) {
    case 'activate':
      void activate(message)
      return
    case 'event':
      void dispatchEvent(message)
      return
    case 'invoke-action':
      void invokeAction(message)
      return
    case 'test-send':
      // 旧协议：只有抖音扩展认这个入口。新代码统一走 page-request。
      if (extensionId !== 'com.example.douyin-sender') return
      void dispatchTestSend(message)
      return
    case 'page-request':
      void handlePageRequest(message)
      return
    case 'routing-match':
      void handleRoutingMatch(message)
      return
    case 'routing-execute':
      void handleRoutingExecute(message)
      return
    case 'call-result': {
      const result = message as ExtensionHostCallResult
      const pending = pendingCalls.get(result.callId)
      if (!pending) return
      clearTimeout(pending.timer)
      pendingCalls.delete(result.callId)
      if (result.ok) {
        pending.resolve(result.result)
      } else {
        pending.reject(
          Object.assign(new Error(result.error?.message || '宿主调用失败'), {
            code: result.error?.code || 'ACTION_FAILED'
          })
        )
      }
      return
    }
    case 'shutdown':
      process.exit(0)
  }
})

/**
 * 阶段一。任何异常都按"未认领"回执，绝不让 match 里的错误影响其他扩展；
 * 超时由宿主兜底，这里也再套一层，避免扩展卡死整条链路。
 */
async function handleRoutingMatch(message: ExtensionHostRoutingMatch): Promise<void> {
  const registration = firstRoutingRegistration()
  if (!registration) {
    post({
      type: 'routing-match-result',
      version: EXTENSION_HOST_PROTOCOL_VERSION,
      requestId: message.requestId,
      ok: false,
      error: { code: 'ROUTING_NOT_SUPPORTED', message: '扩展未注册路由处理器' }
    })
    return
  }
  try {
    const verdict = (await withTimeout(
      Promise.resolve(registration.match(message.event, { timeoutMs: message.timeoutMs })),
      Math.max(50, message.timeoutMs)
    )) as { claim?: unknown; reason?: unknown } | undefined
    // 只写 reason 却漏写 claim 字段时提醒一次；显式返回 claim: false 属正常拒绝理由。
    if (
      verdict &&
      verdict.claim === undefined &&
      typeof verdict.reason === 'string' &&
      verdict.reason
    ) {
      console.warn(
        `[ExtensionRouting] ${extensionId} 的 match 返回了 reason 但缺少 claim 字段，按未认领处理`
      )
    }
    post({
      type: 'routing-match-result',
      version: EXTENSION_HOST_PROTOCOL_VERSION,
      requestId: message.requestId,
      ok: true,
      claim: verdict ? verdict.claim === true : false,
      reason: verdict && typeof verdict.reason === 'string' ? verdict.reason.slice(0, 200) : ''
    })
  } catch (error) {
    post({
      type: 'routing-match-result',
      version: EXTENSION_HOST_PROTOCOL_VERSION,
      requestId: message.requestId,
      ok: false,
      error: {
        code: 'MATCH_FAILED',
        message: error instanceof Error ? error.message.slice(0, 200) : '匹配失败'
      }
    })
  }
}

/** 阶段二。通过 AsyncLocalStorage 沿异步调用链传播认领上下文，不因并发或异步任务清空。 */
async function handleRoutingExecute(message: ExtensionHostRoutingExecute): Promise<void> {
  const registration = firstRoutingRegistration()
  if (!registration) {
    post({
      type: 'routing-execute-result',
      version: EXTENSION_HOST_PROTOCOL_VERSION,
      requestId: message.requestId,
      ok: false,
      error: { code: 'ROUTING_NOT_SUPPORTED', message: '扩展未注册路由处理器' }
    })
    return
  }
  try {
    await invocationStorage.run({ source: 'route', routeContext: message.context }, () =>
      withTimeout(
        Promise.resolve(registration.handle(message.event, message.context)),
        Math.max(1_000, message.timeoutMs)
      )
    )
    post({
      type: 'routing-execute-result',
      version: EXTENSION_HOST_PROTOCOL_VERSION,
      requestId: message.requestId,
      ok: true
    })
  } catch (error) {
    post({
      type: 'routing-execute-result',
      version: EXTENSION_HOST_PROTOCOL_VERSION,
      requestId: message.requestId,
      ok: false,
      error: {
        code: 'ROUTE_EXECUTE_FAILED',
        message: error instanceof Error ? error.message.slice(0, 200) : '执行失败'
      }
    })
  }
}

function firstRoutingRegistration(): RoutingRegistration | null {
  for (const registration of routingRegistrations.values()) return registration
  return null
}

async function dispatchTestSend(message: ExtensionHostTestSend): Promise<void> {
  const handler = (
    globalThis as typeof globalThis & {
      __tmTestSend?: (params: Record<string, unknown>) => Promise<unknown>
    }
  ).__tmTestSend
  if (!handler) {
    post({
      type: 'test-result',
      version: EXTENSION_HOST_PROTOCOL_VERSION,
      requestId: message.requestId,
      ok: false,
      error: { code: 'ACTION_FAILED', message: '测试处理器不可用' }
    })
    return
  }
  try {
    const result = await invocationStorage.run({ source: 'test', routeContext: null }, () =>
      handler(message.params)
    )
    post({
      type: 'test-result',
      version: EXTENSION_HOST_PROTOCOL_VERSION,
      requestId: message.requestId,
      ok: true,
      result
    })
  } catch (error) {
    post({
      type: 'test-result',
      version: EXTENSION_HOST_PROTOCOL_VERSION,
      requestId: message.requestId,
      ok: false,
      error: {
        code: 'ACTION_FAILED',
        message: error instanceof Error ? error.message : '测试任务失败'
      }
    })
  }
}

process.on('uncaughtException', (error) => {
  sendLog('error', `未捕获异常：${error.message}`)
  process.exit(1)
})

process.on('unhandledRejection', (reason) => {
  sendLog(
    'warn',
    `未处理的 Promise 拒绝：${reason instanceof Error ? reason.message : String(reason)}`
  )
})

// 让宿主知道进程已就绪，可以发 activate。必须在监听器之后发送。
post({ type: 'ready', version: EXTENSION_HOST_PROTOCOL_VERSION })
