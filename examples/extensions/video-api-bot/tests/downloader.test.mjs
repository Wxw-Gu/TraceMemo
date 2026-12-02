import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { require, startFixtureServer, httpRequest, makeMp4, makeMov, makeWebm } from './helpers/fixture.mjs'

const {
  assertSafeTarget,
  isPrivateAddress,
  detectBlockedMagic,
  detectVideoMagic,
  createDownloader,
  selectEvictions,
  cleanupCache
} = require('../lib/downloader.js')

const FIXTURE_HOST = 'fixture.example.test'

async function withServer(t, routes) {
  const server = await startFixtureServer(routes)
  t.after(() => server.close())
  return server
}

function requestAdapter(port) {
  return (url, options = {}) => {
    const target = new URL(url)
    target.protocol = 'http:'
    target.hostname = '127.0.0.1'
    target.port = String(port)
    return httpRequest(target.toString(), options)
  }
}

async function withDownloader(t, options = {}) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tm-vb-dl-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  const cacheDir = path.join(dir, 'cache')
  const downloader = createDownloader({
    cacheDir,
    assertTarget: async () => undefined,
    request: requestAdapter(options.port),
    maxBytes: options.maxBytes,
    now: () => 1_700_000_000_000
  })
  return { downloader, cacheDir, dir }
}

function sendBuffer(response, status, type, buffer, extraHeaders = {}) {
  response.writeHead(status, { 'content-type': type, ...extraHeaders })
  response.end(buffer)
}

test('私网地址判定覆盖常见网段', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.16.0.1', '172.31.255.255', '169.254.1.1', '100.64.0.1', '::1', 'fd00::1', 'fe80::1']) {
    assert.equal(isPrivateAddress(address), true, address)
  }
  for (const address of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700::1111']) {
    assert.equal(isPrivateAddress(address), false, address)
  }
})

test('只接受 https 且不带账号密码的地址', async () => {
  await assert.rejects(() => assertSafeTarget('http://example.com/a.mp4', { lookup: async () => ['8.8.8.8'] }), /https/)
  await assert.rejects(() => assertSafeTarget('https://user:pass@example.com/a.mp4', { lookup: async () => ['8.8.8.8'] }), /https/)
  await assert.rejects(() => assertSafeTarget('not a url', { lookup: async () => ['8.8.8.8'] }))
})

test('localhost 与私网字面量在解析前就被拒绝', async () => {
  await assert.rejects(() => assertSafeTarget('https://localhost/a.mp4', { lookup: async () => ['8.8.8.8'] }), /内网/)
  await assert.rejects(() => assertSafeTarget('https://127.0.0.1/a.mp4', { lookup: async () => ['8.8.8.8'] }), /内网/)
  await assert.rejects(() => assertSafeTarget('https://192.168.0.1/a.mp4', { lookup: async () => ['8.8.8.8'] }), /内网/)
})

test('域名解析到内网地址时拒绝', async () => {
  await assert.rejects(
    () => assertSafeTarget('https://evil.test/a.mp4', { lookup: async () => ['10.0.0.5'] }),
    /内网/
  )
})

test('解析失败时给出明确错误', async () => {
  await assert.rejects(
    () => assertSafeTarget('https://missing.test/a.mp4', { lookup: async () => { throw new Error('ENOTFOUND') } }),
    (error) => error.code === 'DNS_FAILED'
  )
})

test('识别 MP4 / MOV / WebM 魔数', () => {
  assert.equal(detectVideoMagic(makeMp4()).mime, 'video/mp4')
  assert.equal(detectVideoMagic(makeMov()).extension, '.mov')
  assert.equal(detectVideoMagic(makeWebm()).extension, '.webm')
  assert.equal(detectVideoMagic(Buffer.from('not a video')), null)
})

test('识别 HTML 与可执行文件', () => {
  assert.equal(detectBlockedMagic(Buffer.from('<!doctype html><html>')), 'text/html')
  assert.equal(detectBlockedMagic(Buffer.from('MZ\x90\x00')), 'application/x-msdownload')
  assert.equal(detectBlockedMagic(Buffer.from([0x7f, 0x45, 0x4c, 0x46])), 'application/x-executable')
  assert.equal(detectBlockedMagic(makeMp4()), null)
})

test('二进制 MP4 落盘并计算 sha256', async (t) => {
  const mp4 = makeMp4(4096)
  const server = await withServer(t, {
    '/binary': (request, response) => sendBuffer(response, 200, 'video/mp4', mp4)
  })
  const { downloader } = await withDownloader(t, { port: server.port })
  const result = await downloader.download(`https://${FIXTURE_HOST}:${server.port}/binary`)
  assert.equal(result.kind, 'file')
  assert.equal(result.bytes, mp4.length)
  assert.equal(result.mime, 'video/mp4')
  assert.equal(result.extension, '.mp4')
  assert.equal(result.sha256, crypto.createHash('sha256').update(mp4).digest('hex'))
  assert.equal(result.redirects, 0)
  const written = await fsp.readFile(result.path)
  assert.deepEqual(written, mp4)
})

test('302 跳转被跟随并计数', async (t) => {
  const server = await withServer(t, {
    '/binary': (request, response) => sendBuffer(response, 200, 'video/mp4', makeMp4()),
    '/redirect': (request, response) => {
      response.writeHead(302, { location: `https://${FIXTURE_HOST}:${server.port}/binary` })
      response.end()
    }
  })
  const { downloader } = await withDownloader(t, { port: server.port })
  const result = await downloader.download(`https://${FIXTURE_HOST}:${server.port}/redirect`)
  assert.equal(result.redirects, 1)
  assert.equal(result.mime, 'video/mp4')
})

test('相对地址重定向可以解析', async (t) => {
  const server = await withServer(t, {
    '/binary': (request, response) => sendBuffer(response, 200, 'video/mp4', makeMp4()),
    '/relative': (request, response) => {
      response.writeHead(302, { location: '/binary' })
      response.end()
    }
  })
  const { downloader } = await withDownloader(t, { port: server.port })
  const result = await downloader.download(`https://${FIXTURE_HOST}:${server.port}/relative`)
  assert.equal(result.kind, 'file')
})

test('超过三次重定向被拒绝', async (t) => {
  const server = await withServer(t, {
    '/r1': (request, response) => {
      response.writeHead(302, { location: '/r2' })
      response.end()
    },
    '/r2': (request, response) => {
      response.writeHead(302, { location: '/r3' })
      response.end()
    },
    '/r3': (request, response) => {
      response.writeHead(302, { location: '/r4' })
      response.end()
    },
    '/r4': (request, response) => {
      response.writeHead(302, { location: '/binary' })
      response.end()
    },
    '/binary': (request, response) => sendBuffer(response, 200, 'video/mp4', makeMp4())
  })
  const { downloader } = await withDownloader(t, { port: server.port })
  await assert.rejects(
    () => downloader.download(`https://${FIXTURE_HOST}:${server.port}/r1`),
    (error) => error.code === 'TOO_MANY_REDIRECTS'
  )
})

test('重定向循环被拒绝', async (t) => {
  const server = await withServer(t, {
    '/l1': (request, response) => {
      response.writeHead(302, { location: '/l2' })
      response.end()
    },
    '/l2': (request, response) => {
      response.writeHead(302, { location: '/l1' })
      response.end()
    }
  })
  const { downloader } = await withDownloader(t, { port: server.port })
  await assert.rejects(
    () => downloader.download(`https://${FIXTURE_HOST}:${server.port}/l1`),
    (error) => error.code === 'REDIRECT_LOOP'
  )
})

test('HTML 响应被拒绝且不落盘', async (t) => {
  const server = await withServer(t, {
    '/html': (request, response) => sendBuffer(response, 200, 'text/html', '<!doctype html><html>fixture</html>')
  })
  const { downloader, cacheDir } = await withDownloader(t, { port: server.port })
  await assert.rejects(
    () => downloader.download(`https://${FIXTURE_HOST}:${server.port}/html`),
    (error) => error.code === 'NOT_VIDEO'
  )
  assert.deepEqual(await fsp.readdir(cacheDir).catch(() => []), [])
})

test('可执行文件伪装成视频被拒绝', async (t) => {
  const server = await withServer(t, {
    '/exe': (request, response) => sendBuffer(response, 200, 'application/octet-stream', Buffer.from('MZ\x90\x00fixture'))
  })
  const { downloader } = await withDownloader(t, { port: server.port })
  await assert.rejects(
    () => downloader.download(`https://${FIXTURE_HOST}:${server.port}/exe`),
    (error) => error.code === 'BLOCKED_CONTENT'
  )
})

test('声明为视频但不是视频的内容被拒绝', async (t) => {
  const server = await withServer(t, {
    '/fake': (request, response) => sendBuffer(response, 200, 'video/mp4', Buffer.from('plain text body'))
  })
  const { downloader } = await withDownloader(t, { port: server.port })
  await assert.rejects(
    () => downloader.download(`https://${FIXTURE_HOST}:${server.port}/fake`),
    (error) => error.code === 'CONTENT_MISMATCH'
  )
})

test('WebM 能被识别但不会被当作可发送容器', async (t) => {
  const server = await withServer(t, {
    '/webm': (request, response) => sendBuffer(response, 200, 'video/webm', makeWebm())
  })
  const { downloader, cacheDir } = await withDownloader(t, { port: server.port })
  await assert.rejects(
    () => downloader.download(`https://${FIXTURE_HOST}:${server.port}/webm`),
    (error) => error.code === 'UNSUPPORTED_CONTAINER'
  )
  assert.deepEqual(await fsp.readdir(cacheDir).catch(() => []), [])
})

test('HTTP 错误保留接口返回的说明', async (t) => {
  const server = await withServer(t, {
    '/fail': (request, response) => sendBuffer(response, 503, 'text/plain; charset=utf-8', '视频服务暂时不可用：视频库为空')
  })
  const { downloader } = await withDownloader(t, { port: server.port })
  await assert.rejects(
    () => downloader.download(`https://${FIXTURE_HOST}:${server.port}/fail`),
    (error) => error.code === 'HTTP_503' && /视频库为空/.test(error.snippet)
  )
})

test('JSON 响应抛给上层解析', async (t) => {
  const server = await withServer(t, {
    '/json': (request, response) => sendBuffer(response, 200, 'application/json', '{"code":200,"data":{"url":"https://x.test/a.mp4"}}')
  })
  const { downloader } = await withDownloader(t, { port: server.port })
  await assert.rejects(
    () => downloader.download(`https://${FIXTURE_HOST}:${server.port}/json`),
    (error) => error.code === 'JSON_RESPONSE' && error.text.includes('a.mp4')
  )
})

test('超过大小上限立即中断并删除临时文件', async (t) => {
  const big = makeMp4(8192)
  const server = await withServer(t, {
    '/big': (request, response) => {
      response.writeHead(200, { 'content-type': 'video/mp4' })
      response.end(big)
    }
  })
  const { downloader, cacheDir } = await withDownloader(t, { port: server.port, maxBytes: 1024 })
  await assert.rejects(
    () => downloader.download(`https://${FIXTURE_HOST}:${server.port}/big`),
    (error) => error.code === 'TOO_LARGE'
  )
  const files = await fsp.readdir(cacheDir).catch(() => [])
  assert.deepEqual(files, [])
})

test('探测只读前若干字节并返回状态与类型', async (t) => {
  const server = await withServer(t, {
    '/binary': (request, response) => sendBuffer(response, 200, 'video/mp4', makeMp4(8192))
  })
  const { downloader } = await withDownloader(t, { port: server.port })
  const result = await downloader.probe(`https://${FIXTURE_HOST}:${server.port}/binary`, { maxBytes: 1024 })
  assert.equal(result.status, 200)
  assert.equal(result.contentType, 'video/mp4')
  assert.equal(result.bytes, 1024)
  assert.equal(result.truncated, true)
})

test('缓存清理先按时间再按容量淘汰', () => {
  const now = 1_700_000_000_000
  const entries = [
    { name: 'old.mp4', size: 100, mtimeMs: now - 25 * 60 * 60 * 1000 },
    { name: 'fresh-big.mp4', size: 900, mtimeMs: now - 1000 },
    { name: 'fresh-small.mp4', size: 100, mtimeMs: now - 2000 }
  ]
  const { evicted } = selectEvictions(entries, { maxAgeMs: 24 * 60 * 60 * 1000, maxBytes: 950, now })
  assert.ok(evicted.some((entry) => entry.name === 'old.mp4'))
  assert.ok(evicted.some((entry) => entry.name === 'fresh-small.mp4'))
  assert.equal(evicted.some((entry) => entry.name === 'fresh-big.mp4'), false)
})

test('缓存清理不会删除待确认文件', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tm-vb-cache-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  const keep = path.join(dir, 'keep.mp4')
  const drop = path.join(dir, 'drop.mp4')
  await fsp.writeFile(keep, Buffer.alloc(10))
  await fsp.writeFile(drop, Buffer.alloc(10))
  const result = await cleanupCache(dir, { maxAgeMs: 1, now: Date.now() + 10_000, protectPaths: [keep] })
  assert.equal(result.removed, 1)
  assert.deepEqual((await fsp.readdir(dir)).sort(), ['keep.mp4'])
})
