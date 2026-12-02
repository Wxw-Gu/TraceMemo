import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const EXTENSION_ID = 'com.example.smart-monitor'

const ALL_PERMISSIONS = [
  'messages.subscribe',
  'messages.query',
  'media.read',
  'media.ocr',
  'media.transcribe',
  'ai.chat',
  'ai.vision',
  'notifications.create',
  'contacts.list',
  'storage'
]

const NOT_IMPORTANT = JSON.stringify({
  important: false,
  priority: 'normal',
  category: 'other',
  title: '',
  summary: '',
  reason: ''
})

const IMPORTANT = JSON.stringify({
  important: true,
  priority: 'urgent',
  category: 'incident',
  title: '线上故障需要处理',
  summary: '张三报告数据库宕机',
  reason: '提到故障并要求尽快处理',
  announcement: 'none'
})

function clone(value) {
  return value === undefined ? undefined : structuredClone(value)
}

/** 宿主 SDK 的最小替身：行为由 `state` 控制，所有调用计入 `calls`。 */
export function createFakeTm(options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fixture-smart-monitor-'))
  const storage = new Map()
  if (options.config) storage.set('config', clone(options.config))
  const notifications = new Map()
  const handlers = []
  let notificationSeq = 0
  const calls = {
    ai: 0,
    ocr: 0,
    transcribe: 0,
    vision: 0,
    query: 0,
    batch: 0,
    send: 0,
    created: [],
    markRead: [],
    list: 0
  }
  const state = {
    aiConfigured: options.aiConfigured !== false,
    aiReply: IMPORTANT,
    ocrText: '提交截止时间',
    ocrCached: false,
    transcribe: { state: 'transcribed', transcript: '今天截止，请尽快回复' },
    queryResults: [],
    ...options.state
  }
  const permissions = options.permissions || [...ALL_PERMISSIONS]
  const tm = {
    extension: { id: EXTENSION_ID, dataDir, permissions },
    storage: {
      get: async (key) => (storage.has(key) ? clone(storage.get(key)) : null),
      set: async (key, value) => {
        storage.set(key, clone(value))
      },
      remove: async (key) => storage.delete(key),
      list: async () => [...storage.entries()].map(([key, value]) => ({ key, value }))
    },
    events: {
      on: (name, handler) => {
        handlers.push(handler)
        return () => undefined
      },
      off: () => undefined
    },
    page: { onRequest: () => undefined },
    messages: {
      query: async (request) => {
        calls.query += 1
        const next = state.queryResults.shift()
        return next ? next(request) : { messages: [], hasMore: false }
      }
    },
    media: {
      ocrImage: async () => {
        calls.ocr += 1
        if (state.ocrError) throw Object.assign(new Error('ocr failed'), { code: state.ocrError })
        return {
          messageRef: 'tmref1_fixture',
          text: state.ocrText,
          language: 'zh',
          engine: 'fixture-ocr',
          cached: state.ocrCached === true
        }
      },
      transcribeVoice: async (request) => {
        calls.transcribe += 1
        const outcome = typeof state.transcribe === 'function' ? state.transcribe(calls.transcribe, request) : state.transcribe
        if (outcome.throw) throw outcome.throw
        return {
          messageRef: 'tmref1_fixture',
          state: outcome.state,
          transcript: outcome.transcript,
          cached: outcome.cached === true,
          error: outcome.error
        }
      },
      batch: async (request) => {
        calls.batch += 1
        return {
          results: request.items.map((item, index) => ({
            index,
            ok: true,
            op: item.op,
            messageRef: item.messageRef,
            result:
              item.op === 'ocrImage'
                ? { text: state.ocrText }
                : { state: 'transcribed', transcript: state.transcribe.transcript }
          }))
        }
      },
      readImage: async () => ({
        previewUrl: `tm-extension://${EXTENSION_ID}/_data/media-cache/fixture.png`,
        cached: false
      })
    },
    ai: {
      chat: async (messages) => {
        calls.ai += 1
        const reply = typeof state.aiReply === 'function' ? state.aiReply(messages) : state.aiReply
        if (reply instanceof Error) throw reply
        return { text: reply }
      },
      analyzeImage: async () => {
        calls.vision += 1
        return { description: 'fixture-vision-description', cached: false }
      }
    },
    notifications: {
      create: async (request) => {
        calls.created.push(request)
        const existing = [...notifications.values()].find((item) => item.dedupeKey === request.dedupeKey)
        if (existing) {
          Object.assign(existing, request)
          return { id: existing.id, deduped: true, createdAt: 1 }
        }
        const id = `ntf-${(notificationSeq += 1)}`
        notifications.set(id, { id, extensionId: EXTENSION_ID, read: false, createdAt: 1, updatedAt: 1, ...request })
        return { id, deduped: false, createdAt: 1 }
      },
      list: async () => {
        calls.list += 1
        return [...notifications.values()].map((item) => ({ ...item }))
      },
      markRead: async (request) => {
        calls.markRead.push(request)
        let changed = 0
        for (const item of notifications.values()) {
          if (item.read) continue
          if (request.all || item.id === request.id) {
            item.read = true
            changed += 1
          }
        }
        return { changed }
      }
    },
    capabilities: {
      get: async () => ({
        extensionId: EXTENSION_ID,
        enabled: true,
        permissions: [...permissions],
        platform: 'darwin',
        databaseReady: true,
        send: { supported: false, ready: false, canSendText: false, canSendImage: false, canSendVideo: false, licensed: false, message: 'fixture' },
        ai: { configured: state.aiConfigured, modelName: 'fixture-model' }
      })
    },
    wechat: {
      send: async () => {
        calls.send += 1
        throw new Error('监控扩展不应发送消息')
      }
    },
    log: { info: () => undefined, warn: () => undefined, error: () => undefined }
  }
  return {
    tm,
    dataDir,
    storage,
    notifications,
    calls,
    state,
    handlers,
    emit: (event) => {
      for (const handler of handlers) handler(event)
    }
  }
}

export function buildEvent(overrides = {}) {
  return {
    eventId: 'fixture-event-1',
    messageRef: 'tmref1_fixture',
    accountId: 'fixture-account',
    conversationId: 'fixture-room@chatroom',
    messageId: 'fixture-message-1',
    senderId: 'wxid_member',
    senderName: '张三',
    isGroup: true,
    isSelf: false,
    type: 'text',
    text: '线上出现紧急故障',
    mentionsMe: false,
    timestamp: Date.now(),
    ...overrides
  }
}

export function buildConfig(overrides = {}) {
  return {
    configVersion: 1,
    enabled: true,
    rules: [
      {
        id: 'rule-urgent',
        name: '紧急提醒',
        mode: 'keyword',
        conversationIds: ['fixture-room@chatroom'],
        keywords: ['紧急', '故障'],
        level: 'urgent'
      }
    ],
    settings: {},
    groupNames: { 'fixture-room@chatroom': '产品测试群' },
    ...overrides
  }
}

/** 覆盖当前本地时间的免打扰窗口，避免测试依赖运行时刻。 */
export function quietWindowAroundNow() {
  const now = new Date()
  const start = new Date(now.getTime() - 3600_000)
  const end = new Date(now.getTime() + 3600_000)
  const clock = (date) => `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  return { enabled: true, start: clock(start), end: clock(end) }
}
