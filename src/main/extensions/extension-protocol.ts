import { promises as fs } from 'node:fs'
import path from 'node:path'
import { protocol } from 'electron'
import { isSafeRelativeEntryPath } from '../../shared/extensions/manifest'
import { isPathInside, type ExtensionPaths } from './extension-paths'

export const EXTENSION_SCHEME = 'tm-extension'
export const EXTENSION_PRIVATE_DATA_PREFIX = '_data/'

const ALLOWED_PRIVATE_DATA_DIRS = ['rendered/', 'media-cache/'] as const

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm'
}

/** 扩展私有预览只放行静态媒体文件，禁止读取脚本、HTML 或 storage.json。 */
const PRIVATE_MEDIA_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4'
}

const MAX_CODE_FILE_BYTES = 20 * 1024 * 1024
const MAX_PRIVATE_IMAGE_AUDIO_BYTES = 25 * 1024 * 1024
const MAX_PRIVATE_VIDEO_BYTES = 100 * 1024 * 1024

const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "media-src 'self' data: https:",
  "font-src 'self' data:",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ')

const PRIVATE_MEDIA_CSP = "default-src 'none'; sandbox"

/** 为位于扩展私有目录 rendered/ 或 media-cache/ 下的媒体文件构造受控预览 URL。 */
export function buildExtensionPrivateMediaPreviewUrl(
  extensionId: string,
  extensionDataRoot: string,
  filePath: string
): string | undefined {
  const id = String(extensionId || '').trim().toLowerCase()
  if (!/^[a-z0-9.-]{3,128}$/.test(id)) return undefined
  const root = path.resolve(extensionDataRoot)
  const target = path.resolve(filePath)
  if (!isPathInside(root, target)) return undefined
  const relative = path.relative(root, target).replace(/\\/g, '/')
  if (!isSafeRelativeEntryPath(relative)) return undefined
  if (!ALLOWED_PRIVATE_DATA_DIRS.some((prefix) => relative.startsWith(prefix))) return undefined
  const ext = path.extname(relative).toLowerCase()
  if (!(ext in PRIVATE_MEDIA_MIME_TYPES)) return undefined
  const encodedPath = relative
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return `${EXTENSION_SCHEME}://${id}/${EXTENSION_PRIVATE_DATA_PREFIX}${encodedPath}`
}

export interface ResolvedExtensionProtocolFile {
  realFile: string
  contentType: string
  csp: string
  size: number
  isPrivateMedia: boolean
}

/** 扩展协议统一解析器：支持扩展代码文件与受控的 `_data/{rendered,media-cache}/` 媒体只读预览。 */
export async function resolveExtensionProtocolFile(
  requestUrl: string,
  dependencies: ExtensionProtocolDependencies
): Promise<ResolvedExtensionProtocolFile | null> {
  const url = new URL(requestUrl)
  if (url.protocol !== `${EXTENSION_SCHEME}:`) return null
  const extensionId = url.hostname.toLowerCase()
  if (!/^[a-z0-9.-]{3,128}$/.test(extensionId)) return null
  const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '')
  if (!isSafeRelativeEntryPath(relative)) return null

  const isPrivateMedia = relative.startsWith(EXTENSION_PRIVATE_DATA_PREFIX)
  if (isPrivateMedia) {
    // 只有已安装的扩展允许解析私有预览文件。
    if (!dependencies.resolveRoot(extensionId)) return null
    const subPath = relative.slice(EXTENSION_PRIVATE_DATA_PREFIX.length)
    if (!isSafeRelativeEntryPath(subPath)) return null
    if (!ALLOWED_PRIVATE_DATA_DIRS.some((prefix) => subPath.startsWith(prefix))) return null

    const ext = path.extname(subPath).toLowerCase()
    const contentType = PRIVATE_MEDIA_MIME_TYPES[ext]
    if (!contentType) return null

    const dataRoot = dependencies.paths.extensionDataDir(extensionId)
    const resolved = path.resolve(dataRoot, subPath)
    if (!isPathInside(dataRoot, resolved)) return null
    const lstat = await fs.lstat(resolved).catch(() => null)
    if (!lstat || lstat.isSymbolicLink() || !lstat.isFile()) return null
    const realRoot = await fs.realpath(dataRoot).catch(() => null)
    const realFile = await fs.realpath(resolved).catch(() => null)
    if (!realRoot || !realFile || !isPathInside(realRoot, realFile)) return null

    const maxBytes = ext === '.mp4' ? MAX_PRIVATE_VIDEO_BYTES : MAX_PRIVATE_IMAGE_AUDIO_BYTES
    if (lstat.size <= 0 || lstat.size > maxBytes) return null
    return {
      realFile,
      contentType,
      csp: PRIVATE_MEDIA_CSP,
      size: lstat.size,
      isPrivateMedia: true
    }
  }

  const root = dependencies.resolveRoot(extensionId)
  if (!root) return null
  const resolved = path.resolve(root, relative)
  if (!isPathInside(root, resolved)) return null
  const realRoot = await fs.realpath(root).catch(() => null)
  const realFile = await fs.realpath(resolved).catch(() => null)
  if (!realRoot || !realFile || !isPathInside(realRoot, realFile)) return null

  const stat = await fs.stat(realFile).catch(() => null)
  if (!stat || !stat.isFile() || stat.size > MAX_CODE_FILE_BYTES) return null
  const contentType =
    MIME_TYPES[path.extname(realFile).toLowerCase()] || 'application/octet-stream'
  return {
    realFile,
    contentType,
    csp: PAGE_CSP,
    size: stat.size,
    isPrivateMedia: false
  }
}

/** 扩展页面协议：只接受 `tm-extension://<extensionId>/<path>`，realpath 必须仍在。 */
export function registerExtensionScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: EXTENSION_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: false,
        stream: true
      }
    }
  ])
}

export interface ExtensionProtocolDependencies {
  paths: ExtensionPaths
  /** 解析代码根目录：开发模式指向外部源码，必须与后台/Manifest 用同一解析器。 */
  resolveRoot: (extensionId: string) => string | null
}

export function installExtensionProtocolHandler(dependencies: ExtensionProtocolDependencies): void {
  protocol.handle(EXTENSION_SCHEME, async (request) => {
    try {
      const resolved = await resolveExtensionProtocolFile(request.url, dependencies)
      if (!resolved) return notFound()
      const body = await fs.readFile(resolved.realFile)
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': resolved.contentType,
          'Content-Security-Policy': resolved.csp,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store'
        }
      })
    } catch {
      return notFound()
    }
  })
}

function notFound(): Response {
  return new Response('Not found', {
    status: 404,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' }
  })
}
