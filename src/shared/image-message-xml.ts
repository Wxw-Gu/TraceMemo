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
