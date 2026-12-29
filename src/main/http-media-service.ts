import path from 'node:path'
import fs from 'node:fs'
import type {
  DownloadFileRequest,
  DownloadFileResult,
  DownloadOriginalImageRequest,
  DownloadOriginalImageResult
} from '../shared/image-message-xml'
import { extractFileAttachMeta, FileAssetService } from './file-asset-service'
import { loadSettings } from './services/settings-store'
import {
  getChatDb,
  getFileMessageReference,
  getImageMessageReference,
  isReady,
  type FileMessageReference
} from './services/chat-service'
import { ImageDecryptService } from './image-decrypt-service'
import { ImageKeyConfigService } from './services/image-key-config-service'

export type HttpImageResult = {
  kind?: 'image' | 'file'
  buffer?: Buffer
  filePath?: string
  fileName?: string
  fileSize?: number
  mimeType: string
  quality?: 'original' | 'thumbnail'
  verification?: string
  source?: 'wechat' | 'downloaded'
}

export interface ReadMediaOptions {
  downloadOriginal?: boolean
  allowDownload?: boolean
}

export class HttpMediaError extends Error {
  constructor(
    public readonly code: 'NOT_READY' | 'NOT_FOUND' | 'NOT_IMAGE' | 'READ_FAILED' | 'TIMEOUT',
    message: string
  ) {
    super(message)
    this.name = 'HttpMediaError'
  }
}

let imageService: ImageDecryptService | null = null
let imageServiceKey = ''
let imageServiceClient: ReturnType<
  NonNullable<ReturnType<typeof getChatDb>>['getWcdb4Client']
> | null = null

let configuredOriginalImageDownloader:
  | ((req: DownloadOriginalImageRequest) => Promise<DownloadOriginalImageResult>)
  | undefined
let configuredFileDownloader:
  | ((req: DownloadFileRequest) => Promise<DownloadFileResult>)
  | undefined
let configuredDownloadedFilesDirProvider: (() => string) | undefined

export function setOriginalImageMediaDownloader(
  fn: ((req: DownloadOriginalImageRequest) => Promise<DownloadOriginalImageResult>) | undefined
): void {
  configuredOriginalImageDownloader = fn
}

export function setFileMediaDownloader(
  fn: ((req: DownloadFileRequest) => Promise<DownloadFileResult>) | undefined
): void {
  configuredFileDownloader = fn
}

export function setDownloadedFilesDirProvider(fn: (() => string) | undefined): void {
  configuredDownloadedFilesDirProvider = fn
}

function getImageService(): ImageDecryptService {
  const config = new ImageKeyConfigService()
  const imageConfig = config.getConfig()
  const aesKey = imageConfig.aesKey || ''
  const xorKey = imageConfig.xorKey || '0x40'
  const key = `${xorKey}:${aesKey}`
  const client = getChatDb()?.getWcdb4Client() || null
  if (!imageService || imageServiceKey !== key || imageServiceClient !== client) {
    imageService = new ImageDecryptService(xorKey, aesKey, client, loadSettings().dbRoot)
    imageServiceKey = key
    imageServiceClient = client
  }
  return imageService
}

function decodeDataUrl(value: string): { buffer: Buffer; mimeType: string } | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=]+)$/i.exec(value)
  if (!match) return null
  return { mimeType: match[1].toLowerCase(), buffer: Buffer.from(match[2], 'base64') }
}

function mimeTypeForFile(filePath: string, fileExt?: string): string {
  const ext = (fileExt || path.extname(filePath)).replace(/^\.+/, '').toLowerCase()
  const map: Record<string, string> = {
    md: 'text/markdown; charset=utf-8',
    txt: 'text/plain; charset=utf-8',
    csv: 'text/csv; charset=utf-8',
    json: 'application/json; charset=utf-8',
    html: 'text/html; charset=utf-8',
    htm: 'text/html; charset=utf-8',
    pdf: 'application/pdf',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    zip: 'application/zip',
    mp4: 'video/mp4',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  }
  return map[ext] || 'application/octet-stream'
}

function mapDownloadError(errorCode: string | undefined, message: string): HttpMediaError {
  if (errorCode === 'TIMEOUT' || errorCode === 'CDN_TIMEOUT') {
    return new HttpMediaError('TIMEOUT', message)
  }
  if (
    errorCode === 'NO_MANAGER_YET' ||
    errorCode === 'RUNTIME_NOT_READY' ||
    errorCode === 'LICENSE_REQUIRED' ||
    errorCode === 'HOST_UNREACHABLE' ||
    errorCode === 'WECHAT_NOT_RUNNING' ||
    errorCode === 'NOT_BOUND' ||
    errorCode === 'DB_NOT_READY'
  ) {
    return new HttpMediaError('NOT_READY', message)
  }
  return new HttpMediaError('NOT_FOUND', message)
}

async function readFileMedia(
  reference: FileMessageReference,
  options: ReadMediaOptions
): Promise<HttpImageResult> {
  const client = getChatDb()?.getWcdb4Client()
  if (!client) throw new HttpMediaError('NOT_READY', 'TraceMemo 数据库未初始化')

  let md5 = reference.fileMd5
  let fileSize = reference.fileSize
  if (!md5 || !fileSize) {
    const raw = client.getRawMessageContent(
      reference.sessionId,
      reference.localId,
      reference.createTime || undefined
    )
    if (raw) {
      const meta = extractFileAttachMeta(raw)
      md5 = md5 || meta.md5
      fileSize = fileSize || meta.fileSize
    }
  }

  const downloadedDir = configuredDownloadedFilesDirProvider?.()
  const fileService = new FileAssetService(client, downloadedDir ? [downloadedDir] : [])
  const resolved = fileService.resolve(reference.title, reference.createTime, {
    fileMd5: md5,
    fileSize
  })
  if (resolved.success && resolved.filePath && fs.existsSync(resolved.filePath)) {
    const stat = fs.statSync(resolved.filePath)
    return {
      kind: 'file',
      filePath: resolved.filePath,
      fileName: reference.title || resolved.fileName || path.basename(resolved.filePath),
      fileSize: stat.size,
      mimeType: mimeTypeForFile(resolved.filePath, reference.fileExt),
      source: resolved.source || 'wechat'
    }
  }

  if (options.allowDownload === false || !configuredFileDownloader) {
    throw new HttpMediaError('NOT_FOUND', `本地未找到文件：${reference.title}`)
  }

  const downloaded = await configuredFileDownloader({
    sessionId: reference.sessionId,
    localId: reference.localId,
    createTime: reference.createTime,
    title: reference.title,
    fileExt: reference.fileExt,
    fileSize,
    fileMd5: md5,
    forceDownload: true
  })
  if (!downloaded.success || !downloaded.filePath || !fs.existsSync(downloaded.filePath)) {
    throw mapDownloadError(downloaded.errorCode, downloaded.error || '文件下载失败')
  }
  const stat = fs.statSync(downloaded.filePath)
  return {
    kind: 'file',
    filePath: downloaded.filePath,
    fileName: reference.title || downloaded.fileName || path.basename(downloaded.filePath),
    fileSize: downloaded.fileSize ?? stat.size,
    mimeType: mimeTypeForFile(downloaded.filePath, reference.fileExt),
    verification: downloaded.verification,
    source: downloaded.source || 'downloaded'
  }
}

async function readDownloadedOriginalResult(
  dl: DownloadOriginalImageResult,
  service: ImageDecryptService
): Promise<HttpImageResult | null> {
  if (!dl.success) return null
  if (dl.data) {
    const inlineImage = decodeDataUrl(dl.data)
    if (inlineImage && inlineImage.buffer.length > 0) {
      return { kind: 'image', quality: 'original', ...inlineImage }
    }
  }
  if (dl.filePath && fs.existsSync(dl.filePath)) {
    const decoded = await service.decryptImageToBase64WithFallbackAsync(dl.filePath, false)
    if (decoded) {
      const image = decodeDataUrl(decoded.data)
      if (image && image.buffer.length > 0) {
        return { kind: 'image', quality: 'original', ...image }
      }
    }
    const rawBuffer = await fs.promises.readFile(dl.filePath)
    if (rawBuffer.length > 0) {
      return {
        kind: 'image',
        quality: 'original',
        buffer: rawBuffer,
        mimeType: mimeTypeForFile(dl.filePath, dl.fileType)
      }
    }
  }
  return null
}

async function readCachedOriginalImage(
  service: ImageDecryptService,
  imageMd5?: string,
  imageDatName?: string
): Promise<HttpImageResult | null> {
  if (!imageMd5 || typeof service.getCachedDecodedImage !== 'function') return null
  const datVariants = imageDatName ? [imageDatName, ''] : ['']
  for (const datKey of datVariants) {
    const cached = await service.getCachedDecodedImage([imageMd5, datKey, 'original'].join('|'))
    if (cached && !cached.isThumbnail && cached.data) {
      const image = decodeDataUrl(cached.data)
      if (image && image.buffer.length > 0) {
        return { kind: 'image', quality: 'original', ...image }
      }
    }
  }
  return null
}

export async function readImageMedia(
  messageId: string,
  options: ReadMediaOptions = {}
): Promise<HttpImageResult> {
  if (!isReady()) throw new HttpMediaError('NOT_READY', 'TraceMemo 数据库未初始化')

  const fileRef = getFileMessageReference(messageId)
  if (fileRef) {
    return readFileMedia(fileRef, options)
  }

  const reference = getImageMessageReference(messageId)
  if (!reference) throw new HttpMediaError('NOT_FOUND', '未找到媒体消息')
  if (!reference.imageMd5 && !reference.imageDatName) {
    throw new HttpMediaError('NOT_IMAGE', '消息不是可读取的图片消息')
  }

  const service = getImageService()
  let originalPath = await service.findImageFileAsync(reference.imageMd5, reference.imageDatName, {
    allowThumbnail: false,
    sessionId: reference.sessionId,
    createTime: reference.createTime
  })

  if (!originalPath) {
    const cachedOriginal = await readCachedOriginalImage(
      service,
      reference.imageMd5,
      reference.imageDatName
    )
    if (cachedOriginal) return cachedOriginal
  }

  if (!originalPath && options.downloadOriginal && configuredOriginalImageDownloader) {
    const dl = await configuredOriginalImageDownloader({
      sessionId: reference.sessionId,
      localId: reference.localId,
      createTime: reference.createTime,
      imageMd5: reference.imageMd5,
      imageDatName: reference.imageDatName
    })
    const downloadedOriginal = await readDownloadedOriginalResult(dl, service)
    if (downloadedOriginal) return downloadedOriginal
    originalPath = await service.findImageFileAsync(reference.imageMd5, reference.imageDatName, {
      allowThumbnail: false,
      sessionId: reference.sessionId,
      createTime: reference.createTime
    })
  }

  const thumbnailPath = originalPath
    ? null
    : await service.findImageFileAsync(reference.imageMd5, reference.imageDatName, {
        allowThumbnail: true,
        sessionId: reference.sessionId,
        createTime: reference.createTime
      })

  if (!originalPath && !thumbnailPath && options.allowDownload !== false && configuredOriginalImageDownloader) {
    const dl = await configuredOriginalImageDownloader({
      sessionId: reference.sessionId,
      localId: reference.localId,
      createTime: reference.createTime,
      imageMd5: reference.imageMd5,
      imageDatName: reference.imageDatName
    })
    const downloadedOriginal = await readDownloadedOriginalResult(dl, service)
    if (downloadedOriginal) return downloadedOriginal
  }

  const targetPath = originalPath || thumbnailPath
  if (!targetPath) throw new HttpMediaError('NOT_FOUND', '图片文件不存在')

  const decoded = await service.decryptImageToBase64WithFallbackAsync(targetPath, true)
  if (!decoded) throw new HttpMediaError('READ_FAILED', '图片读取或解密失败')
  const image = decodeDataUrl(decoded.data)
  if (!image || image.buffer.length === 0) {
    throw new HttpMediaError('READ_FAILED', '图片数据无效')
  }
  return {
    kind: 'image',
    quality: originalPath ? 'original' : 'thumbnail',
    ...image
  }
}

export function resetHttpMediaService(): void {
  imageService = null
  imageServiceKey = ''
  imageServiceClient = null
}
