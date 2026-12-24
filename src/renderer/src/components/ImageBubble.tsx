import { useState, useCallback, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import type { JSX, KeyboardEvent, MouseEvent } from 'react'
import {
  getCachedLoadedImage,
  requestImage,
  setCachedLoadedImage,
  subscribeOriginalImageDownloaded
} from './image-loader'

export interface ImageOriginalDownloadOutcome {
  success: boolean
  data?: string
  error?: string
}

export interface ImagePreviewOptions {
  isOriginal?: boolean
  onDownloadOriginal?: () => Promise<ImageOriginalDownloadOutcome>
}

export type ImageClickHandler = (imageUrl: string, options?: ImagePreviewOptions) => void

interface ImageBubbleProps {
  imageMd5?: string
  imageDatName?: string
  sessionId?: string
  localId?: number
  serverId?: string
  createTime?: number
  fileId?: string
  aesKey?: string
  fileType?: number
  rawXml?: string
  autoDownloadOnMiss?: boolean
  isThumb?: boolean
  fallbackUrl?: string
  onImageClick?: ImageClickHandler
}

export function ImageBubble({
  imageMd5,
  imageDatName,
  sessionId,
  localId,
  serverId,
  createTime,
  fileId,
  aesKey,
  fileType,
  rawXml,
  autoDownloadOnMiss = false,
  fallbackUrl,
  onImageClick
}: ImageBubbleProps): JSX.Element {
  const initialCachedImage = getCachedLoadedImage(imageMd5, imageDatName, {
    preferThumbnail: true
  })
  const [imageUrl, setImageUrl] = useState<string | null>(initialCachedImage?.data || null)
  const [isOriginal, setIsOriginal] = useState<boolean>(
    initialCachedImage ? !initialCachedImage.isThumbnail : false
  )
  const [loading, setLoading] = useState(false)
  const [upgrading, setUpgrading] = useState(false)
  const [downloadingOriginal, setDownloadingOriginal] = useState(false)
  const [originalReadyNotice, setOriginalReadyNotice] = useState(false)
  const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [usingFallback, setUsingFallback] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const mountedRef = useRef(true)
  const autoDownloadAttemptedRef = useRef(false)
  const downloadingOriginalRef = useRef(false)

  const canDownloadOriginal =
    typeof window !== 'undefined' &&
    typeof window.api?.downloadOriginalImage === 'function' &&
    Boolean((sessionId && (localId || serverId)) || (fileId && aesKey) || rawXml)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    autoDownloadAttemptedRef.current = false
  }, [aesKey, fileId, imageDatName, imageMd5])

  useEffect(() => {
    const normalizedMd5 = imageMd5?.trim().toLowerCase()
    return subscribeOriginalImageDownloaded((event) => {
      const md5Matched =
        Boolean(normalizedMd5) &&
        (event.md5?.toLowerCase() === normalizedMd5 ||
          event.altMd5?.toLowerCase() === normalizedMd5)
      const msgMatched =
        Boolean(sessionId && localId && event.sessionId === sessionId && event.localId === localId)
      if (!md5Matched && !msgMatched) return
      setCachedLoadedImage(imageMd5, imageDatName, {
        data: event.data,
        isThumbnail: false
      })
      if (mountedRef.current) {
        setImageUrl(event.data)
        setIsOriginal(true)
        setUsingFallback(false)
        setError(null)
      }
    })
  }, [imageDatName, imageMd5, localId, sessionId])

  useEffect(() => {
    if (!contextMenuPos) return
    const handlePointerDown = (event: globalThis.MouseEvent): void => {
      if (menuRef.current && menuRef.current.contains(event.target as Node)) return
      setContextMenuPos(null)
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setContextMenuPos(null)
      }
    }
    const handleScroll = (): void => {
      setContextMenuPos(null)
    }
    window.addEventListener('mousedown', handlePointerDown, true)
    window.addEventListener('keydown', handleKeyDown, true)
    window.addEventListener('scroll', handleScroll, true)
    return () => {
      window.removeEventListener('mousedown', handlePointerDown, true)
      window.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('scroll', handleScroll, true)
    }
  }, [contextMenuPos])

  /** 副作用：无论谁调用，都会写图片缓存并替换气泡里的图。 */
  const downloadOriginalImageCore = useCallback(async (): Promise<ImageOriginalDownloadOutcome> => {
    if (downloadingOriginalRef.current) {
      return { success: false, error: '正在下载原图，请稍候' }
    }

    downloadingOriginalRef.current = true
    setDownloadingOriginal(true)
    setOriginalReadyNotice(false)
    try {
      const result = await window.api.downloadOriginalImage({
        sessionId,
        localId,
        serverId,
        createTime,
        imageMd5,
        imageDatName,
        fileId,
        aesKey,
        ...(fileType !== undefined ? { fileType } : {}),
        rawXml
      })
      if (!result.success || !result.data) {
        return {
          success: false,
          error: result.error || '原图下载失败'
        }
      }
      setCachedLoadedImage(imageMd5, imageDatName, {
        data: result.data,
        isThumbnail: false
      })
      if (result.md5 && result.md5 !== imageMd5) {
        setCachedLoadedImage(result.md5, imageDatName, {
          data: result.data,
          isThumbnail: false
        })
      }
      if (mountedRef.current) {
        setImageUrl(result.data)
        setIsOriginal(true)
        setUsingFallback(false)
        setError(null)
        setOriginalReadyNotice(true)
        window.setTimeout(() => {
          if (mountedRef.current) setOriginalReadyNotice(false)
        }, 2500)
      }
      return { success: true, data: result.data }
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : '原图下载失败'
      }
    } finally {
      downloadingOriginalRef.current = false
      if (mountedRef.current) setDownloadingOriginal(false)
    }
  }, [
    aesKey,
    createTime,
    fileId,
    fileType,
    imageDatName,
    imageMd5,
    localId,
    rawXml,
    serverId,
    sessionId
  ])

  const loadImage = useCallback(
    async (priority = 0) => {
      if (imageUrl) return
      if (!imageMd5 && !imageDatName) {
        if (fallbackUrl) {
          setImageUrl(fallbackUrl)
          setUsingFallback(true)
          setError(null)
          return
        }
        if (autoDownloadOnMiss && canDownloadOriginal && !autoDownloadAttemptedRef.current) {
          autoDownloadAttemptedRef.current = true
          const outcome = await downloadOriginalImageCore()
          if (!mountedRef.current) return
          if (!outcome.success) {
            setError(outcome.error || '缺少图片标识')
          }
          return
        }
        setError('缺少图片标识')
        return
      }
      if (loading) {
        if (priority === 0) {
          void requestImage(
            imageMd5,
            imageDatName,
            sessionId,
            { preferThumbnail: true },
            priority
          ).catch(() => undefined)
        }
        return
      }

      setLoading(true)
      try {
        const result = await requestImage(
          imageMd5,
          imageDatName,
          sessionId,
          { preferThumbnail: true },
          priority
        )
        if (!mountedRef.current) return
        setImageUrl(result.data)
        setIsOriginal(!result.isThumbnail)
        setUsingFallback(false)
        setError(null)
      } catch (err) {
        if (!mountedRef.current) return
        if (fallbackUrl) {
          setImageUrl(fallbackUrl)
          setUsingFallback(true)
          setError(null)
        } else if (
          autoDownloadOnMiss &&
          canDownloadOriginal &&
          !autoDownloadAttemptedRef.current
        ) {
          autoDownloadAttemptedRef.current = true
          const outcome = await downloadOriginalImageCore()
          if (!mountedRef.current) return
          if (!outcome.success) {
            setError(err instanceof Error ? err.message : outcome.error || '加载图片失败')
          }
        } else {
          setError(err instanceof Error ? err.message : '加载图片失败')
        }
      } finally {
        if (mountedRef.current) setLoading(false)
      }
    },
    [
      autoDownloadOnMiss,
      canDownloadOriginal,
      downloadOriginalImageCore,
      fallbackUrl,
      imageDatName,
      imageMd5,
      imageUrl,
      loading,
      sessionId
    ]
  )

  useEffect(() => {
    if (imageUrl || error) return
    const element = containerRef.current
    if (!element || typeof IntersectionObserver === 'undefined') {
      const timer = window.setTimeout(() => void loadImage(0), 0)
      return () => window.clearTimeout(timer)
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries.find((candidate) => candidate.isIntersecting)
        if (!entry) return
        const rect = entry.boundingClientRect
        const isInViewport =
          rect.bottom >= 0 &&
          rect.top <= window.innerHeight &&
          rect.right >= 0 &&
          rect.left <= window.innerWidth
        observer.disconnect()
        void loadImage(isInViewport ? 0 : 1)
      },
      { rootMargin: loading ? '0px' : '400px 0px' }
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [error, imageUrl, loadImage, loading])

  const handleCopy = async (event: MouseEvent): Promise<void> => {
    event.stopPropagation()
    if (!imageUrl) return
    await window.api.copyImage(imageUrl)
    alert('图片已复制')
  }

  /** 右键打开图片操作菜单（下载原图 / 复制 XML）。 */
  const handleOpenContextMenu = (event: MouseEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    const menuWidth = 152
    const menuHeight = 88
    const maxX =
      typeof window !== 'undefined'
        ? Math.max(8, window.innerWidth - menuWidth - 8)
        : event.clientX
    const maxY =
      typeof window !== 'undefined'
        ? Math.max(8, window.innerHeight - menuHeight - 8)
        : event.clientY
    setContextMenuPos({
      x: Math.min(Math.max(8, event.clientX), maxX),
      y: Math.min(Math.max(8, event.clientY), maxY)
    })
  }

  const handleDownloadOriginalImage = async (event: MouseEvent): Promise<void> => {
    event.preventDefault()
    event.stopPropagation()
    setContextMenuPos(null)
    if (downloadingOriginalRef.current) return

    const outcome = await downloadOriginalImageCore()
    if (!mountedRef.current) return
    if (!outcome.success) {
      alert(outcome.error ? `原图下载失败：${outcome.error}` : '原图下载失败')
    }
  }

  /** 复制消息原始 XML。 */
  const handleCopyMessageXml = async (event: MouseEvent): Promise<void> => {
    event.preventDefault()
    event.stopPropagation()
    setContextMenuPos(null)
    try {
      if ((!sessionId || !localId) && rawXml) {
        await navigator.clipboard.writeText(rawXml)
        alert('图片消息 XML 已复制')
        return
      }
      const result = await window.api.getImageMessageXml({
        sessionId,
        localId,
        serverId,
        createTime
      })
      if (!result.success || !result.xml) {
        if (rawXml) {
          await navigator.clipboard.writeText(rawXml)
          alert('图片消息 XML 已复制')
          return
        }
        alert(result.error ? `XML 获取失败：${result.error}` : 'XML 获取失败')
        return
      }
      await navigator.clipboard.writeText(result.xml)
      alert('图片消息 XML 已复制')
    } catch (error) {
      alert(error instanceof Error ? `XML 复制失败：${error.message}` : 'XML 复制失败')
    }
  }

  const renderContextMenu = (): JSX.Element | null => {
    if (!contextMenuPos || typeof document === 'undefined') return null
    return createPortal(
      <div
        ref={menuRef}
        className="image-bubble-context-menu"
        role="menu"
        aria-label="图片右键菜单"
        style={{ left: `${contextMenuPos.x}px`, top: `${contextMenuPos.y}px` }}
        onClick={(event) => event.stopPropagation()}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
        }}
      >
        <button
          type="button"
          role="menuitem"
          className="image-bubble-context-item"
          disabled={downloadingOriginal}
          onClick={(event) => void handleDownloadOriginalImage(event)}
        >
          {downloadingOriginal ? '正在下载原图...' : '下载原图'}
        </button>
        <button
          type="button"
          role="menuitem"
          className="image-bubble-context-item"
          onClick={(event) => void handleCopyMessageXml(event)}
        >
          复制 XML
        </button>
      </div>,
      document.body
    )
  }

  const openPreview = (url: string, alreadyOriginal = isOriginal): void => {
    if (!alreadyOriginal && canDownloadOriginal) {
      onImageClick?.(url, { isOriginal: false, onDownloadOriginal: downloadOriginalImageCore })
    } else {
      onImageClick?.(url, { isOriginal: alreadyOriginal })
    }
  }

  const handleClick = async (): Promise<void> => {
    if (!imageUrl && !error) return
    if (isOriginal && imageUrl) {
      openPreview(imageUrl, true)
      return
    }
    if (!imageMd5 && !imageDatName) {
      if (imageUrl) openPreview(imageUrl, isOriginal)
      return
    }

    if (upgrading) {
      if (imageUrl) openPreview(imageUrl, isOriginal)
      return
    }

    setUpgrading(true)
    try {
      const result = await requestImage(imageMd5, imageDatName, sessionId, { force: true }, 0)
      if (result.data.startsWith('data:image/') || result.data.startsWith('wxe-media://')) {
        const original = !result.isThumbnail
        setImageUrl(result.data)
        setIsOriginal(original)
        setUsingFallback(false)
        setError(null)
        openPreview(result.data, original)
        return
      }
    } catch {
      // Fall back to the already visible image.
    } finally {
      setUpgrading(false)
    }

    if (imageUrl) openPreview(imageUrl, isOriginal)
  }

  const handlePreviewKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
    event.preventDefault()
    void handleClick()
  }

  const handleRetryFromError = (): void => {
    if (autoDownloadOnMiss && canDownloadOriginal) {
      autoDownloadAttemptedRef.current = false
    }
    void loadImage(0)
  }

  if (loading || (downloadingOriginal && !imageUrl)) {
    return (
      <div ref={containerRef} className="image-bubble image-loading" onClick={handleClick}>
        <div className="image-loading-skeleton" aria-hidden />
        <div className="image-quality-badge">
          {downloadingOriginal ? '正在下载原图...' : '加载中'}
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <>
        <div
          ref={containerRef}
          className="image-bubble image-error"
          onClick={handleRetryFromError}
          onContextMenu={handleOpenContextMenu}
        >
          <div className="image-error-text">{error || '图片未缓存'}</div>
          <div className="image-quality-badge">
            {downloadingOriginal ? '正在下载原图...' : '加载失败'}
          </div>
        </div>
        {renderContextMenu()}
      </>
    )
  }

  if (!imageUrl) {
    return (
      <div ref={containerRef} className="image-bubble image-placeholder">
        <div className="image-loading-skeleton" aria-hidden />
        <div className="image-quality-badge">加载中</div>
      </div>
    )
  }

  return (
    <>
      <div
        className="image-bubble image-loaded"
        role="button"
        tabIndex={0}
        aria-label="查看图片"
        onClick={handleClick}
        onContextMenu={handleOpenContextMenu}
        onKeyDown={handlePreviewKeyDown}
      >
        <img
          src={imageUrl}
          alt="图片"
          className={`image-content ${usingFallback ? 'image-fallback' : ''}`}
        />
        {downloadingOriginal ? (
          <div className="image-quality-badge">正在下载原图...</div>
        ) : originalReadyNotice ? (
          <div className="image-quality-badge">已加载原图</div>
        ) : (
          !isOriginal && upgrading && <div className="image-quality-badge">正在查找原图</div>
        )}
        <div className="image-actions">
          <button className="image-action-btn" onClick={handleCopy} title="复制图片">
            复制
          </button>
        </div>
      </div>
      {renderContextMenu()}
    </>
  )
}
