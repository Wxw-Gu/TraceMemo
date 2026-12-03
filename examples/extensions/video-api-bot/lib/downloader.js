'use strict'

/**
 * 落盘前先看魔数：接口返回 HTML、可执行文件或伪装成视频的内容一律拒绝，
 * 避免把任意文件经微信发送通道发出去；HTTPS 白名单与 DNS 私网校验在 net-guard。
 */

const crypto = require('node:crypto')
const dns = require('node:dns')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const https = require('node:https')
const path = require('node:path')

const { isPrivateHostname, isPrivateIpv4, parseHttpsUrl } = require('./net-guard')

/** 与宿主发送通道一致的上限（src/main/extensions/extension-send-gateway.ts MAX_MEDIA_BYTES）。 */
const MAX_BYTES = 100 * 1024 * 1024
const HOST_VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v'])
const MAX_REDIRECTS = 3
const IDLE_TIMEOUT_MS = 20_000
const OVERALL_TIMEOUT_MS = 120_000
const MAX_JSON_BYTES = 64 * 1024
const SNIPPET_BYTES = 512
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308])
const VIDEO_CONTENT_TYPES = ['video/mp4', 'video/quicktime', 'video/x-m4v', 'video/webm']
const OCTET_TYPES = ['application/octet-stream', 'binary/octet-stream']

function downloadError(code, message, extra = {}) {
  const error = new Error(message)
  error.code = code
  Object.assign(error, extra)
  return error
}

function isPrivateAddress(address) {
  const value = String(address || '').trim().toLowerCase()
  if (!value) return true
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)) return isPrivateIpv4(value)
  if (value === '::1' || value === '::') return true
  if (/^f[cd][0-9a-f]{2}:/.test(value)) return true
  if (/^fe[89ab][0-9a-f]:/.test(value)) return true
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(value)
  if (mapped) return isPrivateIpv4(mapped[1])
  return false
}

async function defaultLookup(hostname) {
  const result = await dns.promises.lookup(hostname, { all: true, verbatim: true })
  return Array.isArray(result) ? result.map((item) => item.address) : []
}

/**
 * 请求前校验：协议 + 主机字面量 + DNS 解析结果。
 *
 * 只查字符串不够：`evil.test` 可以解析到 127.0.0.1，必须在连接前拦下。
 */
async function assertSafeTarget(rawUrl, options = {}) {
  const parsed = parseHttpsUrl(rawUrl)
  if (!parsed) {
    throw downloadError('INVALID_URL', '只允许不含账号密码的 https 地址')
  }
  if (isPrivateHostname(parsed.hostname)) {
    throw downloadError('PRIVATE_HOST', '请求地址不能指向本机或内网')
  }
  const lookup = options.lookup || defaultLookup
  let addresses = []
  try {
    addresses = await lookup(parsed.hostname)
  } catch {
    throw downloadError('DNS_FAILED', '无法解析视频地址的主机')
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw downloadError('DNS_FAILED', '无法解析视频地址的主机')
  }
  if (addresses.some((address) => isPrivateAddress(address))) {
    throw downloadError('PRIVATE_HOST', '视频地址解析到了内网地址')
  }
  return parsed
}

function detectBlockedMagic(head) {
  if (!head || head.length < 4) return null
  const ascii = head.toString('latin1')
  if (head[0] === 0x4d && head[1] === 0x5a) return 'application/x-msdownload'
  if (head[0] === 0x7f && ascii.slice(1, 4) === 'ELF') return 'application/x-executable'
  const hex = head.toString('hex', 0, 4)
  if (['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe'].includes(hex)) {
    return 'application/x-mach-binary'
  }
  const lower = ascii.toLowerCase().replace(/^\s+/, '')
  if (lower.startsWith('<!doctype html') || lower.startsWith('<html')) return 'text/html'
  if (lower.startsWith('%pdf')) return 'application/pdf'
  return null
}

function detectVideoMagic(head) {
  if (!head || head.length < 8) return null
  if (head.toString('latin1', 4, 8) === 'ftyp') {
    const brand = head.toString('latin1', 8, 12)
    if (brand === 'qt  ') return { mime: 'video/quicktime', extension: '.mov' }
    return { mime: 'video/mp4', extension: '.mp4' }
  }
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    return { mime: 'video/webm', extension: '.webm' }
  }
  return null
}

function headerValue(headers, name) {
  if (!headers || typeof headers !== 'object') return ''
  const value = headers[name] || headers[name.toLowerCase()]
  if (Array.isArray(value)) return String(value[0] || '')
  return String(value || '')
}

function normalizeContentType(value) {
  return String(value || '').split(';')[0].trim().toLowerCase()
}

function isVideoContentType(value) {
  return VIDEO_CONTENT_TYPES.includes(value)
}

function isOctetContentType(value) {
  return OCTET_TYPES.includes(value)
}

function resolveLocation(location, base) {
  try {
    return new URL(location, base).toString()
  } catch {
    throw downloadError('INVALID_REDIRECT', '重定向地址无法解析')
  }
}

function destroyStream(stream) {
  try {
    if (stream && typeof stream.destroy === 'function') stream.destroy()
  } catch {
    // 流已结束时 destroy 会抛错，这里不需要处理。
  }
}

function readSome(stream, limit) {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks).subarray(0, limit))
    }
    stream.on('data', (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      chunks.push(buffer)
      size += buffer.length
      if (size >= limit) {
        finish()
        destroyStream(stream)
      }
    })
    stream.on('end', finish)
    stream.on('error', finish)
    stream.on('close', finish)
  })
}

/** 真实 HTTPS 请求；测试注入同签名的假实现即可覆盖重定向与超时。 */
function createHttpsRequest(options = {}) {
  const idleTimeoutMs = options.idleTimeoutMs || IDLE_TIMEOUT_MS
  return function request(target, requestOptions = {}) {
    return new Promise((resolve, reject) => {
      const parsed = new URL(target)
      const request = https.request(
        {
          protocol: 'https:',
          hostname: parsed.hostname,
          port: parsed.port || 443,
          path: `${parsed.pathname}${parsed.search}`,
          method: 'GET',
          headers: {
            'user-agent': 'TraceMemo-VideoBot/1.0',
            accept: 'video/*,application/json,application/octet-stream;q=0.9,*/*;q=0.1',
            'accept-encoding': 'identity'
          },
          servername: parsed.hostname,
          ...(requestOptions.signal ? { signal: requestOptions.signal } : {})
        },
        (response) => {
          resolve({
            statusCode: response.statusCode,
            headers: response.headers,
            stream: response
          })
        }
      )
      request.setTimeout(idleTimeoutMs, () => {
        request.destroy(downloadError('TIMEOUT', '读取视频超时'))
      })
      request.on('error', (error) => reject(error))
      request.end()
    })
  }
}

function createDownloader(options = {}) {
  const cacheDir = options.cacheDir
  const lookup = options.lookup || defaultLookup
  const assertTarget = options.assertTarget || ((url) => assertSafeTarget(url, { lookup }))
  const request = options.request || createHttpsRequest()
  const maxBytes = Math.min(Number(options.maxBytes) || MAX_BYTES, MAX_BYTES)
  const overallTimeoutMs = Number(options.overallTimeoutMs) || OVERALL_TIMEOUT_MS
  const now = options.now || (() => Date.now())

  if (!cacheDir) throw new Error('下载器需要缓存目录')

  async function receiveFile({ stream, contentType, status, redirects, signal }) {
    await fsp.mkdir(cacheDir, { recursive: true })
    const temporary = path.join(
      cacheDir,
      `.part-${now()}-${crypto.randomBytes(4).toString('hex')}`
    )
    const output = fs.createWriteStream(temporary, { flags: 'w' })
    const hash = crypto.createHash('sha256')
    let bytes = 0
    let head = Buffer.alloc(0)
    let magic = null
    let settled = false

    const cleanup = async () => {
      destroyStream(output)
      try {
        await fsp.unlink(temporary)
      } catch {
        // 文件可能已经改名或不存在。
      }
    }

    try {
      await new Promise((resolve, reject) => {
        const fail = (error) => {
          if (settled) return
          settled = true
          destroyStream(stream)
          destroyStream(output)
          reject(error)
        }
        stream.on('data', (chunk) => {
          if (settled) return
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          if (bytes + buffer.length > maxBytes) {
            fail(
              downloadError('TOO_LARGE', '视频超过大小上限', {
                userMessage: `视频超过 ${Math.round(maxBytes / (1024 * 1024))}MB 上限`
              })
            )
            return
          }
          bytes += buffer.length
          hash.update(buffer)
          if (head.length < 16) {
            head = Buffer.concat([head, buffer]).subarray(0, 16)
            const blocked = detectBlockedMagic(head)
            if (blocked) {
              fail(
                downloadError('BLOCKED_CONTENT', '接口返回的不是视频', {
                  userMessage: '接口返回的内容不是视频',
                  contentType: blocked
                })
              )
              return
            }
            const detected = detectVideoMagic(head)
            if (detected) magic = detected
          }
          output.write(buffer)
        })
        output.on('error', (error) => fail(downloadError('WRITE_FAILED', '写入文件失败', { cause: error })))
        stream.on('end', () => {
          if (settled) return
          output.end()
        })
        output.on('finish', () => {
          if (settled) return
          settled = true
          resolve()
        })
        stream.on('error', (error) => {
          fail(downloadError('STREAM_ERROR', '下载中断', { cause: error }))
        })
        stream.on('aborted', () => fail(downloadError('STREAM_ERROR', '下载中断')))
        if (signal) {
          if (signal.aborted) fail(downloadError('ABORTED', '下载已取消'))
          else signal.addEventListener('abort', () => fail(downloadError('ABORTED', '下载已取消')))
        }
      })

      if (!magic) {
        await cleanup()
        throw downloadError('CONTENT_MISMATCH', '文件内容不是受支持的视频', {
          userMessage: '下载到的文件不是受支持的视频'
        })
      }
      if (!HOST_VIDEO_EXTENSIONS.has(magic.extension)) {
        await cleanup()
        throw downloadError('UNSUPPORTED_CONTAINER', `不支持发送 ${magic.extension} 容器`, {
          userMessage: '视频格式不受支持（仅支持 MP4 / MOV）'
        })
      }
      const fileName = `video-${now()}-${crypto.randomBytes(4).toString('hex')}${magic.extension}`
      const finalPath = path.join(cacheDir, fileName)
      await fsp.rename(temporary, finalPath)
      return {
        kind: 'file',
        path: finalPath,
        bytes,
        sha256: hash.digest('hex'),
        mime: magic.mime,
        extension: magic.extension,
        status,
        redirects,
        contentType
      }
    } catch (error) {
      await cleanup()
      throw error
    }
  }

  async function download(rawUrl, downloadOptions = {}) {
    let current = rawUrl
    let redirects = 0
    const visited = new Set()
    const controller = new AbortController()
    const outerSignal = downloadOptions.signal
    const onAbort = () => controller.abort()
    if (outerSignal) {
      if (outerSignal.aborted) controller.abort()
      else outerSignal.addEventListener('abort', onAbort)
    }
    const timer = setTimeout(() => controller.abort(), overallTimeoutMs)
    if (timer.unref) timer.unref()

    try {
      for (;;) {
        if (controller.signal.aborted) {
          throw downloadError('TIMEOUT', '下载超时')
        }
        await assertTarget(current)
        let response = null
        try {
          response = await request(current, { signal: controller.signal })
        } catch (error) {
          if (error && error.code === 'TIMEOUT') throw error
          throw downloadError('NETWORK_ERROR', '连接视频地址失败', {
            userMessage: '连接视频地址失败',
            cause: error
          })
        }
        const status = Number(response.statusCode) || 0
        const stream = response.stream

        if (REDIRECT_STATUS.has(status)) {
          const location = headerValue(response.headers, 'location')
          destroyStream(stream)
          if (!location) throw downloadError('INVALID_REDIRECT', '重定向缺少目标地址')
          if (redirects >= MAX_REDIRECTS) {
            throw downloadError('TOO_MANY_REDIRECTS', '重定向次数超过上限')
          }
          const next = resolveLocation(location, current)
          if (visited.has(next)) throw downloadError('REDIRECT_LOOP', '重定向出现循环')
          visited.add(current)
          current = next
          redirects += 1
          continue
        }

        const contentType = normalizeContentType(headerValue(response.headers, 'content-type'))

        if (status >= 400) {
          const snippet = sanitizeSnippet((await readSome(stream, SNIPPET_BYTES)).toString('utf8'))
          destroyStream(stream)
          throw downloadError(`HTTP_${status}`, snippet || `视频接口返回 ${status}`, {
            status,
            snippet,
            userMessage: snippet || `视频接口返回 ${status}`
          })
        }

        if (contentType.includes('json')) {
          const body = await readSome(stream, MAX_JSON_BYTES)
          destroyStream(stream)
          throw downloadError('JSON_RESPONSE', '接口返回 JSON', {
            text: body.toString('utf8')
          })
        }

        if (contentType.includes('html') || contentType.startsWith('text/')) {
          const snippet = sanitizeSnippet((await readSome(stream, SNIPPET_BYTES)).toString('utf8'))
          destroyStream(stream)
          throw downloadError('NOT_VIDEO', snippet || '接口返回的不是视频', {
            snippet,
            userMessage: snippet || '接口返回的内容不是视频'
          })
        }

        if (contentType && !isVideoContentType(contentType) && !isOctetContentType(contentType)) {
          const snippet = sanitizeSnippet((await readSome(stream, SNIPPET_BYTES)).toString('utf8'))
          destroyStream(stream)
          throw downloadError('UNSUPPORTED_CONTENT_TYPE', `接口返回了 ${contentType}`, {
            snippet,
            userMessage: snippet || `接口返回了不支持的类型：${contentType}`
          })
        }

        const file = await receiveFile({
          stream,
          contentType,
          status,
          redirects,
          signal: controller.signal
        })
        return file
      }
    } finally {
      clearTimeout(timer)
      if (outerSignal) outerSignal.removeEventListener('abort', onAbort)
    }
  }

  /** 只读探测：用于「连通性测试」，读到上限就断开，不落盘。 */
  async function probe(rawUrl, probeOptions = {}) {
    const maxProbeBytes = Math.max(1_024, Math.min(Number(probeOptions.maxBytes) || 262_144, 4 * 1024 * 1024))
    const startedAt = now()
    let current = rawUrl
    let redirects = 0
    const visited = new Set()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Number(probeOptions.timeoutMs) || 20_000)
    if (timer.unref) timer.unref()
    try {
      for (;;) {
        await assertTarget(current)
        let response = null
        try {
          response = await request(current, { signal: controller.signal })
        } catch (error) {
          if (error && error.code === 'TIMEOUT') throw error
          throw downloadError('NETWORK_ERROR', '连接视频地址失败', {
            userMessage: '连接视频地址失败',
            cause: error
          })
        }
        const status = Number(response.statusCode) || 0
        const contentType = normalizeContentType(headerValue(response.headers, 'content-type'))
        if (REDIRECT_STATUS.has(status)) {
          const location = headerValue(response.headers, 'location')
          destroyStream(response.stream)
          if (!location) throw downloadError('INVALID_REDIRECT', '重定向缺少目标地址')
          if (redirects >= MAX_REDIRECTS) throw downloadError('TOO_MANY_REDIRECTS', '重定向次数超过上限')
          const next = resolveLocation(location, current)
          if (visited.has(next)) throw downloadError('REDIRECT_LOOP', '重定向出现循环')
          visited.add(current)
          current = next
          redirects += 1
          continue
        }
        const body = await readSome(response.stream, maxProbeBytes)
        destroyStream(response.stream)
        const snippet =
          contentType.includes('json') || contentType.startsWith('text/') || status >= 400
            ? sanitizeSnippet(body.toString('utf8'))
            : ''
        return {
          status,
          contentType,
          bytes: body.length,
          truncated: body.length >= maxProbeBytes,
          redirects,
          elapsedMs: Math.max(0, now() - startedAt),
          snippet
        }
      }
    } finally {
      clearTimeout(timer)
    }
  }

  return { download, probe, cacheDir, maxBytes }
}

function sanitizeSnippet(input) {
  return String(input === null || input === undefined ? '' : input)
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
}

/** 缓存清理策略：先按时间淘汰，再按总大小从最旧开始删。 */
function selectEvictions(entries, options = {}) {
  const maxAgeMs = Math.max(0, Number(options.maxAgeMs) || 0)
  const maxBytes = Math.max(0, Number(options.maxBytes) || 0)
  const now = Number(options.now) || Date.now()
  const list = Array.isArray(entries) ? entries.filter((entry) => entry && entry.name) : []
  const expired = list.filter((entry) => maxAgeMs > 0 && now - Number(entry.mtimeMs || 0) > maxAgeMs)
  const expiredNames = new Set(expired.map((entry) => entry.name))
  const fresh = list
    .filter((entry) => !expiredNames.has(entry.name))
    .sort((left, right) => Number(right.mtimeMs || 0) - Number(left.mtimeMs || 0))
  let total = fresh.reduce((sum, entry) => sum + Math.max(0, Number(entry.size) || 0), 0)
  const evicted = [...expired]
  for (let index = fresh.length - 1; index >= 0 && total > maxBytes; index -= 1) {
    evicted.push(fresh[index])
    total -= Math.max(0, Number(fresh[index].size) || 0)
  }
  return { evicted, keptBytes: total }
}

async function cleanupCache(cacheDir, options = {}) {
  const protect = new Set(
    (Array.isArray(options.protectPaths) ? options.protectPaths : []).map((value) =>
      path.resolve(String(value || ''))
    )
  )
  let names = []
  try {
    names = await fsp.readdir(cacheDir)
  } catch {
    return { removed: 0, freedBytes: 0 }
  }
  const entries = []
  for (const name of names) {
    if (!name || name.startsWith('.part-')) continue
    try {
      const stat = await fsp.stat(path.join(cacheDir, name))
      if (!stat.isFile()) continue
      entries.push({ name, size: stat.size, mtimeMs: stat.mtimeMs })
    } catch {
      // 枚举期间被删除的文件直接跳过。
    }
  }
  const { evicted, keptBytes } = selectEvictions(entries, options)
  let removed = 0
  let freedBytes = 0
  for (const entry of evicted) {
    const full = path.resolve(cacheDir, entry.name)
    // 待确认队列里的视频还要给用户确认后发送，过期也不能删。
    if (protect.has(full)) continue
    try {
      await fsp.unlink(full)
      removed += 1
      freedBytes += Math.max(0, Number(entry.size) || 0)
    } catch {
      // 单个文件删不掉就留到下次。
    }
  }
  return { removed, freedBytes, keptBytes }
}

module.exports = {
  MAX_BYTES,
  MAX_REDIRECTS,
  HOST_VIDEO_EXTENSIONS,
  isPrivateAddress,
  assertSafeTarget,
  detectBlockedMagic,
  detectVideoMagic,
  createDownloader,
  createHttpsRequest,
  selectEvictions,
  cleanupCache,
  sanitizeSnippet,
  downloadError,
  _internal: { readSome, resolveLocation }
}
