import test from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { require, startFixtureServer, httpRequest, makeMp4 } from './helpers/fixture.mjs'

const {
  validateCustomTemplate,
  buildCustomUrl,
  resolveEndpoint,
  extractVideoUrl,
  jsonMessage,
  getVideo
} = require('../lib/video-provider.js')
const { createDownloader } = require('../lib/downloader.js')

const FIXTURE_HOST = 'fixture.example.test'

const FIXTURE_TEMPLATE = `https://${'fixture.example.test'}/v?kw={msg}`

function customConfig(template = FIXTURE_TEMPLATE) {
  return { customTemplate: template }
}

function builtinCategory(apiParam = '汉服系列') {
  return { id: 'builtin-hanfu', name: '汉服', apiParam }
}

test('群消息文本不参与地址构造', () => {
  const url = buildCustomUrl('https://api.example.com/v?kw={msg}', '汉服系列')
  assert.equal(url.includes('想看'), false)
  assert.equal(new URL(url).searchParams.get('kw'), '汉服系列')
})

test('自定义模板必须是 https 且包含一个 {msg}', () => {
  assert.equal(validateCustomTemplate('https://api.example.com/video?kw={msg}').ok, true)
  assert.equal(validateCustomTemplate('http://api.example.com/video?kw={msg}').ok, false)
  assert.equal(validateCustomTemplate('https://api.example.com/video?kw=1').ok, false)
  assert.equal(validateCustomTemplate('https://api.example.com/{msg}/{msg}').ok, false)
  assert.equal(validateCustomTemplate('').ok, false)
})

test('自定义模板拒绝本机、内网与账号密码', () => {
  assert.equal(validateCustomTemplate('https://127.0.0.1/a?x={msg}').ok, false)
  assert.equal(validateCustomTemplate('https://localhost/a?x={msg}').ok, false)
  assert.equal(validateCustomTemplate('https://192.168.1.2/a?x={msg}').ok, false)
  assert.equal(validateCustomTemplate('https://user:pass@example.com/a?x={msg}').ok, false)
})

test('{msg} 不允许出现在主机名里', () => {
  const result = validateCustomTemplate('https://{msg}.example.com/video')
  assert.equal(result.ok, false)
})

test('自定义地址编码参数且保持主机不变', () => {
  const url = buildCustomUrl('https://api.example.com/video?kw={msg}', '汉服 系列')
  assert.equal(new URL(url).origin, 'https://api.example.com')
  assert.equal(new URL(url).searchParams.get('kw'), '汉服 系列')
})

test('模板未配置时来源解析直接报错', () => {
  assert.throws(
    () => resolveEndpoint({ category: { apiParam: '汉服系列' }, config: { customTemplate: '' } }),
    (error) => error.code === 'PROVIDER_NOT_CONFIGURED'
  )
})

test('来源解析一律走自定义模板', () => {
  const resolved = resolveEndpoint({
    category: builtinCategory(),
    config: customConfig('https://api.example.com/v?k={msg}')
  })
  assert.equal(resolved.source, 'custom')
  assert.equal(new URL(resolved.url).searchParams.get('k'), '汉服系列')
})

test('JSON 里常见字段都能取到视频地址', () => {
  const expected = 'https://cdn.example.com/video.mp4'
  assert.equal(extractVideoUrl(expected), expected)
  assert.equal(extractVideoUrl({ url: expected }), expected)
  assert.equal(extractVideoUrl({ data: { url: expected } }), expected)
  assert.equal(extractVideoUrl({ data: { video: expected } }), expected)
  assert.equal(extractVideoUrl({ result: [{ mp4: expected }] }), expected)
  assert.equal(extractVideoUrl(JSON.stringify({ data: { src: expected } })), expected)
})

test('JSON 里只接受 https 且拒绝私网地址', () => {
  assert.equal(extractVideoUrl({ url: 'http://cdn.example.com/v.mp4' }), '')
  assert.equal(extractVideoUrl({ url: 'https://127.0.0.1/v.mp4' }), '')
  assert.equal(extractVideoUrl({ url: 'https://localhost/v.mp4' }), '')
  assert.equal(extractVideoUrl({ msg: '没有地址' }), '')
})

test('JSON 错误信息被截断清洗', () => {
  const message = jsonMessage({ msg: '视频库为空 https://x.test/abc\n下一行' })
  assert.equal(message.includes('https://'), false)
  assert.ok(message.length <= 120)
})

async function fixtureServer(t) {
  let port = 0
  const server = await startFixtureServer({
    '/binary': (request, response) => {
      response.writeHead(200, { 'content-type': 'video/mp4' })
      response.end(makeMp4(2048))
    },
    '/redirect': (request, response) => {
      response.writeHead(302, { location: `https://${FIXTURE_HOST}:${port}/binary` })
      response.end()
    },
    '/json': (request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ code: 200, data: { url: `https://${FIXTURE_HOST}:${port}/binary` } }))
    },
    '/empty-json': (request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ code: 400, msg: '视频库为空' }))
    },
    '/bad-json': (request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{broken')
    }
  })
  port = server.port
  t.after(() => server.close())
  return server
}

async function withDownload(server, t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tm-vb-provider-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  const downloader = createDownloader({
    cacheDir: path.join(dir, 'cache'),
    assertTarget: async () => undefined,
    request: (url, options = {}) => {
      const target = new URL(url)
      target.protocol = 'http:'
      target.hostname = '127.0.0.1'
      target.port = String(server.port)
      return httpRequest(target.toString(), options)
    }
  })
  return (url, options) => downloader.download(url, options)
}

test('二进制返回直接落盘', async (t) => {
  const server = await fixtureServer(t)
  const download = await withDownload(server, t)
  const result = await getVideo({
    category: builtinCategory(),
    config: customConfig(),
    download: () => download(`https://${FIXTURE_HOST}:${server.port}/binary`)
  })
  assert.equal(result.ok, true)
  assert.equal(result.mode, 'binary')
  assert.equal(result.mime, 'video/mp4')
  assert.equal(result.source, 'custom')
})

test('302 返回被跟随，模式标为 redirect', async (t) => {
  const server = await fixtureServer(t)
  const download = await withDownload(server, t)
  const result = await getVideo({
    category: builtinCategory(),
    config: customConfig(),
    download: () => download(`https://${FIXTURE_HOST}:${server.port}/redirect`)
  })
  assert.equal(result.ok, true)
  assert.equal(result.mode, 'redirect')
})

test('JSON 包裹地址会二次请求，模式标为 json', async (t) => {
  const server = await fixtureServer(t)
  const download = await withDownload(server, t)
  const result = await getVideo({
    category: builtinCategory(),
    config: customConfig('https://api.example.com/v?kw={msg}'),
    download: (url, options) =>
      url.includes(FIXTURE_HOST)
        ? download(url, options)
        : download(`https://${FIXTURE_HOST}:${server.port}/json`, options)
  })
  assert.equal(result.ok, true)
  assert.equal(result.mode, 'json')
  assert.equal(result.resolvedUrl, `https://${FIXTURE_HOST}:${server.port}/binary`)
})

test('JSON 没有地址时返回接口说明', async (t) => {
  const server = await fixtureServer(t)
  const download = await withDownload(server, t)
  await assert.rejects(
    () =>
      getVideo({
        category: builtinCategory(),
        config: customConfig(),
        download: () => download(`https://${FIXTURE_HOST}:${server.port}/empty-json`)
      }),
    (error) => error.code === 'API_EMPTY_RESULT' && /视频库为空/.test(error.message)
  )
})

test('JSON 解析失败给出稳定错误码', async (t) => {
  const server = await fixtureServer(t)
  const download = await withDownload(server, t)
  await assert.rejects(
    () =>
      getVideo({
        category: builtinCategory(),
        config: customConfig(),
        download: () => download(`https://${FIXTURE_HOST}:${server.port}/bad-json`)
      }),
    (error) => error.code === 'API_INVALID_JSON'
  )
})

test('上层下载错误原样向上传递', async () => {
  await assert.rejects(
    () =>
      getVideo({
        category: builtinCategory(),
        config: customConfig(),
        download: async () => {
          const error = new Error('接口返回 503')
          error.code = 'HTTP_503'
          throw error
        }
      }),
    (error) => error.code === 'HTTP_503'
  )
})
