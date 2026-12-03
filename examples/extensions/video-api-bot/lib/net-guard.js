'use strict'

/**
 * 出站地址安全判定：只允许 HTTPS，并拒绝任何解析到私网的目标。
 *
 * 这里判错一次，扩展就能被群消息诱导去访问本机或内网服务（SSRF）。
 */

const MAX_URL_LENGTH = 2_048

const PRIVATE_V4_BLOCKS = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
]

function ipv4ToInt(address) {
  const parts = String(address).split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const numeric = Number(part)
    if (numeric > 255) return null
    value = value * 256 + numeric
  }
  return value
}

function isPrivateIpv4(address) {
  const value = ipv4ToInt(address)
  if (value === null) return true
  for (const [base, bits] of PRIVATE_V4_BLOCKS) {
    const baseValue = ipv4ToInt(base)
    const size = 2 ** (32 - bits)
    if (value >= baseValue && value < baseValue + size) return true
  }
  return false
}

/** 只做字面量判断；域名必须由调用方再走 DNS 校验。 */
function isPrivateHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!host) return true
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return isPrivateIpv4(host)
  if (host.includes(':')) {
    if (host === '::1' || host === '::') return true
    if (/^f[cd][0-9a-f]{2}:/.test(host)) return true
    if (/^fe[89ab][0-9a-f]:/.test(host)) return true
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(host)
    if (mapped) return isPrivateIpv4(mapped[1])
    return false
  }
  return false
}

function parseHttpsUrl(raw) {
  const text = String(raw === null || raw === undefined ? '' : raw).trim()
  if (!text || text.length > MAX_URL_LENGTH) return null
  let parsed = null
  try {
    parsed = new URL(text)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null
  if (!parsed.hostname) return null
  return parsed
}

module.exports = {
  MAX_URL_LENGTH,
  isPrivateIpv4,
  isPrivateHostname,
  parseHttpsUrl
}
