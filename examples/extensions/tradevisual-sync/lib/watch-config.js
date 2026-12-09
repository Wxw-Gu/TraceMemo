/**
 * 盯盘转发配置的规范化（与群消息同步的配置完全独立）。
 *
 * 盯盘转发把微信 B 收到的**私聊**推给 trade-visual 盯盘收件接口，由 trade-visual 解析指令、
 * 经 WeChatBot B 回复。坏配置一律回落到「不转发」，不能意外把群聊或自己发的消息推过去。
 */

const { normalizeEndpoint } = require('./config.js')

const MAX_OVERRIDES = 500

const DEFAULT_WATCH_CONFIG = Object.freeze({
  enabled: false,
  /** trade-visual 服务根地址；推送到 `/api/wechat-watch/inbound`。 */
  endpoint: '',
  /** 语音指令先做本机离线转写；关闭后语音只以「[语音]」占位推送。 */
  transcribeVoice: true,
  /** 兜底轮询间隔；新私聊到达时约 3 秒内就会推送。 */
  intervalSeconds: 30,
  /** 兜底轮询只扫最近这么多天内说过话的好友。 */
  activeDays: 3,
  /**
   * wxid → Bot B 发消息时搜索用的好友名。trade-visual 按这个名字建任务、回复和推告警，
   * 必须与 pywechat 在微信 B 里搜到的名字一致（一般是备注，没有备注时是昵称）。
   */
  nameOverrides: {}
})

function clampInt(value, min, max, fallback) {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function normalizeOverrides(raw) {
  const result = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result
  let count = 0
  for (const [key, value] of Object.entries(raw)) {
    const id = String(key || '').trim()
    const name = String(value || '')
      .trim()
      .slice(0, 100)
    if (!id || !name || id.length > 200) continue
    result[id] = name
    count += 1
    if (count >= MAX_OVERRIDES) break
  }
  return result
}

function normalizeWatchConfig(raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return {
    enabled: input.enabled === true,
    endpoint: normalizeEndpoint(input.endpoint),
    transcribeVoice: input.transcribeVoice !== false,
    intervalSeconds: clampInt(
      input.intervalSeconds,
      15,
      3600,
      DEFAULT_WATCH_CONFIG.intervalSeconds
    ),
    activeDays: clampInt(input.activeDays, 1, 30, DEFAULT_WATCH_CONFIG.activeDays),
    nameOverrides: normalizeOverrides(input.nameOverrides)
  }
}

function isWatchRunnable(config) {
  return Boolean(config.enabled && config.endpoint)
}

/**
 * 只有「别人发给我的私聊」才是盯盘指令：群聊、自己发的（包括 Bot B 的回复）、
 * 公众号 / 文件传输助手等系统会话一律不转发。
 */
function isWatchConversation(conversationId) {
  const id = String(conversationId || '')
  if (!id) return false
  if (id.endsWith('@chatroom') || id.endsWith('@openim') || id.endsWith('@im.chatroom'))
    return false
  if (id.startsWith('gh_')) return false
  if (['filehelper', 'weixin', 'fmessage', 'floatbottle', 'medianote', 'newsapp'].includes(id)) {
    return false
  }
  return true
}

module.exports = {
  DEFAULT_WATCH_CONFIG,
  MAX_OVERRIDES,
  normalizeWatchConfig,
  isWatchRunnable,
  isWatchConversation
}
