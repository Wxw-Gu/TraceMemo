import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { chmod, link, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer, type RequestListener } from 'node:http'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  downloadZip,
  getMetadata,
  verifyArchive
} from '../../src/main/services/mac-update/transport'

const API = 'https://api.github.com/repos/Wxw-Gu/TraceMemo/releases/latest'
const ZIP = 'https://github.com/Wxw-Gu/TraceMemo/releases/download/v3.0.0/fixture.zip'
const CDN = 'https://release-assets.githubusercontent.com/fixture.zip'
const bytes = Buffer.alloc(64 * 1024, 42)
const asset = { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
const prefix = bytes.subarray(0, 8192)
const range = `bytes=${prefix.length}-`
const contentRange = `bytes ${prefix.length}-${bytes.length - 1}/${bytes.length}`
const fetchDirect = globalThis.fetch

describe.skipIf(process.platform === 'win32')('macOS update transport', () => {
  let directory: string
  let destination: string
  let partial: string
  let abort: AbortController
  const progress = vi.fn()
  const requests: string[] = []
  let reply: RequestListener
  const server = createServer((request, response) => reply(request, response))

  function download(): Promise<void> {
    return downloadZip(ZIP, destination, asset, abort.signal, progress)
  }

  beforeEach(async () => {
    requests.length = 0
    directory = await mkdtemp(join(process.cwd(), 'node_modules/.transport-'))
    destination = join(directory, asset.sha256 + '.zip')
    partial = destination + '.part'
    abort = new AbortController()
    reply = (_, response) => response.end(bytes)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing loopback address')
    vi.stubGlobal('fetch', (url: URL, options: RequestInit) => {
      requests.push(url.href)
      return fetchDirect(`http://127.0.0.1:${address.port}${url.pathname}`, options)
    })
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
    await rm(directory, { recursive: true, force: true })
  })

  it('loads bounded JSON through a trusted redirect after a transient error', async () => {
    reply = (_, response) => {
      if (requests.length === 1) response.writeHead(503).end()
      else if (requests.length === 2) response.writeHead(302, { Location: CDN }).end()
      else response.end('{"version":"3.0.0"}')
    }
    await expect(getMetadata(API)).resolves.toEqual({ version: '3.0.0' })
    expect(requests).toEqual([API, API, CDN])
  })

  it.each([
    'http://github.com/Wxw-Gu/TraceMemo/releases/latest',
    'https://github.com:444/Wxw-Gu/TraceMemo/releases/latest',
    'https://fixture@github.com/Wxw-Gu/TraceMemo/releases/latest',
    'https://github.com/Wxw-Gu/other/releases/latest',
    'https://github.com.example.org/Wxw-Gu/TraceMemo/releases/latest',
    CDN
  ])('blocks untrusted initial address %s', async (url) => {
    await expect(getMetadata(url)).rejects.toThrow('来源不受信任')
    expect(requests).toEqual([])
  })

  it('refuses a redirect outside the allowed origins without exposing the URL', async () => {
    reply = (_, response) =>
      response.writeHead(302, { Location: 'https://example.org/?fixture=1' }).end()
    await expect(getMetadata(API)).rejects.toThrow(/^更新来源不受信任$/)
    expect(requests).toEqual([API])
  })

  it('rejects oversized metadata without a content length', async () => {
    reply = (_, response) => {
      response.write(Buffer.alloc(3 * 1024 * 1024))
      response.end('x')
    }
    await expect(getMetadata(API)).rejects.toThrow('过大')
    expect(requests).toHaveLength(1)
  })

  it('resumes the exact persisted offset after a broken connection and verifies the cache', async () => {
    const ranges: (string | undefined)[] = []
    reply = (request, response) => {
      ranges.push(request.headers.range)
      if (requests.length === 1) {
        response.writeHead(200, { 'Content-Length': asset.size })
        response.write(prefix)
        setTimeout(() => response.destroy(), 50)
      } else {
        response.writeHead(206, { 'Content-Range': contentRange })
        response.end(bytes.subarray(prefix.length))
      }
    }
    await download()
    expect(ranges).toEqual([undefined, range])
    expect(progress.mock.calls.at(-1)?.[0]).toMatchObject({
      transferred: bytes.length,
      total: bytes.length,
      percent: 100
    })
    expect(progress.mock.calls.at(-1)?.[0].bytesPerSecond).toBeGreaterThan(0)
    expect(await readFile(destination)).toEqual(bytes)
    await download()
    expect(requests).toHaveLength(2)
    await writeFile(destination, Buffer.alloc(bytes.length))
    await expect(verifyArchive(destination, asset)).rejects.toThrow('校验失败')
    await expect(download()).rejects.toThrow('校验失败')
    expect(await readdir(directory)).toEqual([])
  })

  it('keeps a cancelled transfer resumable and handles an origin that ignores Range', async () => {
    reply = (_, response) => {
      response.write(prefix)
    }
    const task = download()
    await vi.waitFor(async () => expect((await readFile(partial)).length).toBe(prefix.length))
    abort.abort()
    await expect(task).rejects.toMatchObject({ name: 'AbortError' })
    expect(await readFile(partial)).toEqual(prefix)
    abort = new AbortController()
    let requestedRange: string | undefined
    reply = (request, response) => {
      requestedRange = request.headers.range
      response.end(bytes)
    }
    await download()
    expect(requestedRange).toEqual(range)
    expect(await readFile(destination)).toEqual(bytes)
  })

  it('verifies a complete partial file left by interruption without requesting it again', async () => {
    await writeFile(partial, bytes)
    await download()
    expect(progress).toHaveBeenCalledWith({
      percent: 100,
      transferred: bytes.length,
      total: bytes.length,
      bytesPerSecond: 0
    })
    expect(requests).toEqual([])
    expect(await readdir(directory)).toEqual([asset.sha256 + '.zip'])
  })

  it('discards empty transfers when retry attempts are exhausted', async () => {
    reply = (_, response) => response.writeHead(503).end()
    await expect(download()).rejects.toThrow('HTTP 503')
    expect(requests).toHaveLength(3)
    expect(await readdir(directory)).toEqual([])
  })

  it('rejects inconsistent ranges before appending', async () => {
    await writeFile(partial, prefix)
    reply = (_, response) => response.writeHead(206, { 'Content-Range': 'bytes 0-1/2' }).end('xx')
    await expect(download()).rejects.toThrow('续传位置')
    expect(await readdir(directory)).toEqual([])
  })

  it('rejects a truncated declared size, oversize stream, and corrupt bytes', async () => {
    reply = (_, response) => response.end(prefix)
    await expect(download()).rejects.toThrow('大小与发布信息不符')
    reply = (_, response) => {
      response.write(bytes)
      response.end('x')
    }
    await expect(download()).rejects.toThrow('超过预期大小')
    reply = (_, response) => response.end(Buffer.alloc(bytes.length))
    await expect(download()).rejects.toThrow('校验失败')
    expect(await readdir(directory)).toEqual([])
  })

  it('checks available disk space before starting a transfer', async () => {
    await expect(
      downloadZip(
        ZIP,
        destination,
        { ...asset, size: Number.MAX_SAFE_INTEGER },
        abort.signal,
        progress
      )
    ).rejects.toThrow('磁盘空间不足')
    expect(requests).toEqual([])
    expect(await readdir(directory)).toEqual([])
  })

  it.each([symlink, link])('does not follow pre-existing links in the cache', async (makeLink) => {
    const original = join(directory, 'fixture')
    await writeFile(original, 'fixture')
    await makeLink(original, partial)
    await expect(download()).rejects.toThrow('不安全')
    await makeLink(original, destination)
    await expect(verifyArchive(destination, asset)).rejects.toThrow('不安全')
    await expect(download()).rejects.toThrow('不安全')
    expect(await readFile(original, 'utf8')).toBe('fixture')
    expect(requests).toEqual([])
  })

  it('requires a private canonical cache directory and a digest-based filename', async () => {
    await symlink(directory, join(directory, 'alias'))
    await expect(
      downloadZip(
        ZIP,
        join(directory, 'alias', asset.sha256 + '.zip'),
        asset,
        abort.signal,
        progress
      )
    ).rejects.toThrow('不安全')
    await expect(
      downloadZip(ZIP, join(directory, 'fixture.zip'), asset, abort.signal, progress)
    ).rejects.toThrow('不安全')
    await chmod(directory, 0o755)
    await expect(download()).rejects.toThrow('不安全')
    expect(requests).toEqual([])
  })
})
