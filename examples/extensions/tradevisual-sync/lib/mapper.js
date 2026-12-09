/**
 * TraceMemo 消息 → trade-visual `wechat.messages` 入库记录的纯映射。
 *
 * 入库接口按 `id` 或 `fingerprint` 去重，所以两者都必须由消息身份**确定性**派生：
 * 同一条消息无论实时触发、断点回补还是重启后重放，算出来都一样，服务端才能幂等跳过。
 *
 * 消息身份取 `conversationId + messageId + 秒级时间戳`：微信 4.x 的 local_id 只在单个
 * message_N.db 分片内唯一，带上 create_time 才能唯一定位（与宿主 wcdb4-client 的约定一致）。
 */

const crypto = require('node:crypto')

const SOURCE = 'tracememo'
/** 固定命名空间：换了它，所有历史记录的 id 都会变，等于全部重新入库。 */
const ID_NAMESPACE = '3b0f8a52-6c1d-4f0e-9a57-5d2e7c1b9f40'
const CN_OFFSET_MS = 8 * 60 * 60 * 1000

const PLACEHOLDERS = {
  image: '[图片]',
  voice: '[语音]',
  video: '[视频]',
  sticker: '[表情]',
  file: '[文件]',
  link: '[链接]',
  system: '[系统消息]',
  other: '[其他消息]'
}

function uuidToBytes(uuid) {
  return Buffer.from(uuid.replace(/-/g, ''), 'hex')
}

/** RFC 4122 UUIDv5（SHA-1，命名空间 + 名称），Python 侧 `uuid.uuid5` 可复算。 */
function uuidV5(name, namespace = ID_NAMESPACE) {
  const hash = crypto
    .createHash('sha1')
    .update(Buffer.concat([uuidToBytes(namespace), Buffer.from(String(name), 'utf8')]))
    .digest()
  const bytes = hash.subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function identityKey(message) {
  const seconds = Math.floor(Number(message.timestamp) / 1000)
  return `${message.conversationId}|${message.messageId}|${seconds}`
}

/** `tm:` 前缀与 WeChatBot 的指纹天然不撞；整段可由身份复算，便于排查。 */
function fingerprintOf(message) {
  return `tm:${crypto.createHash('sha1').update(identityKey(message), 'utf8').digest('hex')}`
}

/** epoch 毫秒 → `2026-12-08T10:30:05+08:00`；入库侧 `parse_message_timestamp` 直接识别。 */
function toShanghaiIso(ms) {
  const shifted = new Date(Math.floor(Number(ms) / 1000) * 1000 + CN_OFFSET_MS)
  return `${shifted.toISOString().slice(0, 19)}+08:00`
}

/**
 * 正文：有文字用文字；媒体消息用占位符，并拼上可选的 OCR / 转写结果，
 * 让图片里的公告、语音里的口述也能被 trade-visual 的全文检索搜到。
 */
function contentOf(message, enrichment) {
  const text = typeof message.text === 'string' ? message.text.trim() : ''
  const type = String(message.type || 'other')
  const extra = enrichment && typeof enrichment.text === 'string' ? enrichment.text.trim() : ''
  if (type === 'text') return text
  const placeholder = PLACEHOLDERS[type] || PLACEHOLDERS.other
  const parts = [placeholder]
  if (text && text !== placeholder) parts.push(text)
  if (extra) parts.push(`${enrichment.label || '内容'}：${extra}`)
  return parts.join(' ')
}

/**
 * @param message  tm.messages.query 返回的消息（或同形状的实时事件）
 * @param group    { id, name }，name 写入 `group_name`
 * @param enrichment 可选 { label, text }：OCR / 语音转写结果
 */
function toIngestRecord(message, group, enrichment) {
  return {
    id: uuidV5(identityKey(message)),
    group: String((group && group.name) || message.conversationId),
    sender: String(message.senderName || message.senderId || (message.isSelf ? '我' : '')),
    content: contentOf(message, enrichment),
    content_type: String(message.type || 'other'),
    timestamp: toShanghaiIso(message.timestamp),
    fingerprint: fingerprintOf(message),
    uploaded: false,
    source: SOURCE
  }
}

function buildPayload(records, nowMs = Date.now()) {
  return {
    source: SOURCE,
    uploaded_at: toShanghaiIso(nowMs),
    count: records.length,
    messages: records
  }
}

module.exports = {
  SOURCE,
  ID_NAMESPACE,
  uuidV5,
  identityKey,
  fingerprintOf,
  toShanghaiIso,
  contentOf,
  toIngestRecord,
  buildPayload
}
