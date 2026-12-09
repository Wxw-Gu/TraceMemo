/**
 * 同步配置的规范化。配置页与后台共用：任何字段缺失、越界或类型不对都回落到安全默认值，
 * 坏配置不能让后台崩，也不能把同步范围意外放大到「全部会话」。
 */

const ALL_TYPES = ['text', 'link', 'image', 'voice', 'video', 'file', 'sticker', 'system', 'other']
const DEFAULT_TYPES = ['text', 'link', 'image', 'voice', 'video', 'file']
const MAX_GROUPS = 200

const DEFAULT_CONFIG = Object.freeze({
  enabled: false,
  /** trade-visual 服务根地址，如 `http://192.168.1.10:8000`；可带反代前缀。 */
  endpoint: '',
  groups: [],
  types: DEFAULT_TYPES,
  /** 首次同步某个群时回补多少天历史。 */
  backfillDays: 1,
  /** 定时兜底轮询间隔；新消息到达时会提前触发。 */
  intervalSeconds: 60,
  batchSize: 200,
  ocrImages: false,
  transcribeVoice: false
})

function clampInt(value, min, max, fallback) {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

/** 只接受 http(s)；去掉末尾斜杠，保留路径前缀（nginx 反代场景）。 */
function normalizeEndpoint(raw) {
  const text = String(raw || '').trim()
  if (!text) return ''
  let url
  try {
    url = new URL(text)
  } catch {
    return ''
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
  if (url.username || url.password) return ''
  url.search = ''
  url.hash = ''
  return url.toString().replace(/\/+$/, '')
}

function normalizeGroups(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const groups = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const id = String(item.id || '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const name =
      String(item.name || '')
        .trim()
        .slice(0, 200) || id
    groups.push({ id, name })
    if (groups.length >= MAX_GROUPS) break
  }
  return groups
}

function normalizeTypes(raw) {
  if (!Array.isArray(raw)) return [...DEFAULT_TYPES]
  const types = ALL_TYPES.filter((type) => raw.includes(type))
  return types.length ? types : [...DEFAULT_TYPES]
}

function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return {
    enabled: input.enabled === true,
    endpoint: normalizeEndpoint(input.endpoint),
    groups: normalizeGroups(input.groups),
    types: normalizeTypes(input.types),
    backfillDays: clampInt(input.backfillDays, 0, 365, DEFAULT_CONFIG.backfillDays),
    intervalSeconds: clampInt(input.intervalSeconds, 15, 3600, DEFAULT_CONFIG.intervalSeconds),
    batchSize: clampInt(input.batchSize, 1, 500, DEFAULT_CONFIG.batchSize),
    ocrImages: input.ocrImages === true,
    transcribeVoice: input.transcribeVoice === true
  }
}

/** 可以真正开始同步：已启用、地址合法、至少选了一个群。 */
function isRunnable(config) {
  return Boolean(config.enabled && config.endpoint && config.groups.length)
}

module.exports = {
  ALL_TYPES,
  DEFAULT_TYPES,
  DEFAULT_CONFIG,
  MAX_GROUPS,
  normalizeEndpoint,
  normalizeConfig,
  isRunnable
}
