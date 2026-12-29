import { app } from 'electron'
import fs from 'fs-extra'
import path from 'path'
import os from 'os'
import type { TextToSpeechModel } from '../../shared/text-to-speech'
import {
  normalizeKnowledgeIndexScopes,
  type KnowledgeIndexScope
} from '../../shared/knowledge'
import {
  DEFAULT_AUTO_DOWNLOAD_ORIGINAL_IMAGE_SCOPE,
  normalizeAutoDownloadOriginalImageScope,
  type AutoDownloadOriginalImageScope
} from '../../shared/image-message-xml'

/**
 * 把 V3 时代的 "...\\Documents\\WeChat Files" 路径重定向到
 * "...\\Documents\\xwechat_files"（V4）。如果 xwechat_files 不存在则保留原值。
 * 仅支持 WeChat 4.0：自动纠正用户机器上残留的旧路径。
 */
function redirectLegacyWeChatFilesToXwechat(candidate: string): string {
  if (!candidate) return candidate
  const normalized = candidate.replace(/[\\/]+$/, '')
  const lowered = normalized.toLowerCase()
  const legacyMarker = `${path.sep}wechat files`
  if (!lowered.endsWith(legacyMarker)) return candidate
  const redirected = `${normalized.slice(0, -legacyMarker.length)}${path.sep}xwechat_files`
  if (fs.existsSync(redirected)) return redirected
  return candidate
}

export type CloseAction = 'ask' | 'tray' | 'quit'

export interface AppSettings {
  dbRoot: string
  apiEnabled: boolean
  apiHost: string
  apiPort: number
  imageKeyRoot: string
  imageXorKey: string
  imageAesKey: string
  imageKeyFallbackDisabled: boolean
  ffmpegPath: string
  recallProtectionEnabled: boolean
  debugEnabled: boolean
  autoLogin: boolean
  autoLoginPreferenceSet: boolean
  appearanceTheme: 'system' | 'light' | 'dark'
  compactMode: boolean
  showStartupProgress: boolean
  ttsSelectedVoiceId: string
  ttsModel: TextToSpeechModel
  windowsWechatPort: string
  /** 收到新图片消息时自动下载原图到本地缓存（默认关闭；依赖已授权的微信发送能力）。 */
  autoDownloadOriginalImage: boolean
  /** 收到新视频消息时自动下载视频到本地缓存（默认关闭；依赖已授权的微信发送能力）。 */
  autoDownloadVideo: boolean
  /** 收到新文件消息时自动下载文件到本地缓存（默认关闭；依赖已授权的微信发送能力）。 */
  autoDownloadFile: boolean
  /** 自动下载原图的会话过滤范围（默认全部会话；支持按群聊/联系人勾选）。 */
  autoDownloadOriginalImageScope: AutoDownloadOriginalImageScope
  reportImagePostfixText: string
  /**
   * Query Agent 是否为桌面「问问微信」与 Agent Hub 查询类问题的主路径。
   * 默认开启；关闭后回退到 Legacy AI Search Pipeline（仅作 runtime regression 时的回退开关，
   * 不在用户界面暴露实验性名称）。
   */
  queryAgentEnabled: boolean
  /**
   * 关闭主窗口时的行为。
   *
   * - `ask`：每次弹窗询问（默认，保持既有行为）
   * - `tray`：直接最小化到系统托盘，应用继续在后台跑
   * - `quit`：直接退出整个进程
   *
   * 只有用户在关闭弹窗里勾了"记住我的选择"才会离开 `ask`；
   * 设置页随时可以改回来。
   */
  closeAction: CloseAction
  /**
   * 用户点过「忽略此版本」的更新版本号（不含 `v` 前缀）。
   *
   * 只影响**启动时的自动弹窗**：同一版本不再打扰。手动检查更新与「设置 → 关于」
   * 始终展示最新版本 —— 忽略的是提示，不是版本本身。空串表示没有忽略任何版本。
   */
  skippedUpdateVersion: string
  /** 按账号存；缺省 = 全部会话。不同账号的选择绝不能串用。 */
  knowledgeIndexScopes: Record<string, KnowledgeIndexScope>
  /**
   * 本地索引（Knowledge + 图片文字 OCR）的存储根目录（Issue #86）。
   *
   * 空串 = 使用默认位置（`<userData>/knowledge` 与 `<userData>/image-text-index`）。
   * **只由索引迁移流程写入** —— `settings:set` 会把该字段剔掉，避免绕过迁移
   * 把配置改成指向一份不存在的数据。
   */
  indexStorageRoot: string
  /**
   * 与 `indexStorageRoot` 绑定的存储实例身份（UUID）。
   *
   * 迁移提交时和路径一起写入，用来识别「同一路径换了一块磁盘」：
   * 只比路径会把它当成"索引还在"，实际读到的是另一份数据。
   * 默认位置为空串（默认位置没有归属标记）。
   */
  indexStorageInstanceId: string
}

/** 只接受 `1.2.3` / `1.2.3-beta.1` 这类版本号；其它输入一律按"没有忽略"处理。 */
const UPDATE_VERSION_PATTERN = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:[-+][0-9A-Za-z.-]{1,32})?$/

export function normalizeSkippedUpdateVersion(value: unknown): string {
  const text = String(value ?? '').trim()
  return UPDATE_VERSION_PATTERN.test(text) ? text : ''
}

/** 索引存储根：只接受绝对路径；空串 / 非法值统一表示「使用默认位置」。 */
export function normalizeIndexStorageRoot(value: unknown): string {
  const text = String(value ?? '').trim()
  if (!text) return ''
  return path.isAbsolute(text) ? path.resolve(text) : ''
}

function getDefaultDbRoot(): string {
  const home = os.homedir()
  const candidates = getDefaultDbRootCandidates(home)
  return candidates.find((candidate) => isUsableDbRoot(candidate)) || candidates[0]
}

function getDefaultDbRootCandidates(home: string): string[] {
  if (process.platform !== 'win32') {
    // macOS 仅支持 WeChat 4.0 路径（xwechat_files）
    return [
      path.join(home, 'Library/Containers/com.tencent.xinWeChat/Data/Documents/xwechat_files')
    ]
  }

  // 仅支持 WeChat 4.0：剔除 V3 时代的 "WeChat Files" 目录，
  // 只认 xwechat_files（含 Documents\ 和 AppData\Roaming\Tencent\ 两种合法位置）。
  // app.getPath('documents') 跟随用户把文档目录移走（如 D 盘）的重定向，
  // 保留 %USERPROFILE%\Documents 兜底。
  const candidates = [
    path.join(app.getPath('documents'), 'xwechat_files'),
    path.join(home, 'Documents', 'xwechat_files'),
    path.join(os.homedir(), 'AppData', 'Roaming', 'Tencent', 'xwechat_files')
  ]

  return unique(candidates)
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values))
}

export function isUsableDbRoot(candidate?: string): boolean {
  if (!candidate || !fs.existsSync(candidate)) return false
  if (fs.existsSync(path.join(candidate, 'db_storage'))) return true
  try {
    return fs
      .readdirSync(candidate)
      .some((name) => fs.existsSync(path.join(candidate, name, 'db_storage')))
  } catch {
    return false
  }
}

export function validateDbRoot(candidate?: string): { valid: boolean; error?: string } {
  const root = String(candidate || '').trim()
  if (!root) return { valid: false, error: '微信数据目录为空，请重新选择目录' }
  if (!fs.existsSync(root)) {
    return { valid: false, error: '微信数据目录不存在，请检查路径或重新选择目录' }
  }
  if (!isUsableDbRoot(root)) {
    return {
      valid: false,
      error: '所选目录中未找到微信 4.x 数据库（db_storage），请选择 xwechat_files 或账号目录'
    }
  }
  return { valid: true }
}

const defaultDbRoot = getDefaultDbRoot()

const DEFAULT_SETTINGS: AppSettings = {
  dbRoot: defaultDbRoot,
  apiEnabled: true,
  apiHost: '127.0.0.1',
  apiPort: 6131,
  imageKeyRoot: defaultDbRoot,
  imageXorKey: '',
  imageAesKey: '',
  imageKeyFallbackDisabled: false,
  ffmpegPath: '',
  recallProtectionEnabled: false,
  debugEnabled: false,
  autoLogin: ['1', 'true', 'yes', 'on'].includes(
    String(import.meta.env.VITE_AUTO_LOGIN || '')
      .trim()
      .toLowerCase()
  ),
  autoLoginPreferenceSet: false,
  appearanceTheme: 'system',
  compactMode: false,
  showStartupProgress: true,
  ttsSelectedVoiceId: '',
  ttsModel: 's2.1-pro-free',
  windowsWechatPort: '',
  autoDownloadOriginalImage: false,
  autoDownloadVideo: false,
  autoDownloadFile: false,
  autoDownloadOriginalImageScope: { ...DEFAULT_AUTO_DOWNLOAD_ORIGINAL_IMAGE_SCOPE },
  reportImagePostfixText: '今日日报',
  queryAgentEnabled: true,
  closeAction: 'ask',
  skippedUpdateVersion: '',
  knowledgeIndexScopes: {},
  indexStorageRoot: '',
  indexStorageInstanceId: ''
}

const SETTINGS_FILE = path.join(
  process.env['WE_SETTINGS_DIR'] || app.getPath('userData'),
  'settings.json'
)

let cache: AppSettings | null = null

function ensureDir(): void {
  fs.ensureDirSync(path.dirname(SETTINGS_FILE))
}

export function loadSettings(): AppSettings {
  if (cache) return cache
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const stored = fs.readJsonSync(SETTINGS_FILE) as Partial<AppSettings> & {
        keepPersonalWechatProcess?: unknown
      }
      const { keepPersonalWechatProcess: retiredKeepProcess, ...raw } = stored
      cache = { ...DEFAULT_SETTINGS, ...raw }
      if (raw.autoLogin === undefined) {
        const hasSavedDatabaseKey = fs.existsSync(
          path.join(app.getPath('userData'), 'wechat-db-key.bin')
        )
        if (hasSavedDatabaseKey) cache.autoLogin = true
      }
      if (process.platform === 'win32' && !isUsableDbRoot(cache.dbRoot)) {
        cache.dbRoot = getDefaultDbRoot()
      }
      // 同步：imageKeyRoot 必须跟随 dbRoot 更新，
      // 否则自动获取会扫错目录（旧 bug：状态面板显示 D 盘，自动获取扫 C 盘）。
      if (!cache.imageKeyRoot || !isUsableDbRoot(cache.imageKeyRoot)) {
        cache.imageKeyRoot = cache.dbRoot
      }
      // V4-only 兜底：如果 imageKeyRoot 指向旧的 "WeChat Files"（V3 路径），
      // 重定向到同一父目录下的 xwechat_files（V4）。
      if (cache.imageKeyRoot) {
        cache.imageKeyRoot = redirectLegacyWeChatFilesToXwechat(cache.imageKeyRoot)
      }
      if (cache.dbRoot) {
        cache.dbRoot = redirectLegacyWeChatFilesToXwechat(cache.dbRoot)
      }
      // 关闭行为可能来自旧版本或手改过的 settings.json —— 非法值一律收敛回 `ask`。
      // 放任非法值会造成最难排查的一种表现：点关闭窗口什么也不发生。
      if (
        cache.closeAction !== 'ask' &&
        cache.closeAction !== 'tray' &&
        cache.closeAction !== 'quit'
      ) {
        cache.closeAction = 'ask'
      }
      // 版本号是拿来逐字比对的：脏值会让「忽略」永远命中不了同一条记录。
      cache.skippedUpdateVersion = normalizeSkippedUpdateVersion(cache.skippedUpdateVersion)
      cache.autoDownloadOriginalImage = cache.autoDownloadOriginalImage === true
      cache.autoDownloadVideo = cache.autoDownloadVideo === true
      cache.autoDownloadFile = cache.autoDownloadFile === true
      cache.autoDownloadOriginalImageScope = normalizeAutoDownloadOriginalImageScope(
        cache.autoDownloadOriginalImageScope
      )
      // 索引范围来自磁盘，可能是旧版本/手改过的脏值：收敛成合法形状，
      // 尤其不能把 `selected + 空数组` 悄悄升级成"全部"。
      cache.knowledgeIndexScopes = normalizeKnowledgeIndexScopes(cache.knowledgeIndexScopes)
      // 索引存储位置来自磁盘：只接受绝对路径，其余一律收敛成「默认位置」。
      // 相对路径会让 `path.resolve` 的结果取决于启动时的 cwd，等于每次启动都可能
      // 指向不同目录 —— 那是数据丢失级的不可预测。
      cache.indexStorageRoot = normalizeIndexStorageRoot(cache.indexStorageRoot)
      // 根被清空时实例身份必须一起清掉，否则下次配置自定义位置会误判"已绑定"。
      cache.indexStorageInstanceId = cache.indexStorageRoot
        ? String(cache.indexStorageInstanceId ?? '').trim()
        : ''
      // 防撤回已下线（设置入口已隐藏）：历史版本可能把它持久化为 true。
      // 这里强制收敛为 false 并回写磁盘，确保旧的撤回监听与撤回日志不会继续运行。
      if (cache.recallProtectionEnabled || retiredKeepProcess !== undefined) {
        cache.recallProtectionEnabled = false
        saveSettings(cache)
      }
      return cache
    }
  } catch (error) {
    console.warn('[Settings] failed to load, fallback to defaults:', error)
  }
  cache = { ...DEFAULT_SETTINGS }
  return cache
}

/**
 * 原子写 settings.json：临时文件 + fsync + rename。
 *
 * 索引存储位置这类「写失败就等于下次启动找不到数据」的配置必须走这条路。
 * 直接 `writeJsonSync` 断电时会留下半截 JSON，`loadSettings` 的 catch 会把
 * 整个配置静默降级成默认值 —— 用户会看到自己的索引"凭空消失"。
 */
function writeSettingsFileAtomic(next: AppSettings): { ok: true } | { ok: false; error: string } {
  const temp = `${SETTINGS_FILE}.tmp`
  try {
    ensureDir()
    const fd = fs.openSync(temp, 'w')
    try {
      fs.writeSync(fd, `${JSON.stringify(next, null, 2)}\n`, null, 'utf8')
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    if (fs.existsSync(SETTINGS_FILE)) {
      fs.copyFileSync(SETTINGS_FILE, `${SETTINGS_FILE}.bak`)
    }
    fs.renameSync(temp, SETTINGS_FILE)
    return { ok: true }
  } catch (error) {
    try {
      if (fs.existsSync(temp)) fs.unlinkSync(temp)
    } catch {
      // 临时文件清不掉不影响结论：写盘确实失败了。
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function saveSettings(next: AppSettings): AppSettings {
  // 防撤回已下线：所有写入路径（含 settings:set 补丁）统一收敛为 false，
  // 避免遗留入口或旧版本把它重新打开。
  const sanitized = { ...next } as AppSettings & {
    keepPersonalWechatProcess?: unknown
  }
  delete sanitized.keepPersonalWechatProcess
  cache = { ...sanitized, recallProtectionEnabled: false }
  const written = writeSettingsFileAtomic(cache)
  if (!written.ok) console.error('[Settings] failed to save:', written.error)
  return cache
}

/**
 * 严格写入：写盘失败必须让调用方知道，并且**不**污染内存缓存。
 *
 * 索引迁移在提交阶段依赖它 —— 路径没落盘就删旧索引，等于把用户数据扔了。
 */
export function saveSettingsStrict(
  next: AppSettings
): { ok: true; settings: AppSettings } | { ok: false; error: string } {
  const sanitized = { ...next, recallProtectionEnabled: false } as AppSettings & {
    keepPersonalWechatProcess?: unknown
  }
  delete sanitized.keepPersonalWechatProcess
  const written = writeSettingsFileAtomic(sanitized)
  if (!written.ok) return { ok: false, error: written.error }
  cache = sanitized
  // 回读校验：rename 成功不等于内容是新的（杀软、网络盘、权限继承都可能捣乱）。
  try {
    const persisted = fs.readJsonSync(SETTINGS_FILE) as Partial<AppSettings>
    if ((persisted.indexStorageRoot ?? '') !== sanitized.indexStorageRoot) {
      return { ok: false, error: '配置回读校验失败' }
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  return { ok: true, settings: sanitized }
}

export function updateSettings(patch: Partial<AppSettings>): AppSettings {
  return saveSettings({ ...loadSettings(), ...patch })
}

export function resetSettings(): AppSettings {
  cache = null
  try {
    if (fs.existsSync(SETTINGS_FILE)) fs.unlinkSync(SETTINGS_FILE)
  } catch {
    // best effort
  }
  return loadSettings()
}

export function getSettingsPath(): string {
  return SETTINGS_FILE
}
