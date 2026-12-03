'use strict'

/**
 * 接口参数只来自分类配置；群消息只用来命中触发词，永远不会拼进请求地址。
 * 响应形态按实际返回分三类处理：直接二进制、302 跳转、JSON 包裹地址。
 */

const { isPrivateHostname, parseHttpsUrl } = require('./net-guard')

const MAX_TEMPLATE_LENGTH = 300
const MAX_SNIPPET_LENGTH = 120

function providerError(code, message, extra = {}) {
  const error = new Error(message)
  error.code = code
  Object.assign(error, extra)
  return error
}

function sanitizeSnippet(input) {
  return String(input === null || input === undefined ? '' : input)
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SNIPPET_LENGTH)
}

function validateCustomTemplate(template) {
  const text = String(template === null || template === undefined ? '' : template).trim()
  if (!text) return { ok: false, errors: ['自定义来源需要填写地址模板'], origin: '' }
  if (text.length > MAX_TEMPLATE_LENGTH) {
    return { ok: false, errors: ['地址模板过长'], origin: '' }
  }
  const occurrences = text.split('{msg}').length - 1
  if (occurrences !== 1) {
    return { ok: false, errors: ['地址模板必须包含且只包含一个 {msg} 占位符'], origin: '' }
  }
  const marker = '__tmmsgplaceholder__'
  const probe = parseHttpsUrl(text.replace('{msg}', marker))
  if (!probe) {
    return { ok: false, errors: ['地址模板必须是 https 地址，且不能带账号密码'], origin: '' }
  }
  if (isPrivateHostname(probe.hostname)) {
    return { ok: false, errors: ['地址模板不能指向本机或内网地址'], origin: '' }
  }
  if (!probe.pathname.includes(marker) && !probe.search.includes(marker)) {
    return { ok: false, errors: ['{msg} 只能出现在路径或查询参数中'], origin: '' }
  }
  return { ok: true, errors: [], origin: probe.origin, hostname: probe.hostname }
}

function buildCustomUrl(template, apiParam) {
  const checked = validateCustomTemplate(template)
  if (!checked.ok) throw providerError('PROVIDER_NOT_CONFIGURED', checked.errors[0])
  const param = String(apiParam || '').trim()
  if (!param) throw providerError('INVALID_CATEGORY', '分类缺少接口参数')
  const filled = String(template).trim().replace('{msg}', encodeURIComponent(param))
  const parsed = parseHttpsUrl(filled)
  if (!parsed) throw providerError('INVALID_PROVIDER_URL', '填写后的地址不是合法的 https 地址')
  if (parsed.origin !== checked.origin) {
    throw providerError('INVALID_PROVIDER_URL', '接口参数不能改变请求的主机')
  }
  if (isPrivateHostname(parsed.hostname)) {
    throw providerError('INVALID_PROVIDER_URL', '请求地址不能指向本机或内网')
  }
  return parsed.toString()
}

function resolveEndpoint({ category, config }) {
  const template = String((config && config.customTemplate) || '').trim()
  return { url: buildCustomUrl(template, category && category.apiParam), source: 'custom' }
}

/** JSON 形态没有统一 schema：只接受 https 地址，禁止从任意字段里取私网链接。 */
function extractVideoUrl(payload, depth = 0) {
  if (depth > 4 || payload === null || payload === undefined) return ''
  if (typeof payload === 'string') {
    const text = payload.trim()
    if (!text) return ''
    if (text.startsWith('{') || text.startsWith('[')) {
      try {
        return extractVideoUrl(JSON.parse(text), depth + 1)
      } catch {
        return ''
      }
    }
    const parsed = parseHttpsUrl(text)
    return parsed && !isPrivateHostname(parsed.hostname) ? parsed.toString() : ''
  }
  if (Array.isArray(payload)) {
    for (const item of payload) {
      const found = extractVideoUrl(item, depth + 1)
      if (found) return found
    }
    return ''
  }
  if (typeof payload !== 'object') return ''
  const keys = ['url', 'video', 'mp4', 'src', 'play', 'download', 'data', 'result']
  for (const key of keys) {
    if (!(key in payload)) continue
    const found = extractVideoUrl(payload[key], depth + 1)
    if (found) return found
  }
  return ''
}

function jsonMessage(payload) {
  if (!payload || typeof payload !== 'object') return ''
  for (const key of ['msg', 'message', 'error', 'info']) {
    const value = payload[key]
    if (typeof value === 'string' && value.trim()) return sanitizeSnippet(value)
  }
  return ''
}

/**
 * `download` 只负责把 URL 变成文件或抛错；302 在下载层内部跟随，
 * 这里只补 JSON 包裹地址的二次请求。
 */
async function getVideo({ category, config, signal, download }) {
  const endpoint = resolveEndpoint({ category, config })
  const attempt = async (url) => download(url, { signal })

  try {
    const result = await attempt(endpoint.url)
    return {
      ok: true,
      source: endpoint.source,
      requestUrl: endpoint.url,
      mode: Number(result.redirects) > 0 ? 'redirect' : 'binary',
      ...result
    }
  } catch (error) {
    if (!error || error.code !== 'JSON_RESPONSE') throw error
    let payload = null
    try {
      payload = JSON.parse(error.text || '')
    } catch {
      throw providerError('API_INVALID_JSON', '视频接口返回了无法解析的内容')
    }
    const nextUrl = extractVideoUrl(payload)
    if (!nextUrl) {
      throw providerError(
        'API_EMPTY_RESULT',
        jsonMessage(payload) || '视频接口没有给出可用的视频地址'
      )
    }
    try {
      const result = await attempt(nextUrl)
      return {
        ok: true,
        source: endpoint.source,
        requestUrl: endpoint.url,
        resolvedUrl: nextUrl,
        mode: 'json',
        ...result
      }
    } catch (secondError) {
      if (secondError && secondError.code === 'JSON_RESPONSE') {
        throw providerError('API_INVALID_JSON', '视频接口连续返回了地址而不是视频')
      }
      throw secondError
    }
  }
}

module.exports = {
  MAX_TEMPLATE_LENGTH,
  providerError,
  sanitizeSnippet,
  validateCustomTemplate,
  buildCustomUrl,
  resolveEndpoint,
  extractVideoUrl,
  jsonMessage,
  getVideo
}
