import crypto from 'crypto'
import fs from 'fs-extra'
import path from 'path'
import type { Wcdb4Client, Wcdb4FileHardlink } from './wcdb4-client'

export type FileAssetResult = {
  success: boolean
  filePath?: string
  fileName?: string
  fileSize?: number
  source?: 'wechat' | 'downloaded'
  error?: string
}

export type FileAssetResolveOptions = {
  fileMd5?: string
  fileSize?: number
}

export type FileAttachXmlMeta = {
  xml: string
  cdnAttachUrl?: string
  aesKey?: string
  md5?: string
  fileExt?: string
  fileSize?: number
  title?: string
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const monthName = (timestamp?: number): string => {
  if (!timestamp) return ''
  const date = new Date(timestamp * 1000)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

const stripCdata = (raw: string): string =>
  raw.trim().replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '').trim()

const decodeXmlEntities = (value: string): string =>
  value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')

const readXmlTag = (xml: string, name: string): string => {
  const match = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(xml)
  return match ? decodeXmlEntities(stripCdata(match[1])) : ''
}

/** 优先从 <appattach> 读取附件元数据并回退到顶层 <appmsg>，同时忽略 <refermsg>。 */
export function extractFileAttachMeta(rawXml: string): FileAttachXmlMeta {
  const xml = String(rawXml || '').trim()
  const withoutRefer = xml.replace(/<refermsg\b[^>]*>[\s\S]*?<\/refermsg>/gi, '')
  const attachMatch = /<appattach\b[^>]*>([\s\S]*?)<\/appattach>/i.exec(withoutRefer)
  const attachScope = attachMatch ? attachMatch[1] : ''
  const readField = (name: string): string =>
    (attachScope ? readXmlTag(attachScope, name) : '') || readXmlTag(withoutRefer, name)

  const md5Raw = readField('md5').toLowerCase()
  const md5 = /^[0-9a-f]{32}$/.test(md5Raw) ? md5Raw : undefined
  const parsedSize = Number.parseInt(readField('totallen') || '0', 10)
  const fileExt = readField('fileext').replace(/^\.+/, '').toLowerCase() || undefined
  const title = readXmlTag(withoutRefer, 'title') || undefined

  return {
    xml,
    cdnAttachUrl: readField('cdnattachurl') || undefined,
    aesKey: readField('aeskey') || undefined,
    md5,
    fileExt,
    fileSize: parsedSize > 0 ? parsedSize : undefined,
    title
  }
}

export function buildDownloadedFileTargetName(
  displayName: string,
  md5?: string,
  createTime?: number
): string {
  const safeName =
    path
      .basename(String(displayName || '').replace(/\\/g, '/'))
      .replace(/[<>:"/\\|?*]/g, '_') || 'file.bin'
  const normalizedMd5 = String(md5 || '').trim().toLowerCase()
  if (/^[0-9a-f]{32}$/.test(normalizedMd5)) {
    return `${normalizedMd5.slice(0, 8)}_${safeName}`
  }
  const ts = typeof createTime === 'number' && Number.isFinite(createTime) && createTime > 0
    ? Math.trunc(createTime)
    : 0
  return ts > 0 ? `t${ts}_${safeName}` : safeName
}

const md5Cache = new Map<string, string>()
const MD5_CACHE_MAX = 512

function computeFileMd5Sync(filePath: string, size: number, mtimeMs: number): string {
  const cacheKey = `${filePath}|${size}|${mtimeMs}`
  const cached = md5Cache.get(cacheKey)
  if (cached) return cached

  const hash = crypto.createHash('md5')
  const fd = fs.openSync(filePath, 'r')
  try {
    const chunk = Buffer.allocUnsafe(1024 * 1024)
    let bytesRead = 0
    while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      hash.update(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead))
    }
  } finally {
    fs.closeSync(fd)
  }

  const digest = hash.digest('hex').toLowerCase()
  if (md5Cache.size >= MD5_CACHE_MAX) {
    const oldest = md5Cache.keys().next().value
    if (oldest) md5Cache.delete(oldest)
  }
  md5Cache.set(cacheKey, digest)
  return digest
}

type FileAssetClient = Pick<Wcdb4Client, 'getAccountRoot'> & {
  resolveFileHardlink?: (md5: string) => Wcdb4FileHardlink | null
}

type IndexedFileEntry = {
  filePath: string
  fileName: string
  month: string
  mtimeMs: number
  size: number
}

export class FileAssetService {
  private index:
    | {
        root: string
        files: IndexedFileEntry[]
      }
    | undefined

  constructor(
    private readonly client: FileAssetClient,
    private readonly extraDownloadDirs: string[] = []
  ) {}

  resolve(
    fileTitle: string,
    createTime?: number,
    optionsOrMd5?: string | FileAssetResolveOptions
  ): FileAssetResult {
    const normalizedTitle = path.basename(
      String(fileTitle || '')
        .trim()
        .replace(/\\/g, '/')
    )
    if (!normalizedTitle) return { success: false, error: '文件名为空，无法定位本地附件' }

    const rawMd5 = typeof optionsOrMd5 === 'string' ? optionsOrMd5 : optionsOrMd5?.fileMd5
    const rawSize = typeof optionsOrMd5 === 'object' ? optionsOrMd5?.fileSize : undefined
    const expectedMd5 = /^[0-9a-f]{32}$/i.test(String(rawMd5 || '').trim())
      ? String(rawMd5).trim().toLowerCase()
      : ''
    const expectedSize =
      typeof rawSize === 'number' && Number.isFinite(rawSize) && rawSize > 0
        ? Math.trunc(rawSize)
        : 0

    // L1: 优先命中本应用已下载目录（带严格指纹或时间戳校验）
    const downloadedHit = this.resolveInExtraDirs(
      normalizedTitle,
      expectedMd5,
      expectedSize,
      createTime
    )
    if (downloadedHit) return downloadedHit

    // L2: 优先查询微信原生 file_hardlink_info_v4，免扫整个 msg/file 目录
    if (expectedMd5 && typeof this.client.resolveFileHardlink === 'function') {
      const hardlinkHit = this.resolveViaHardlink(expectedMd5, expectedSize)
      if (hardlinkHit) return hardlinkHit
    }

    const configuredRoot = path.resolve(this.client.getAccountRoot(), 'msg', 'file')
    if (!fs.existsSync(configuredRoot)) {
      return { success: false, error: '本地文件附件目录不存在' }
    }
    const root = fs.realpathSync(configuredRoot)

    const preferredMonth = monthName(createTime)
    // 既无 MD5 又无消息时间时，拒绝全盘盲配同名旧文件。
    if (!expectedMd5 && !preferredMonth) {
      return { success: false, error: `本地未找到文件附件：${normalizedTitle}` }
    }

    const extension = path.extname(normalizedTitle)
    const stem = normalizedTitle.slice(0, normalizedTitle.length - extension.length)
    const duplicatePattern = new RegExp(
      `^${escapeRegExp(stem)}(?:\\(\\d+\\))?${escapeRegExp(extension)}$`,
      'i'
    )
    const expectedTime = createTime ? createTime * 1000 : 0

    const pickCandidate = (entries: IndexedFileEntry[]): IndexedFileEntry | undefined => {
      let candidates = entries.filter(({ fileName }) => duplicatePattern.test(fileName))
      if (expectedSize > 0) {
        candidates = candidates.filter((entry) => entry.size === expectedSize)
      }
      candidates.sort((left, right) => {
        const leftPreferred = left.month === preferredMonth ? 1 : 0
        const rightPreferred = right.month === preferredMonth ? 1 : 0
        if (leftPreferred !== rightPreferred) return rightPreferred - leftPreferred
        const leftExact = left.fileName === normalizedTitle ? 1 : 0
        const rightExact = right.fileName === normalizedTitle ? 1 : 0
        if (leftExact !== rightExact) return rightExact - leftExact
        if (expectedTime) {
          const timeDifference =
            Math.abs(left.mtimeMs - expectedTime) - Math.abs(right.mtimeMs - expectedTime)
          if (timeDifference) return timeDifference
        }
        return left.fileName.localeCompare(right.fileName)
      })
      return expectedMd5
        ? candidates.find((entry) =>
            this.matchesMd5(entry.filePath, entry.size, entry.mtimeMs, expectedMd5)
          )
        : candidates[0]
    }

    let selected: IndexedFileEntry | undefined
    if (!expectedMd5 && preferredMonth) {
      // 无 MD5 时只读当月目录，不扫描其他月份。
      selected = pickCandidate(this.scanMonthDir(root, preferredMonth))
    } else {
      const usedCachedIndex = this.index?.root === root
      selected = pickCandidate(this.getIndex(root))
      if (!selected && usedCachedIndex) {
        this.index = undefined
        selected = pickCandidate(this.getIndex(root))
      }
    }

    if (!selected) {
      return { success: false, error: `本地未找到文件附件：${normalizedTitle}` }
    }
    return {
      success: true,
      filePath: selected.filePath,
      fileName: selected.fileName,
      fileSize: selected.size,
      source: 'wechat'
    }
  }

  private resolveViaHardlink(expectedMd5: string, expectedSize: number): FileAssetResult | null {
    const hit = this.client.resolveFileHardlink?.(expectedMd5)
    if (!hit?.full_path || !this.isFile(hit.full_path)) return null
    const stat = this.safeStat(hit.full_path)
    if (!stat) return null
    if (expectedSize > 0 && stat.size !== expectedSize) return null
    if (!this.matchesMd5(hit.full_path, stat.size, stat.mtimeMs, expectedMd5)) return null
    return {
      success: true,
      filePath: hit.full_path,
      fileName: hit.file_name || path.basename(hit.full_path),
      fileSize: stat.size,
      source: 'wechat'
    }
  }

  private resolveInExtraDirs(
    normalizedTitle: string,
    expectedMd5: string,
    expectedSize: number,
    createTime?: number
  ): FileAssetResult | null {
    const safeTitle = normalizedTitle.replace(/[<>:"/\\|?*]/g, '_')
    const md5Prefix = expectedMd5.length >= 8 ? expectedMd5.slice(0, 8) : ''
    const ts =
      typeof createTime === 'number' && Number.isFinite(createTime) && createTime > 0
        ? Math.trunc(createTime)
        : 0

    // 无 MD5 时禁止仅靠裸文件名碰瓷其他消息的同名下载文件。
    if (!expectedMd5 && expectedSize <= 0 && ts <= 0) return null

    const candidateNames = expectedMd5
      ? [`${md5Prefix}_${safeTitle}`, `${expectedMd5}${path.extname(safeTitle)}`, safeTitle]
      : ts > 0
        ? expectedSize > 0
          ? [`t${ts}_${safeTitle}`, safeTitle]
          : [`t${ts}_${safeTitle}`]
        : [safeTitle]

    for (const rawDir of this.extraDownloadDirs) {
      if (!rawDir || !fs.existsSync(rawDir)) continue
      const root = fs.realpathSync(rawDir)
      const entries = fs.readdirSync(root)
      for (const name of candidateNames) {
        const matched = entries.find((entry) => entry.toLowerCase() === name.toLowerCase())
        if (!matched) continue
        const candidate = path.resolve(root, matched)
        if (!this.isSafeChild(root, candidate) || !this.isFile(candidate)) continue
        const real = fs.realpathSync(candidate)
        if (!this.isSafeChild(root, real)) continue
        const stat = this.safeStat(real)
        if (!stat) continue
        if (expectedSize > 0 && stat.size !== expectedSize) continue
        if (expectedMd5 && !this.matchesMd5(real, stat.size, stat.mtimeMs, expectedMd5)) continue
        return {
          success: true,
          filePath: real,
          fileName: normalizedTitle,
          fileSize: stat.size,
          source: 'downloaded'
        }
      }
    }
    return null
  }

  private matchesMd5(filePath: string, size: number, mtimeMs: number, expectedMd5: string): boolean {
    try {
      return computeFileMd5Sync(filePath, size, mtimeMs) === expectedMd5
    } catch {
      return false
    }
  }

  private isSafeChild(root: string, candidate: string): boolean {
    return candidate === root || candidate.startsWith(`${root}${path.sep}`)
  }

  private scanMonthDir(root: string, month: string): IndexedFileEntry[] {
    const monthPath = path.resolve(root, month)
    if (!this.isSafeChild(root, monthPath) || !this.isDirectory(monthPath)) return []
    const files: IndexedFileEntry[] = []
    for (const fileName of fs.readdirSync(monthPath)) {
      const candidate = path.resolve(monthPath, fileName)
      if (!this.isSafeChild(root, candidate) || !this.isFile(candidate)) continue
      const filePath = fs.realpathSync(candidate)
      if (!this.isSafeChild(root, filePath)) continue
      const stat = this.safeStat(filePath)
      if (!stat) continue
      files.push({ filePath, fileName, month, mtimeMs: stat.mtimeMs, size: stat.size })
    }
    return files
  }

  private getIndex(root: string): IndexedFileEntry[] {
    if (this.index?.root === root) return this.index.files
    const files: IndexedFileEntry[] = []
    for (const month of fs.readdirSync(root)) {
      files.push(...this.scanMonthDir(root, month))
    }
    this.index = { root, files }
    return files
  }

  private isDirectory(filePath: string): boolean {
    try {
      return fs.statSync(filePath).isDirectory()
    } catch {
      return false
    }
  }

  private isFile(filePath: string): boolean {
    try {
      return fs.statSync(filePath).isFile()
    } catch {
      return false
    }
  }

  private safeStat(filePath: string): { size: number; mtimeMs: number } | null {
    try {
      const stat = fs.statSync(filePath)
      return { size: stat.size, mtimeMs: stat.mtimeMs }
    } catch {
      return null
    }
  }
}
