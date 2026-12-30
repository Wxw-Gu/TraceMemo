import { constants, type Stats } from 'node:fs'
import * as fs from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, posix } from 'node:path'
import { Readable } from 'node:stream'
import { Open } from 'unzipper'

// Electron 会把 app.asar 当成虚拟目录，解包和清理暂存目录都需要原生文件接口。
const { lstat, mkdir, open, realpath, rm, statfs, symlink }: typeof fs = process.versions.electron
  ? createRequire(process.execPath)('original-fs').promises
  : fs

const bundle = 'TraceMemo.app'
const directory = 0o040000
const regular = 0o100000
const link = 0o120000

interface Entry {
  path: string
  pathBuffer: Buffer
  externalFileAttributes: number
  offsetToLocalFileHeader: number
  uncompressedSize: number
  compressedSize: number
  flags: number
  compressionMethod: number
  stream(): Readable
}

function requireSafe(condition: boolean): void {
  if (!condition) throw new Error('更新包内的文件或路径不安全，已停止解压')
}

function entryName(entry: Entry): string {
  const path = entry.path
  const name = path.replace(/\/$/, '')
  const parts = name.split('/')
  requireSafe(
    Buffer.from(path).equals(entry.pathBuffer) &&
      path.length < 1024 &&
      parts[0] === bundle &&
      parts.every((part) => !!part && part !== '.' && part !== '..' && !/[\\:\p{Cc}]/u.test(part))
  )
  return name
}

async function inspect(files: Entry[], archive: FileHandle): Promise<number> {
  requireSafe(files.length > 0 && files.length <= 20000)
  const paths = new Map<string, number>()
  let bytes = 0
  for (const entry of files) {
    const kind = (entry.externalFileAttributes >>> 16) & 0o170000
    const key = entryName(entry).normalize('NFD').toLowerCase()
    requireSafe(
      !paths.has(key) &&
        (entry.flags & 1) === 0 &&
        [0, 8].includes(entry.compressionMethod) &&
        [directory, regular, link].includes(kind) &&
        (kind === directory) === entry.path.endsWith('/') &&
        (kind !== directory || entry.uncompressedSize === 0) &&
        (kind !== link || entry.uncompressedSize <= 1024) &&
        Number.isSafeInteger(entry.uncompressedSize) &&
        entry.uncompressedSize >= 0 &&
        entry.uncompressedSize <= 1024 ** 3
    )
    paths.set(key, kind)
    bytes += entry.uncompressedSize
    requireSafe(bytes <= 2 * 1024 ** 3)

    const header = Buffer.alloc(30 + entry.pathBuffer.length)
    const { bytesRead } = await archive.read(
      header,
      0,
      header.length,
      entry.offsetToLocalFileHeader
    )
    requireSafe(
      bytesRead === header.length &&
        header.readUInt32LE() === 0x04034b50 &&
        header.readUInt16LE(6) === entry.flags &&
        header.readUInt16LE(8) === entry.compressionMethod &&
        header.readUInt16LE(26) === entry.pathBuffer.length &&
        header.subarray(30).equals(entry.pathBuffer)
    )
  }
  requireSafe(paths.get(bundle.toLowerCase()) === directory)
  for (const key of paths.keys()) {
    if (key.includes('/')) requireSafe(paths.get(posix.dirname(key)) === directory)
  }
  return bytes
}

async function unpack(entry: Entry, file?: FileHandle): Promise<string> {
  const parts: Buffer[] = []
  let length = 0
  for await (const chunk of entry.stream()) {
    length += chunk.length
    requireSafe(length <= entry.uncompressedSize)
    if (file) await file.writeFile(chunk)
    else parts.push(chunk)
  }
  requireSafe(length === entry.uncompressedSize)
  return Buffer.concat(parts).toString('utf8')
}

// unzipper 会销毁每个条目的流，按位置读取可让所有条目共用验签时打开的文件。
async function* readRange(archive: FileHandle, start: number, end: number): AsyncGenerator<Buffer> {
  for (let offset = start; offset < end; ) {
    const buffer = Buffer.allocUnsafe(Math.min(end - offset, 64 * 1024))
    const { bytesRead } = await archive
      .read(buffer, 0, buffer.length, offset)
      .catch(() => ({ bytesRead: 0 }))
    if (!bytesRead) break
    offset += bytesRead
    yield buffer.subarray(0, bytesRead)
  }
}

export async function removeStaging(
  work: string,
  identity: Pick<Stats, 'dev' | 'ino'>
): Promise<void> {
  const current = await lstat(work)
  requireSafe(
    current.isDirectory() &&
      current.dev === identity.dev &&
      current.ino === identity.ino &&
      (await realpath(work)) === work
  )
  await rm(work, { recursive: true, force: true })
}

export async function extractApp(
  zip: string,
  work: string,
  verify?: (file: FileHandle) => Promise<void>
): Promise<string> {
  const info = await lstat(work)
  requireSafe(
    info.isDirectory() &&
      info.uid === process.getuid?.() &&
      !(info.mode & 0o077) &&
      (await realpath(work)) === work
  )
  const archive = await open(zip, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = await archive.stat()
    requireSafe(before.isFile() && before.size > 0 && before.size <= 1024 ** 3)
    await verify?.(archive)
    const source = {
      size: async (): Promise<number> => before.size,
      stream(start: number, length?: number): Readable {
        const end = length ? Math.min(before.size, start + length) : before.size
        return Readable.from(readRange(archive, start, end), { objectMode: false })
      }
    }
    const files: Entry[] = (await Open.custom(source)).files
    const required = await inspect(files, archive)
    const disk = await statfs(work)
    if (disk.bsize * disk.bavail < required + 64 * 1024 ** 2) {
      throw new Error('安装目录磁盘空间不足，请清理后重试')
    }
    const links = new Map<string, string>()
    // 所有文件写完后才允许创建框架链接，避免写入路径经过包内链接。
    for (const entry of files.sort((a, b) => a.path.length - b.path.length)) {
      const path = join(work, entryName(entry))
      const mode = entry.externalFileAttributes >>> 16
      const kind = mode & 0o170000
      requireSafe((await realpath(dirname(path))) === dirname(path))
      if (kind === directory) {
        await mkdir(path, { mode: 0o755 })
      } else if (kind === link) {
        const target = await unpack(entry)
        requireSafe(
          entry.path.startsWith(bundle + '/Contents/Frameworks/') &&
            target
              .split('/')
              .every(
                (part) => !!part && part !== '..' && part !== '.' && !/[\\:\p{Cc}]/u.test(part)
              )
        )
        links.set(path, target)
      } else {
        const file = await open(path, 'wx', mode & 0o111 ? 0o755 : 0o644)
        try {
          await unpack(entry, file)
        } finally {
          await file.close()
        }
      }
    }
    const app = join(work, bundle)
    for (const [path, target] of links) {
      requireSafe((await realpath(dirname(path))) === dirname(path))
      await symlink(target, path)
    }
    for (const path of links.keys()) requireSafe((await realpath(path)).startsWith(app + '/'))
    const after = await lstat(zip)
    requireSafe(
      before.dev === after.dev && before.ino === after.ino && before.ctimeMs === after.ctimeMs
    )
    return app
  } finally {
    await archive.close()
  }
}
