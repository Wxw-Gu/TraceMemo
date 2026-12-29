/** 图片消息原始 XML 与原图下载的契约。 */

/** 渲染进程 → 主进程的查询入参。 */
export interface ImageMessageXmlRequest {
  sessionId?: string
  localId?: number
  serverId?: string
  /** 消息创建时间（epoch 秒）。 */
  createTime?: number
}

export interface ImageMessageXmlResult {
  success: boolean
  xml?: string
  error?: string
}

/** 渲染进程 → 主进程的原图下载入参。 */
export interface DownloadOriginalImageRequest {
  sessionId?: string
  localId?: number
  serverId?: string
  createTime?: number
  imageMd5?: string
  imageDatName?: string
  fileId?: string
  aesKey?: string
  fileType?: number
  rawXml?: string
}

export interface DownloadOriginalImageResult {
  success: boolean
  data?: string
  filePath?: string
  fileType?: string
  fileSize?: number
  md5?: string
  width?: number
  height?: number
  isOriginal?: boolean
  byteIdentical?: boolean
  verification?: string
  rendition?: string
  errorCode?: string
  error?: string
}

/** 渲染进程 → 主进程的视频下载入参。 */
export interface DownloadVideoRequest {
  sessionId?: string
  localId?: number
  serverId?: string
  createTime?: number
  md5?: string
  newMd5?: string
  rawMd5?: string
  rawXml?: string
}

export interface DownloadVideoResult {
  success: boolean
  url?: string
  poster?: string
  filePath?: string
  fileSize?: number
  md5?: string
  isRaw?: boolean
  errorCode?: string
  error?: string
}

export interface ResolveFileRequest {
  sessionId?: string
  localId?: number
  title?: string
  createTime?: number
  fileMd5?: string
  fileSize?: number
}

export interface ResolveFileResult {
  success: boolean
  exists: boolean
  filePath?: string
  fileName?: string
  fileSize?: number
  source?: 'wechat' | 'downloaded'
  error?: string
}

export interface DownloadFileRequest {
  sessionId?: string
  localId?: number
  serverId?: string
  createTime?: number
  title?: string
  fileExt?: string
  fileSize?: number
  fileMd5?: string
  forceDownload?: boolean
}

export interface DownloadFileResult {
  success: boolean
  filePath?: string
  fileName?: string
  fileSize?: number
  md5?: string
  byteIdentical?: boolean
  verification?: string
  source?: 'wechat' | 'downloaded'
  errorCode?: string
  error?: string
}

/** 自动下载原图的会话过滤范围。 */
export interface AutoDownloadOriginalImageScope {
  /** `all` = 全部群聊和联系人；`selected` = 仅勾选的群聊和联系人。 */
  mode: 'all' | 'selected'
  /** 勾选的会话 ID（contact.md5，与会话多选框一致）。 */
  conversationIds: string[]
}

export const DEFAULT_AUTO_DOWNLOAD_ORIGINAL_IMAGE_SCOPE: AutoDownloadOriginalImageScope = {
  mode: 'all',
  conversationIds: []
}

/** 规范化磁盘或渲染层传入的自动下载范围，保留 `selected` + 空数组的语义。 */
export function normalizeAutoDownloadOriginalImageScope(
  raw: unknown
): AutoDownloadOriginalImageScope {
  if (!raw || typeof raw !== 'object') {
    return { mode: 'all', conversationIds: [] }
  }
  const record = raw as { mode?: unknown; conversationIds?: unknown }
  const mode: 'all' | 'selected' = record.mode === 'selected' ? 'selected' : 'all'
  if (mode === 'all') {
    return { mode: 'all', conversationIds: [] }
  }
  const seen = new Set<string>()
  const ids: string[] = []
  if (Array.isArray(record.conversationIds)) {
    for (const item of record.conversationIds) {
      const value = typeof item === 'string' ? item.trim() : ''
      if (!value || seen.has(value)) continue
      seen.add(value)
      ids.push(value)
    }
  }
  return { mode: 'selected', conversationIds: ids }
}

/** 自动下载原图开关状态（主进程权威裁决，渲染层不自行推算权限）。 */
export interface AutoDownloadOriginalImageStatus {
  /** 用户在 settings.json 中持久化的偏好（默认 false）。 */
  desiredEnabled: boolean
  /** 实际是否生效：`desiredEnabled && canEnable`。 */
  effectiveEnabled: boolean
  /** 用户在 settings.json 中持久化的「同时自动下载视频」偏好（默认 false）。 */
  desiredVideoEnabled: boolean
  /** 自动下载视频实际是否生效：`desiredVideoEnabled && canEnable`。 */
  effectiveVideoEnabled: boolean
  /** 用户在 settings.json 中持久化的「自动下载文件」偏好（默认 false）。 */
  desiredFileEnabled: boolean
  /** 自动下载文件实际是否生效：`desiredFileEnabled && canEnable`。 */
  effectiveFileEnabled: boolean
  /** 当前是否具备已授权且就绪的微信发送能力（无发送能力不可启用）。 */
  canEnable: boolean
  /** 当前自动下载原图的群聊/联系人过滤范围。 */
  scope: AutoDownloadOriginalImageScope
  /** 对应的微信发送能力状态。 */
  capabilityStatus:
    | 'unsupported'
    | 'unconfigured'
    | 'needs_binding'
    | 'initializing'
    | 'ready'
    | 'error'
  /** 与「微信发送」一致的能力说明文案。 */
  capabilityMessage: string
  /** 与「微信发送」一致的错误详情（如有）。 */
  capabilityError?: string
  /** 本次运行期间已自动下载成功的原图数。 */
  downloadedCount: number
  /** 本次运行期间已自动下载成功的视频数。 */
  videoDownloadedCount: number
  /** 本次运行期间已自动下载成功的文件数。 */
  fileDownloadedCount: number
  /** 本次运行期间自动下载失败数（含图片、视频与文件）。 */
  failedCount: number
  /** 当前队列/下载中的数量。 */
  inFlightCount: number
  /** 最近一次自动下载失败的原因（不含隐私数据）。 */
  lastError?: string
  /** 最近一次自动下载成功时间戳（毫秒）。 */
  lastDownloadedAt?: number
}

export interface SetAutoDownloadOriginalImageResult {
  success: boolean
  status: AutoDownloadOriginalImageStatus
  errorCode?: string
  error?: string
}

/** 主进程自动下载原图完成后向渲染进程广播的事件（不含敏感路径/密钥）。 */
export interface OriginalImageDownloadedEvent {
  sessionId: string
  localId: number
  md5: string
  altMd5?: string
  data: string
}

/** 主进程自动下载视频完成后向渲染进程广播的事件（不含敏感路径/密钥）。 */
export interface VideoDownloadedEvent {
  sessionId: string
  localId: number
  hashes: string[]
  url: string
  poster?: string
}

/** 主进程自动下载文件完成后向渲染进程广播的事件。 */
export interface FileDownloadedEvent {
  sessionId: string
  localId: number
  filePath: string
  fileName: string
  fileSize?: number
  md5?: string
  source: 'downloaded'
}
