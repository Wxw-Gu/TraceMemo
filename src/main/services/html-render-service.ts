import { BrowserWindow } from 'electron'
import crypto from 'node:crypto'
import fs from 'fs-extra'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ExtensionError } from '../../shared/extensions/errors'
import { isSafeRelativeEntryPath } from '../../shared/extensions/manifest'
import { isPathInside } from '../extensions/extension-paths'
import { buildExtensionPrivateMediaPreviewUrl } from '../extensions/extension-protocol'

const DEFAULT_WIDTH = 430
const MIN_WIDTH = 240
const DEFAULT_MAX_WIDTH = 1600
const DEFAULT_MIN_HEIGHT = 120
/**
 * 单张长图的高度上限（CSS 像素）。
 *
 * 24000 是 Windows 实机能稳定渲染的高度；超出部分不报错、只被裁掉，
 * 因此必须同时回报 truncated，让调用方能区分完整长图与半张图。
 */
const DEFAULT_MAX_HEIGHT = 24_000
const HARD_MAX_HEIGHT = 25_000
const DEFAULT_MAX_HTML_BYTES = 1024 * 1024
const DEFAULT_MAX_PNG_BYTES = 20 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_MAX_CONCURRENT = 2
const MIN_VALID_PNG_BYTES = 100

/** 禁止脚本、外链、表单与框架：只允许内联样式与 data: 图片/字体。 */
export const STATIC_RENDER_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src 'none'; script-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';"

const FORBIDDEN_HTML_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /<\s*script\b/i, reason: '不允许包含 script 标签' },
  { pattern: /<\s*(?:iframe|frame|frameset|object|embed|applet|base)\b/i, reason: '不允许包含外部嵌入或重定向标签' },
  { pattern: /<\s*meta\b[^>]*http-equiv\s*=\s*['"]?\s*refresh/i, reason: '不允许包含 meta refresh 跳转' },
  { pattern: /\bon[a-z]{2,32}\s*=/i, reason: '不允许包含内联事件处理属性' },
  { pattern: /\b(?:javascript|vbscript)\s*:/i, reason: '不允许包含脚本协议 URL' },
  { pattern: /\b(?:src|href|xlink:href|srcset|action|poster)\s*=\s*['"]?\s*(?:https?:|wss?:|ftp:|file:|\/\/)/i, reason: '不允许引用外部网络或本地文件资源' },
  { pattern: /@import\b/i, reason: '不允许在样式中使用 @import 加载外部资源' },
  { pattern: /url\(\s*['"]?\s*(?:https?:|wss?:|ftp:|file:|\/\/)/i, reason: '不允许在样式中引用外部网络或本地文件 URL' }
]

export interface RenderBlockedRequestDetails {
  url: string
  method: string
  resourceType: string
}

export interface RenderWindowAdapter {
  loadFile: (filePath: string) => Promise<void>
  onceReadyToShow: (callback: () => void) => void
  onceResize: (callback: () => void) => void
  getContentSize: () => [number, number]
  setContentSize: (width: number, height: number) => void
  executeJavaScript: (code: string) => Promise<unknown>
  capturePage: (rect: { x: number; y: number; width: number; height: number }) => Promise<Buffer>
  installRequestFilter: (
    handler: (
      details: RenderBlockedRequestDetails,
      callback: (response: { cancel: boolean }) => void
    ) => void
  ) => void
  clearRequestFilter: () => void
  isDestroyed: () => boolean
  destroy: () => void
}

export interface RenderFileToPngOptions {
  htmlPath: string
  pngPath: string
  width?: number
  maxWidth?: number
  minHeight?: number
  maxHeight?: number
  backgroundColor?: string
  timeoutMs?: number
  maxPngBytes?: number
  minPngBytes?: number
  /** 为 true 时在 HTTP 响应头追加严格 CSP，适合不可信静态 HTML。 */
  enforceStaticCsp?: boolean
  /** 捕获前的帧稳定等待（毫秒）；真实 Electron 默认 100ms，单元测试注入窗口时为 0。 */
  settleMs?: number
  onBlockedRequest?: (details: RenderBlockedRequestDetails, reason: string) => void
}

export interface RenderFileToPngResult {
  pngPath: string
  width: number
  height: number
  pixelWidth?: number
  pixelHeight?: number
  deviceScaleFactor?: number
  /** 页面真实内容高度（CSS 像素），可能大于 height。 */
  contentHeight: number
  /** 内容超过高度上限被裁切时为 true；调用方应据此提示或拆图。 */
  truncated: boolean
  bytes: number
  sha256: string
  imageDataUrl: string
}

export interface RenderExtensionHtmlOptions {
  extensionId?: string
  html: string
  css?: string
  /** 扩展私有数据根目录；生成的 PNG 必须落在此目录内。 */
  extensionDataRoot: string
  /** 可选相对文件名（默认 `rendered/render-<timestamp>.png`）。 */
  fileName?: string
  width?: number
  maxHeight?: number
  backgroundColor?: string
  timeoutMs?: number
}

export interface RenderExtensionHtmlResult {
  path: string
  previewUrl?: string
  width: number
  height: number
  pixelWidth?: number
  pixelHeight?: number
  deviceScaleFactor?: number
  /** 页面真实内容高度（CSS 像素），可能大于 height。 */
  contentHeight: number
  /** 内容超过高度上限被裁掉时为 true。 */
  truncated: boolean
  bytes: number
  mimeType: 'image/png'
  sha256: string
}

export interface HtmlRenderServiceDependencies {
  createWindow?: (options: {
    width: number
    height: number
    backgroundColor: string
    partition: string
    enforceStaticCsp: boolean
  }) => RenderWindowAdapter
  maxConcurrent?: number
  maxHtmlBytes?: number
  maxPngBytes?: number
  tempDir?: string
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(min, Math.min(max, Math.round(parsed)))
}

function normalizeBackgroundColor(value: unknown): string {
  const raw = String(value || '').trim()
  if (/^#[0-9a-fA-F]{3,8}$/.test(raw)) return raw
  return '#ffffff'
}

/** 静态 HTML 安全校验：在进入 BrowserWindow 之前阻断脚本、事件处理器和外链。 */
export function assertSafeStaticHtml(html: string, css = '', maxBytes = DEFAULT_MAX_HTML_BYTES): void {
  const htmlText = String(html ?? '')
  const cssText = String(css ?? '')
  if (!htmlText.trim()) {
    throw new ExtensionError('INVALID_REQUEST', 'html 内容不能为空')
  }
  const totalBytes = Buffer.byteLength(htmlText, 'utf8') + Buffer.byteLength(cssText, 'utf8')
  if (totalBytes > maxBytes) {
    throw new ExtensionError(
      'INVALID_REQUEST',
      `HTML 与 CSS 总大小不能超过 ${Math.floor(maxBytes / 1024)}KB`
    )
  }
  if (cssText && /<\s*\/?\s*style\b/i.test(cssText)) {
    throw new ExtensionError('INVALID_REQUEST', '静态 HTML 校验未通过：css 中不允许包含 style 标签')
  }
  for (const rule of FORBIDDEN_HTML_PATTERNS) {
    if (rule.pattern.test(htmlText) || (cssText && rule.pattern.test(cssText))) {
      throw new ExtensionError('INVALID_REQUEST', `静态 HTML 校验未通过：${rule.reason}`)
    }
  }
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function readPngPixelDimensions(png: Buffer): { pixelWidth: number; pixelHeight: number } | null {
  if (png.length < 24) return null
  if (!png.subarray(0, 8).equals(PNG_MAGIC)) return null
  const pixelWidth = png.readUInt32BE(16)
  const pixelHeight = png.readUInt32BE(20)
  if (!pixelWidth || !pixelHeight) return null
  return { pixelWidth, pixelHeight }
}

/** 构造带严格 CSP 与隔离样式的完整静态 HTML 文档。 */
export function buildIsolatedHtmlDocument(html: string, css = ''): string {
  const cspTag = `<meta http-equiv="Content-Security-Policy" content="${STATIC_RENDER_CSP}">`
  const styleTag = css.trim() ? `<style>${css}</style>` : ''
  const trimmed = html.trim()
  if (/<html\b/i.test(trimmed)) {
    if (/<head\b[^>]*>/i.test(trimmed)) {
      return trimmed.replace(/<head\b[^>]*>/i, (match) => `${match}\n${cspTag}\n${styleTag}`)
    }
    return trimmed.replace(/<html\b[^>]*>/i, (match) => `${match}\n<head>${cspTag}${styleTag}</head>`)
  }
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
${cspTag}
<style>html,body{margin:0;padding:0;box-sizing:border-box;}</style>
${styleTag}
</head>
<body>${trimmed}</body>
</html>`
}

function createElectronRenderWindow(options: {
  width: number
  height: number
  backgroundColor: string
  partition: string
  enforceStaticCsp: boolean
}): RenderWindowAdapter {
  const win = new BrowserWindow({
    show: false,
    opacity: 0,
    skipTaskbar: true,
    width: options.width,
    height: options.height,
    frame: false,
    backgroundColor: options.backgroundColor,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      partition: options.partition
    }
  })

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())

  if (options.enforceStaticCsp) {
    win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...(details.responseHeaders ?? {}),
          'Content-Security-Policy': [STATIC_RENDER_CSP]
        }
      })
    })
  }

  return {
    loadFile: (filePath) => win.loadFile(filePath),
    onceReadyToShow: (cb) => {
      win.once('ready-to-show', cb)
    },
    onceResize: (cb) => {
      win.once('resize', cb)
    },
    getContentSize: () => {
      const [w, h] = win.getContentSize()
      return [w, h]
    },
    setContentSize: (w, h) => win.setContentSize(w, h),
    executeJavaScript: (code) => win.webContents.executeJavaScript(code),
    capturePage: async (rect) => {
      const image = await win.webContents.capturePage(rect, { stayHidden: true })
      return image.toPNG()
    },
    installRequestFilter: (handler) => {
      win.webContents.session.webRequest.onBeforeRequest(
        { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'ftp://*/*', 'file://*/*'] },
        (details, callback) => {
          handler(
            {
              url: details.url,
              method: details.method,
              resourceType: details.resourceType
            },
            callback
          )
        }
      )
    },
    clearRequestFilter: () => {
      win.webContents.session.webRequest.onBeforeRequest(null)
      if (options.enforceStaticCsp) {
        win.webContents.session.webRequest.onHeadersReceived(null)
      }
    },
    isDestroyed: () => win.isDestroyed(),
    destroy: () => {
      if (!win.isDestroyed()) win.destroy()
    }
  }
}

/** 构造文件级网络隔离拦截器：仅放行当前单个本地 HTML 文件，拒绝所有外链与其他 file:// 路径。 */
export function createDocumentIsolationHandler(
  allowedDocumentPath: string,
  onBlocked?: (details: RenderBlockedRequestDetails, reason: string) => void
): (
  details: RenderBlockedRequestDetails,
  callback: (response: { cancel: boolean }) => void
) => void {
  const normalizedAllowed = path.resolve(allowedDocumentPath)
  return (details, callback) => {
    if (details.url.startsWith('file:')) {
      try {
        const requestedPath = path.resolve(fileURLToPath(details.url))
        const same =
          process.platform === 'win32'
            ? requestedPath.toLowerCase() === normalizedAllowed.toLowerCase()
            : requestedPath === normalizedAllowed
        if (same) {
          callback({ cancel: false })
        } else {
          onBlocked?.(details, 'file-path-not-allowed')
          callback({ cancel: true })
        }
      } catch {
        onBlocked?.(details, 'invalid-file-url')
        callback({ cancel: true })
      }
      return
    }
    onBlocked?.(details, 'scheme-not-allowed')
    callback({ cancel: true })
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new ExtensionError('ACTION_TIMEOUT', 'HTML 渲染超时'))
    }, timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

/**
 * 官方群聊日报与扩展 `tm.render.htmlToImage` 共用本服务：
 * 隔离窗口/Session、网络拦截、尺寸与并发上限必须两侧一致。
 */
export class HtmlRenderService {
  private readonly createWindow: NonNullable<HtmlRenderServiceDependencies['createWindow']>
  private readonly maxConcurrent: number
  private readonly maxHtmlBytes: number
  private readonly maxPngBytes: number
  private readonly tempDir: string
  private readonly defaultSettleMs: number
  private activeCount = 0

  constructor(deps: HtmlRenderServiceDependencies = {}) {
    this.createWindow = deps.createWindow ?? createElectronRenderWindow
    this.defaultSettleMs = deps.createWindow ? 0 : 100
    this.maxConcurrent = Math.max(1, deps.maxConcurrent ?? DEFAULT_MAX_CONCURRENT)
    this.maxHtmlBytes = Math.max(1024, deps.maxHtmlBytes ?? DEFAULT_MAX_HTML_BYTES)
    this.maxPngBytes = Math.max(1024, deps.maxPngBytes ?? DEFAULT_MAX_PNG_BYTES)
    this.tempDir = deps.tempDir ?? path.join(os.tmpdir(), 'tracememo-html-render')
  }

  get activeRenders(): number {
    return this.activeCount
  }

  async renderFileToPng(options: RenderFileToPngOptions): Promise<RenderFileToPngResult> {
    if (this.activeCount >= this.maxConcurrent) {
      throw new ExtensionError('CONCURRENCY_LIMITED', '页面渲染并发已达上限，请稍后再试')
    }
    const captureWidth = clampInt(options.width, DEFAULT_WIDTH, MIN_WIDTH, 2400)
    const maxCaptureWidth = Math.max(
      captureWidth,
      clampInt(options.maxWidth, Math.max(captureWidth, DEFAULT_MAX_WIDTH), captureWidth, 2400)
    )
    const minCaptureHeight = clampInt(options.minHeight, DEFAULT_MIN_HEIGHT, 64, 4000)
    const maxCaptureHeight = Math.max(
      minCaptureHeight,
      clampInt(options.maxHeight, DEFAULT_MAX_HEIGHT, minCaptureHeight, HARD_MAX_HEIGHT)
    )
    const timeoutMs = clampInt(options.timeoutMs, DEFAULT_TIMEOUT_MS, 200, 60_000)
    const maxPngBytes = Math.max(1024, options.maxPngBytes ?? this.maxPngBytes)
    const minPngBytes = Math.max(1, options.minPngBytes ?? MIN_VALID_PNG_BYTES)
    const backgroundColor = normalizeBackgroundColor(options.backgroundColor ?? '#f3f5f7')

    this.activeCount += 1
    let win: RenderWindowAdapter | null = null
    let wroteOutput = false
    let aborted = false

    try {
      const partition = `html-render-${crypto.randomUUID()}`
      win = this.createWindow({
        width: captureWidth,
        height: Math.min(800, maxCaptureHeight),
        backgroundColor,
        partition,
        enforceStaticCsp: options.enforceStaticCsp === true
      })
      const currentWin = win
      const isolationHandler = createDocumentIsolationHandler(
        options.htmlPath,
        options.onBlockedRequest
      )
      currentWin.installRequestFilter(isolationHandler)

      const run = async (): Promise<RenderFileToPngResult> => {
        const readyToShow = new Promise<void>((resolve) => currentWin.onceReadyToShow(resolve))
        await currentWin.loadFile(options.htmlPath)
        await readyToShow
        await currentWin.executeJavaScript(`Promise.all([
          document.fonts ? document.fonts.ready : Promise.resolve(),
          ...Array.from(document.images || []).map((img) => img.complete ? Promise.resolve() : new Promise((resolve) => {
            img.addEventListener('load', resolve, { once: true });
            img.addEventListener('error', resolve, { once: true });
          }))
        ])`)
        const metrics = (await currentWin.executeJavaScript(`({
          width: Math.ceil(Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0, ${captureWidth})),
          height: Math.ceil(Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0, ${minCaptureHeight}))
        })`)) as { width?: number; height?: number } | null

        const width = Math.max(
          captureWidth,
          Math.min(maxCaptureWidth, Math.ceil(Number(metrics?.width) || captureWidth))
        )
        // 真实内容高度单独留一份：height 会被上限裁掉，contentHeight 不会，
        // 两者不等即表示图片被截断。
        const contentHeight = Math.ceil(Number(metrics?.height) || minCaptureHeight)
        const height = Math.max(minCaptureHeight, Math.min(maxCaptureHeight, contentHeight))
        const truncated = contentHeight > height

        const [currentWidth, currentHeight] = currentWin.getContentSize()
        if (currentWidth !== width || currentHeight !== height) {
          const resized = new Promise<void>((resolve) => {
            const fallback = setTimeout(resolve, 300)
            currentWin.onceResize(() => {
              clearTimeout(fallback)
              resolve()
            })
          })
          currentWin.setContentSize(width, height)
          await resized
        }

        await currentWin.executeJavaScript(
          'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))'
        )
        const settleMs = options.settleMs ?? this.defaultSettleMs
        if (settleMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, settleMs))
        }
        if (aborted) {
          throw new ExtensionError('ACTION_TIMEOUT', 'HTML 渲染超时')
        }
        const png = await currentWin.capturePage({ x: 0, y: 0, width, height })
        if (aborted) {
          throw new ExtensionError('ACTION_TIMEOUT', 'HTML 渲染超时')
        }
        if (!png || png.length < minPngBytes) {
          throw new ExtensionError('RENDER_FAILED', '渲染生成的 PNG 图片为空或过小')
        }
        if (png.length > maxPngBytes) {
          throw new ExtensionError('STORAGE_LIMIT_EXCEEDED', '渲染生成的 PNG 图片超过体积上限')
        }
        await fs.ensureDir(path.dirname(options.pngPath))
        if (aborted) {
          throw new ExtensionError('ACTION_TIMEOUT', 'HTML 渲染超时')
        }
        await fs.writeFile(options.pngPath, png)
        if (aborted) {
          await fs.remove(options.pngPath).catch(() => undefined)
          throw new ExtensionError('ACTION_TIMEOUT', 'HTML 渲染超时')
        }
        wroteOutput = true
        const sha256 = crypto.createHash('sha256').update(png).digest('hex')
        const pixelDims = readPngPixelDimensions(png)
        const deviceScaleFactor =
          pixelDims && width > 0 ? Number((pixelDims.pixelWidth / width).toFixed(2)) : undefined
        return {
          pngPath: options.pngPath,
          width,
          height,
          contentHeight,
          truncated,
          ...(pixelDims ? { pixelWidth: pixelDims.pixelWidth, pixelHeight: pixelDims.pixelHeight } : {}),
          ...(deviceScaleFactor ? { deviceScaleFactor } : {}),
          bytes: png.length,
          sha256,
          imageDataUrl: `data:image/png;base64,${png.toString('base64')}`
        }
      }

      return await withTimeout(run(), timeoutMs)
    } catch (error) {
      aborted = true
      if (!wroteOutput) {
        await fs.remove(options.pngPath).catch(() => undefined)
      }
      if (error instanceof ExtensionError) throw error
      throw new ExtensionError(
        'RENDER_FAILED',
        error instanceof Error ? error.message.slice(0, 200) : '页面渲染失败'
      )
    } finally {
      if (win) {
        try {
          win.clearRequestFilter()
        } catch {
          // 窗口已销毁时忽略清理钩子异常。
        }
        try {
          win.destroy()
        } catch {
          // 忽略重复销毁异常。
        }
      }
      this.activeCount = Math.max(0, this.activeCount - 1)
    }
  }

  /** 为扩展渲染静态 HTML 长图，输出严格隔离在扩展私有数据目录中。 */
  async renderExtensionHtmlToPng(
    options: RenderExtensionHtmlOptions
  ): Promise<RenderExtensionHtmlResult> {
    assertSafeStaticHtml(options.html, options.css, this.maxHtmlBytes)
    const dataRoot = path.resolve(options.extensionDataRoot)
    const relativeTarget = this.resolveExtensionOutputPath(options.fileName)
    const targetPath = path.resolve(dataRoot, relativeTarget)
    if (!isPathInside(dataRoot, targetPath)) {
      throw new ExtensionError('EXTENSION_INVALID_PATH', '渲染输出路径越界')
    }

    await fs.ensureDir(dataRoot)
    await fs.ensureDir(path.dirname(targetPath))
    const realRoot = await fs.realpath(dataRoot)
    const realParent = await fs.realpath(path.dirname(targetPath))
    if (!isPathInside(realRoot, realParent)) {
      throw new ExtensionError('EXTENSION_INVALID_PATH', '渲染输出目录包含非法符号链接')
    }

    await fs.ensureDir(this.tempDir)
    const tempHtmlPath = path.join(this.tempDir, `ext-render-${crypto.randomUUID()}.html`)
    const documentHtml = buildIsolatedHtmlDocument(options.html, options.css)

    try {
      await fs.writeFile(tempHtmlPath, documentHtml, 'utf8')
      const rendered = await this.renderFileToPng({
        htmlPath: tempHtmlPath,
        pngPath: targetPath,
        width: clampInt(options.width, DEFAULT_WIDTH, MIN_WIDTH, DEFAULT_MAX_WIDTH),
        maxWidth: DEFAULT_MAX_WIDTH,
        minHeight: DEFAULT_MIN_HEIGHT,
        maxHeight: clampInt(options.maxHeight, DEFAULT_MAX_HEIGHT, DEFAULT_MIN_HEIGHT, HARD_MAX_HEIGHT),
        backgroundColor: options.backgroundColor ?? '#ffffff',
        timeoutMs: clampInt(options.timeoutMs, DEFAULT_TIMEOUT_MS, 500, 45_000),
        maxPngBytes: this.maxPngBytes,
        enforceStaticCsp: true
      })
      const previewUrl = options.extensionId
        ? buildExtensionPrivateMediaPreviewUrl(options.extensionId, dataRoot, rendered.pngPath)
        : undefined
      return {
        path: rendered.pngPath,
        ...(previewUrl ? { previewUrl } : {}),
        width: rendered.width,
        height: rendered.height,
        contentHeight: rendered.contentHeight,
        truncated: rendered.truncated,
        ...(rendered.pixelWidth !== undefined ? { pixelWidth: rendered.pixelWidth } : {}),
        ...(rendered.pixelHeight !== undefined ? { pixelHeight: rendered.pixelHeight } : {}),
        ...(rendered.deviceScaleFactor !== undefined
          ? { deviceScaleFactor: rendered.deviceScaleFactor }
          : {}),
        bytes: rendered.bytes,
        mimeType: 'image/png',
        sha256: rendered.sha256
      }
    } finally {
      await fs.remove(tempHtmlPath).catch(() => undefined)
    }
  }

  private resolveExtensionOutputPath(fileName: string | undefined): string {
    const raw = String(fileName || '').trim()
    if (!raw) {
      return path.join('rendered', `render-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}.png`)
    }
    const normalized = raw.replace(/\\/g, '/')
    if (!isSafeRelativeEntryPath(normalized)) {
      throw new ExtensionError('EXTENSION_INVALID_PATH', '输出文件名包含非法路径片段')
    }
    const withExt = normalized.toLowerCase().endsWith('.png') ? normalized : `${normalized}.png`
    return withExt.startsWith('rendered/') ? withExt : `rendered/${withExt}`
  }
}

export const htmlRenderService = new HtmlRenderService()
