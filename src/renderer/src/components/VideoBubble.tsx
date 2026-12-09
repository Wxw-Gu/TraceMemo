import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { JSX, MouseEvent } from 'react'

interface VideoBubbleProps {
  md5?: string
  newMd5?: string
  rawMd5?: string
  sessionId?: string
  localId?: number
  serverId?: string
  createTime?: number
  byteLength?: number
  duration?: number
  width?: number
  height?: number
}

export function VideoBubble({
  md5,
  newMd5,
  rawMd5,
  sessionId,
  localId,
  serverId,
  createTime,
  byteLength,
  duration,
  width,
  height
}: VideoBubbleProps): React.ReactElement {
  const hashes = useMemo(
    () => [rawMd5, newMd5, md5].filter((value): value is string => Boolean(value)),
    [md5, newMd5, rawMd5]
  )
  const [media, setMedia] = useState<{ url?: string; poster?: string; error?: string }>({})
  const [downloadingVideo, setDownloadingVideo] = useState(false)
  const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number } | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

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

  useEffect(() => {
    let cancelled = false
    window.api
      .getVideo(hashes, { createTime, byteLength, duration, width, height })
      .then((result) => {
        if (!cancelled) {
          setMedia(result.success ? result : { poster: result.poster, error: result.error })
        }
      })
      .catch((error) => {
        if (!cancelled) setMedia({ error: error instanceof Error ? error.message : String(error) })
      })
    return () => {
      cancelled = true
    }
  }, [byteLength, createTime, duration, hashes, height, width])

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.api?.onVideoDownloaded !== 'function') {
      return
    }
    const lowerHashes = new Set(hashes.map((value) => value.trim().toLowerCase()).filter(Boolean))
    return window.api.onVideoDownloaded((event) => {
      const msgMatched =
        Boolean(sessionId && localId && event.sessionId === sessionId && event.localId === localId)
      const hashMatched =
        lowerHashes.size > 0 &&
        event.hashes.some((hash) => lowerHashes.has(hash.trim().toLowerCase()))
      if (!msgMatched && !hashMatched) return
      if (mountedRef.current) {
        setMedia((prev) => ({
          url: event.url,
          poster: event.poster || prev.poster
        }))
      }
    })
  }, [hashes, localId, sessionId])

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

  const handleDownloadVideo = async (event?: MouseEvent): Promise<void> => {
    event?.preventDefault()
    event?.stopPropagation()
    setContextMenuPos(null)
    if (downloadingVideo) return

    setDownloadingVideo(true)
    try {
      const result = await window.api.downloadVideo({
        sessionId,
        localId,
        serverId,
        createTime,
        md5,
        newMd5,
        rawMd5
      })
      if (!mountedRef.current) return
      if (!result.success || !result.url) {
        alert(result.error ? `视频下载失败：${result.error}` : '视频下载失败')
        return
      }
      setMedia({
        url: result.url,
        poster: result.poster || media.poster
      })
    } catch (error) {
      if (!mountedRef.current) return
      alert(error instanceof Error ? `视频下载失败：${error.message}` : '视频下载失败')
    } finally {
      if (mountedRef.current) setDownloadingVideo(false)
    }
  }

  const handleCopyMessageXml = async (event: MouseEvent): Promise<void> => {
    event.preventDefault()
    event.stopPropagation()
    setContextMenuPos(null)
    try {
      const result = await window.api.getImageMessageXml({
        sessionId,
        localId,
        serverId,
        createTime
      })
      if (!result.success || !result.xml) {
        alert(result.error ? `XML 获取失败：${result.error}` : 'XML 获取失败')
        return
      }
      await navigator.clipboard.writeText(result.xml)
      alert('视频消息 XML 已复制')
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
        aria-label="视频右键菜单"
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
          disabled={downloadingVideo}
          onClick={(event) => void handleDownloadVideo(event)}
        >
          {downloadingVideo ? '正在下载视频...' : '下载视频'}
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

  if (!media.url) {
    return (
      <>
        <div
          className="video-placeholder"
          onContextMenu={handleOpenContextMenu}
          title="右键可下载视频或复制 XML"
        >
          {downloadingVideo ? '正在从微信下载视频…' : media.error || '视频加载中…'}
        </div>
        {renderContextMenu()}
      </>
    )
  }

  return (
    <>
      <div className="video-message" onContextMenu={handleOpenContextMenu}>
        <video
          className="video-content"
          src={media.url}
          poster={media.poster}
          controls
          preload="metadata"
        />
        {downloadingVideo ? (
          <span className="video-duration">正在下载视频…</span>
        ) : duration ? (
          <span className="video-duration">{duration} 秒</span>
        ) : null}
      </div>
      {renderContextMenu()}
    </>
  )
}
