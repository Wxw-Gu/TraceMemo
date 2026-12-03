'use strict'

/** 群聊机器人后台入口壳：核心逻辑由 lib/bot-engine 承载，并内置按需图片/语音解析适配。 */

let engine = null
try {
  engine = require('../lib/bot-engine')
} catch {
  engine = null
}

function hasGrantedPermission(tm, permission) {
  const perms = tm && tm.extension && Array.isArray(tm.extension.permissions)
    ? tm.extension.permissions
    : []
  return perms.includes(permission)
}

/** 按需将图片或语音消息解析为可供机器人理解的纯文本摘要，缺权限或失败时安全降级为 null。 */
async function resolveIncomingMediaText(tm, event, options = {}) {
  if (!event || typeof event !== 'object') return null
  if (event.type === 'text') {
    const text = String(event.text || '').trim()
    return text ? { text, source: 'text' } : null
  }
  const messageRef = String(event.messageRef || '').trim()
  if (!messageRef || !tm || !tm.media) return null

  if (event.type === 'image') {
    const imageMode = options.imageMode || 'ocr'
    if (imageMode === 'off') return null

    if (imageMode === 'vision' && hasGrantedPermission(tm, 'ai.vision')) {
      try {
        const analyzed = await tm.media.analyzeImage({ messageRef })
        const parts = [analyzed && analyzed.description, analyzed && analyzed.ocrText]
          .map((item) => String(item || '').trim())
          .filter(Boolean)
        if (parts.length > 0) {
          return { text: `[图片内容] ${parts.join('；')}`, source: 'image_vision' }
        }
      } catch {
        // 视觉理解失败时降级到本地 OCR。
      }
    }

    if (hasGrantedPermission(tm, 'media.ocr')) {
      try {
        const ocr = await tm.media.ocrImage({ messageRef })
        const ocrText = String((ocr && ocr.text) || '').trim()
        if (ocrText) {
          return { text: `[图片文字] ${ocrText}`, source: 'image_ocr' }
        }
      } catch {
        // 本地 OCR 不可用时继续尝试可选视觉回退。
      }
    }

    if (options.visionFallback === true && hasGrantedPermission(tm, 'ai.vision')) {
      try {
        const analyzed = await tm.media.analyzeImage({ messageRef })
        const desc = String((analyzed && analyzed.description) || '').trim()
        if (desc) return { text: `[图片内容] ${desc}`, source: 'image_vision' }
      } catch {
        return null
      }
    }
    return null
  }

  if (event.type === 'voice') {
    if (options.voiceTranscribeEnabled === false) return null
    if (!hasGrantedPermission(tm, 'media.transcribe')) return null
    try {
      const result = await tm.media.transcribeVoice({
        messageRef,
        waitMs: Number(options.voiceWaitMs) > 0 ? Number(options.voiceWaitMs) : 12_000
      })
      if (result && result.state === 'transcribed' && String(result.transcript || '').trim()) {
        return {
          text: `[语音转文字] ${String(result.transcript).trim()}`,
          source: 'voice_transcript'
        }
      }
    } catch {
      return null
    }
  }
  return null
}

function registerFallbackHandlers(tm) {
  if (!tm || !tm.page || typeof tm.page.onRequest !== 'function') return
  const unavailable = async () => {
    throw new Error('当前功能暂不可用')
  }
  tm.page.onRequest('previewReply', unavailable)
  tm.page.onRequest('refreshGroupMemory', unavailable)
  tm.page.onRequest('testSend', unavailable)
}

const GROUP_BOT_SKIP_REASONS = {
  disabled: '未触发：机器人总开关未开启',
  not_group_peer: '未触发：仅处理群聊他人消息',
  non_text: '未触发：不支持该消息类型',
  delegated_to_douyin_sender: '未触发：抖音链接交由抖音搬运处理',
  group_not_enabled: '未触发：会话未开启机器人',
  direct_cooldown: '未触发：群聊冷却中',
  trigger_not_matched: '未触发：未满足 @ 我或唤醒词条件',
  ambient_zero_chance: '未触发：自然接话概率为 0',
  ambient_cooldown: '未触发：自然接话冷却中',
  ambient_skipped_by_chance: '未触发：自然接话未命中随机概率'
}

/** 包装 events.on 以捕获运行时注册的消息处理器，使独占路由 handle 能直接驱动回复。 */
function wrapApiForRuntime(api, runtimeHandlers) {
  if (!api || !api.events || typeof api.events.on !== 'function') return api
  return {
    ...api,
    events: {
      ...api.events,
      on(name, handler) {
        if (name === 'message.received' && typeof handler === 'function') {
          runtimeHandlers.push(handler)
        }
        return api.events.on(name, handler)
      }
    }
  }
}

/** 兜底路由：独占路由开启时宿主只调 handle 不广播 events.on，因此直接驱动捕获的处理器。 */
function registerRoutingHandler(api, runtimeHandlers) {
  if (!api || !api.routing || typeof api.routing.registerHandler !== 'function') return
  if (!engine || typeof engine.evaluateIncomingMessage !== 'function') return
  api.routing.registerHandler({
    id: 'group-reply',
    match: async (event) => {
      if (typeof engine.activateBotRuntime !== 'function') {
        return { claim: false, reason: '模板壳未接入回复运行时' }
      }
      let raw = null
      try {
        raw = await api.storage.get('config')
      } catch {
        return null
      }
      const config = engine.normalizeBotConfig(raw)
      const evalConfig =
        event && event.ignoreConversationScope === true
          ? {
              ...config,
              groups: {
                ...(config.groups || {}),
                [event.conversationId]: {
                  enabled: true,
                  personaId: config.defaultPersonaId
                }
              }
            }
          : config
      const verdict = engine.evaluateIncomingMessage(
        event,
        evalConfig,
        event && event.simulated === true ? { now: Date.now(), lastReplyAt: 0 } : { now: Date.now() }
      )
      if (!verdict || verdict.shouldReply !== true) {
        return {
          claim: false,
          reason: GROUP_BOT_SKIP_REASONS[verdict && verdict.reason] || '未触发：不符合回复条件'
        }
      }
      return { claim: true, reason: `触发条件：${verdict.reason || 'unknown'}` }
    },
    handle: async (event, context) => {
      if (!runtimeHandlers.length) {
        api.log.warn(`群聊机器人认领消息 ${event.eventId}，但未注册消息处理运行时`)
        return
      }
      for (const handler of runtimeHandlers) {
        await handler(event, context)
      }
    }
  })
}

function activate(api) {
  const runtimeHandlers = []
  if (engine && typeof engine.activateBotRuntime === 'function') {
    const wrapped = wrapApiForRuntime(api, runtimeHandlers)
    const runtime = engine.activateBotRuntime(wrapped, { resolveIncomingMediaText })
    if (runtime && typeof runtime.handleIncomingMessage === 'function' && runtimeHandlers.length === 0) {
      runtimeHandlers.push((event, context) => runtime.handleIncomingMessage(event, context))
    }
  } else {
    registerFallbackHandlers(api)
    if (api && api.log && typeof api.log.warn === 'function') {
      api.log.warn('群聊机器人回复运行时未接入，当前为模板壳模式')
    }
  }
  registerRoutingHandler(api, runtimeHandlers)
  if (api && api.log && typeof api.log.info === 'function') {
    api.log.info('群聊机器人已启动')
  }
}

activate.resolveIncomingMediaText = resolveIncomingMediaText
module.exports = activate
