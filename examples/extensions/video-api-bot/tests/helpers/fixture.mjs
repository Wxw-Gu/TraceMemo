import http from 'node:http'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

// 以 tests/ 为基准解析 ../lib/*.js，测试文件统一从这里取 CommonJS 模块。
export const require = createRequire(fileURLToPath(new URL('../package.json', import.meta.url)))

export async function startFixtureServer(routes) {
  const server = http.createServer((request, response) => {
    const path = String(request.url || '').split('?')[0]
    const route = routes[path]
    if (!route) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('fixture not found')
      return
    }
    route(request, response)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  return {
    port,
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve))
  }
}

/** 把真实 HTTP 响应包装成下载器需要的形状，供 fixture server 测试使用。 */
export function httpRequest(url, options = {}) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { signal: options.signal }, (response) => {
      resolve({ statusCode: response.statusCode, headers: response.headers, stream: response })
    })
    request.on('error', reject)
  })
}

export function makeMp4(size = 64, brand = 'isom') {
  const buffer = Buffer.alloc(Math.max(size, 32))
  buffer.writeUInt32BE(32, 0)
  buffer.write('ftyp', 4, 'latin1')
  buffer.write(brand, 8, 'latin1')
  buffer.writeUInt32BE(0, 12)
  buffer.write('mp41', 16, 'latin1')
  for (let index = 20; index < buffer.length; index += 1) buffer[index] = index % 251
  return buffer
}

export function makeMov(size = 64) {
  return makeMp4(size, 'qt  ')
}

export function makeWebm(size = 48) {
  const buffer = Buffer.alloc(Math.max(size, 16))
  buffer[0] = 0x1a
  buffer[1] = 0x45
  buffer[2] = 0xdf
  buffer[3] = 0xa3
  return buffer
}

export function jsonResponse(body, status = 200) {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return { text, status }
}

export function readAll(stream) {
  return new Promise((resolve, reject) => {
    const chunks = []
    stream.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    stream.on('end', () => resolve(Buffer.concat(chunks)))
    stream.on('error', reject)
  })
}
