import { createHash } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, open, realpath, rename, statfs, unlink, type FileHandle } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

interface Asset {
  size: number
  sha256: string
}

interface Progress {
  transferred: number
  total: number
  bytesPerSecond: number
  percent: number
}

const MAX_METADATA = 3 * 1024 * 1024
const CDN_HOSTS = new Set([
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
  'objects.githubusercontent.com'
])

class UpdateError extends Error {
  constructor(
    message: string,
    readonly retryable = false
  ) {
    super(message)
  }
}

function networkError(): UpdateError {
  return new UpdateError('连接 GitHub 中断，请检查网络后重试', true)
}

function trustedUrl(raw: string, previous?: URL): URL {
  const url = URL.parse(raw, previous)
  if (url && url.protocol === 'https:' && !url.port && !url.username && !url.password) {
    if (previous && CDN_HOSTS.has(url.hostname)) return url
    if (
      (url.hostname === 'api.github.com' &&
        /^\/repos\/Wxw-Gu\/TraceMemo\/releases(?:\/|$)/i.test(url.pathname)) ||
      (url.hostname === 'github.com' && /^\/Wxw-Gu\/TraceMemo\/releases\//i.test(url.pathname))
    ) {
      return url
    }
  }
  throw new UpdateError('更新来源不受信任')
}

async function retry<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted()
    try {
      return await operation()
    } catch (error) {
      signal?.throwIfAborted()
      if (!(error instanceof UpdateError) || !error.retryable || attempt >= 2) throw error
      await wait(400 * 2 ** attempt, undefined, { signal })
    }
  }
}

async function receive(
  raw: string,
  signal: AbortSignal,
  offset: number,
  accept: (response: Response) => Promise<void>,
  append: (chunk: Uint8Array) => Promise<void>
): Promise<void> {
  let url = trustedUrl(raw)
  const idle = new AbortController()
  const timeout = setTimeout(() => idle.abort(), 30_000)
  const requestSignal = AbortSignal.any([signal, idle.signal])
  try {
    for (let hop = 0; hop <= 5; hop++) {
      const response = await fetch(url, {
        redirect: 'manual',
        signal: requestSignal,
        headers: {
          'User-Agent': 'TraceMemo-Updater',
          'Accept-Encoding': 'identity',
          ...(offset ? { Range: `bytes=${offset}-` } : {})
        }
      }).catch(() => {
        throw networkError()
      })
      try {
        const status = response.status
        const location = response.headers.get('location')
        if ([301, 302, 303, 307, 308].includes(status) && location) {
          url = trustedUrl(location, url)
          continue
        }
        if (status !== 200 && status !== 206) {
          throw new UpdateError(
            `GitHub 请求失败（HTTP ${status}）`,
            status === 408 || status === 429 || status >= 500
          )
        }
        const encoding = response.headers.get('content-encoding')
        if (!response.body || (encoding && encoding !== 'identity')) {
          throw new UpdateError('更新响应格式错误')
        }
        await accept(response)
        const reader = response.body.getReader()
        try {
          for (;;) {
            timeout.refresh()
            const chunk = await reader.read().catch(() => {
              throw networkError()
            })
            if (chunk.done) return
            await append(chunk.value)
          }
        } finally {
          reader.releaseLock()
        }
      } finally {
        await response.body?.cancel().catch(() => undefined)
      }
    }
    throw new UpdateError('更新请求重定向过多')
  } finally {
    clearTimeout(timeout)
  }
}

export async function getMetadata(url: string): Promise<unknown> {
  return retry(async () => {
    const chunks: Uint8Array[] = []
    let bytes = 0
    await receive(
      url,
      AbortSignal.timeout(15_000),
      0,
      async ({ status, headers }) => {
        if (status !== 200 || Number(headers.get('content-length')) > MAX_METADATA) {
          throw new UpdateError('更新信息大小异常')
        }
      },
      async (chunk) => {
        bytes += chunk.byteLength
        if (bytes > MAX_METADATA) throw new UpdateError('更新信息过大')
        chunks.push(chunk)
      }
    )
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      throw new UpdateError('无法解析更新信息')
    }
  })
}

function invalidFile(): UpdateError {
  return new UpdateError('更新缓存路径不安全，请检查缓存目录权限')
}

async function checkDestination(path: string, asset: Asset): Promise<void> {
  const parent = dirname(path)
  if (
    !Number.isSafeInteger(asset.size) ||
    asset.size <= 0 ||
    !/^[a-f0-9]{64}$/.test(asset.sha256) ||
    basename(path) !== `${asset.sha256}.zip` ||
    resolve(path) !== path ||
    (await realpath(parent)) !== parent
  ) {
    throw invalidFile()
  }
  const info = await lstat(parent)
  if (!info.isDirectory() || info.uid !== process.getuid?.() || info.mode & 0o077) {
    throw invalidFile()
  }
}

function checkFile(info: Stats): void {
  if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || info.mode & 0o022) {
    throw invalidFile()
  }
}

async function existing(path: string): Promise<Stats | undefined> {
  try {
    const info = await lstat(path)
    checkFile(info)
    return info
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

function sameFile(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

async function discard(path: string, expected: Stats): Promise<void> {
  const current = await existing(path)
  if (current && sameFile(current, expected)) await unlink(path)
}

async function verifyFile(
  file: FileHandle,
  path: string,
  asset: Asset,
  signal?: AbortSignal
): Promise<void> {
  const info = await file.stat()
  checkFile(info)
  if (info.size !== asset.size) throw new UpdateError('更新包大小不符，请重新下载')
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  for (let offset = 0; offset < asset.size; ) {
    signal?.throwIfAborted()
    const { bytesRead } = await file.read(
      buffer,
      0,
      Math.min(buffer.length, asset.size - offset),
      offset
    )
    if (!bytesRead) throw new UpdateError('更新包不完整，请重新下载')
    hash.update(buffer.subarray(0, bytesRead))
    offset += bytesRead
  }
  const after = await existing(path)
  if (!after || !sameFile(info, after) || after.ctimeMs !== info.ctimeMs) {
    throw invalidFile()
  }
  if (hash.digest('hex') !== asset.sha256) throw new UpdateError('更新包校验失败，请重新下载')
}

const SAFE_OPEN = constants.O_NOFOLLOW | constants.O_NONBLOCK

function fileError(error: unknown): UpdateError {
  if (error instanceof UpdateError) return error
  if ((error as NodeJS.ErrnoException).code === 'ENOSPC') {
    return new UpdateError('磁盘空间不足，请清理后重试')
  }
  return new UpdateError('无法读写更新缓存，请检查磁盘和目录权限')
}

export async function verifyArchive(
  path: string,
  asset: Asset,
  opened?: FileHandle
): Promise<void> {
  try {
    await checkDestination(path, asset)
    if (!(await existing(path))) throw new UpdateError('更新包不存在，请重新下载')
    if (opened) return await verifyFile(opened, path, asset)
    const file = await open(path, SAFE_OPEN | constants.O_RDONLY)
    try {
      await verifyFile(file, path, asset)
    } finally {
      await file.close()
    }
  } catch (error) {
    throw fileError(error)
  }
}

async function transfer(
  file: FileHandle,
  destination: string,
  url: string,
  asset: Asset,
  signal: AbortSignal,
  progress: (info: Progress) => void
): Promise<void> {
  let offset = (await file.stat()).size
  if (offset === asset.size) {
    progress({ transferred: offset, total: asset.size, bytesPerSecond: 0, percent: 100 })
    return
  }
  if (offset > asset.size) throw new UpdateError('更新包大小异常，请重新下载')
  const disk = await statfs(dirname(destination))
  if (disk.bavail * disk.bsize < asset.size - offset + 32 * 1024 * 1024) {
    throw new UpdateError('磁盘空间不足，请清理后重试')
  }
  let lastOffset = offset
  let lastTime = performance.now()
  await receive(
    url,
    AbortSignal.any([signal, AbortSignal.timeout(30 * 60_000)]),
    offset,
    async ({ headers, status }) => {
      signal.throwIfAborted()
      const range = headers.get('content-range')
      const length = headers.get('content-length')
      if (status === 206) {
        if (!offset || range !== `bytes ${offset}-${asset.size - 1}/${asset.size}`) {
          throw new UpdateError('续传位置不匹配，请重新下载')
        }
      } else {
        if (range) throw new UpdateError('更新包响应范围异常')
        // 源站忽略 Range 时只允许从头重写，不能把完整包拼到旧分片之后。
        offset = 0
        lastOffset = 0
        await file.truncate(0)
      }
      if (length !== null && Number(length) !== asset.size - offset) {
        throw new UpdateError('更新包大小与发布信息不符')
      }
      progress({
        transferred: offset,
        total: asset.size,
        bytesPerSecond: 0,
        percent: (100 * offset) / asset.size
      })
    },
    async (chunk) => {
      signal.throwIfAborted()
      if (offset + chunk.byteLength > asset.size) throw new UpdateError('更新包超过预期大小')
      for (let written = 0; written < chunk.byteLength; ) {
        const { bytesWritten } = await file.write(
          chunk,
          written,
          chunk.byteLength - written,
          offset
        )
        if (!bytesWritten) throw new UpdateError('写入更新包失败')
        written += bytesWritten
        offset += bytesWritten
      }
      const now = performance.now()
      if (now - lastTime >= 150 || offset === asset.size) {
        progress({
          transferred: offset,
          total: asset.size,
          bytesPerSecond: Math.round(((offset - lastOffset) * 1000) / Math.max(1, now - lastTime)),
          percent: (100 * offset) / asset.size
        })
        lastTime = now
        lastOffset = offset
      }
    }
  )
  if (offset !== asset.size) throw networkError()
}

export async function downloadZip(
  url: string,
  destination: string,
  asset: Asset,
  signal: AbortSignal,
  progress: (info: Progress) => void
): Promise<void> {
  try {
    trustedUrl(url)
    signal.throwIfAborted()
    await checkDestination(destination, asset)
    const cached = await existing(destination)
    if (cached) {
      try {
        await verifyArchive(destination, asset)
      } catch (error) {
        signal.throwIfAborted()
        await discard(destination, cached)
        throw error
      }
      signal.throwIfAborted()
      progress({ transferred: asset.size, total: asset.size, bytesPerSecond: 0, percent: 100 })
      return
    }
    const partial = `${destination}.part`
    const old = await existing(partial)
    const flags = old ? 0 : constants.O_CREAT | constants.O_EXCL
    const file = await open(partial, SAFE_OPEN | constants.O_RDWR | flags, 0o600)
    try {
      const info = await file.stat()
      checkFile(info)
      if (old && !sameFile(old, info)) throw invalidFile()
      try {
        await retry(() => transfer(file, destination, url, asset, signal, progress), signal)
        await file.sync()
        await verifyFile(file, partial, asset, signal)
        signal.throwIfAborted()
        await checkDestination(destination, asset)
        if (await existing(destination)) throw invalidFile()
        await rename(partial, destination)
      } catch (error) {
        const resumable = signal.aborted || (error instanceof UpdateError && error.retryable)
        if (!resumable || (await file.stat()).size === 0) await discard(partial, info)
        throw error
      }
    } finally {
      await file.close()
    }
  } catch (error) {
    if (signal.aborted) throw new DOMException('已取消下载', 'AbortError')
    throw fileError(error)
  }
}
