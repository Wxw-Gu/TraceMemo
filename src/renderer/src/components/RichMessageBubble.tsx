import { ParsedContent, type ForwardedMessageItem } from '../../../shared/types'
import { useCallback, useEffect, useState } from 'react'
import type { JSX, MouseEvent } from 'react'
import { renderWechatEmojiText } from '../utils/wechatEmojiText'
import { ImageBubble, type ImageClickHandler } from './ImageBubble'
import { ForwardBundleModalStack, type ForwardBundleWindowLayer } from './ForwardBundleModal'

const stickerDataUrlCache = new Map<string, string>()

interface RichMessageBubbleProps {
  contentData: ParsedContent
  sessionId?: string
  localId?: number
  serverId?: string
  createTime?: number
  onImageClick?: ImageClickHandler
}

export function RichMessageBubble({
  contentData,
  sessionId,
  localId,
  serverId,
  createTime,
  onImageClick
}: RichMessageBubbleProps): JSX.Element {
  switch (contentData.type) {
    case 'location':
      return <LocationBubble data={contentData} />
    case 'card':
      return <CardBubble data={contentData} />
    case 'share':
      return (
        <ShareBubble
          data={contentData}
          sessionId={sessionId}
          localId={localId}
          serverId={serverId}
          createTime={createTime}
        />
      )
    case 'forwardBundle':
      return (
        <ForwardBundleBubble
          data={contentData}
          sessionId={sessionId}
          onImageClick={onImageClick}
        />
      )
    case 'miniProgram':
      return (
        <MiniProgramBubble data={contentData} sessionId={sessionId} onImageClick={onImageClick} />
      )
    case 'redPacket':
      return <RedPacketBubble data={contentData} />
    case 'voip':
      return <VoipBubble data={contentData} />
    case 'sticker':
      return <StickerBubble data={contentData} />
    case 'quote':
      return (
        <QuoteBubble
          data={contentData}
          sessionId={sessionId}
          localId={localId}
          serverId={serverId}
          createTime={createTime}
          onImageClick={onImageClick}
        />
      )
    case 'system':
      return <SystemBubble data={contentData} />
    case 'unknown':
      return (
        <div className="unsupported-message">
          <strong>暂不支持此消息</strong>
          <span>
            消息类型 {(contentData as { messageType?: string | number }).messageType || '未知'}
          </span>
        </div>
      )
    default:
      return <div className="message-text">[不支持的消息类型]</div>
  }
}

function ForwardBundleBubble({
  data,
  sessionId,
  onImageClick
}: {
  data: Extract<ParsedContent, { type: 'forwardBundle' }>
  sessionId?: string
  onImageClick?: ImageClickHandler
}): JSX.Element {
  const [modalLayers, setModalLayers] = useState<ForwardBundleWindowLayer[]>([])
  const previewItems = data.items.slice(0, 4)

  const openRootModal = useCallback((): void => {
    setModalLayers([
      {
        id: `forward-root-${Date.now()}`,
        title: data.title || '聊天记录',
        items: data.items
      }
    ])
  }, [data.items, data.title])

  const openNestedModal = useCallback(
    (title: string, items: ForwardedMessageItem[]): void => {
      setModalLayers((current) => [
        ...current,
        {
          id: `forward-nested-${current.length}-${Date.now()}`,
          title: title || '聊天记录',
          items
        }
      ])
    },
    []
  )

  const closeFromIndex = useCallback((index: number): void => {
    setModalLayers((current) => current.slice(0, index))
  }, [])

  return (
    <>
      <div
        className="forward-bundle-message is-clickable"
        role="button"
        tabIndex={0}
        onClick={openRootModal}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            openRootModal()
          }
        }}
        title="点击弹窗查看完整聊天记录"
      >
        <div className="forward-bundle-header">
          <span>{data.title || '聊天记录'}</span>
          <small>
            {data.items.length ? `${data.items.length} 条消息` : data.description || '聊天记录'}
          </small>
        </div>
        <div className="forward-bundle-list">
          {previewItems.length ? (
            previewItems.map((item, index) => (
              <div
                className="forward-bundle-item"
                key={`${item.dataId || ''}-${item.sender || ''}-${item.sentAt || ''}-${index}`}
              >
                {item.sender && <b>{item.sender}</b>}
                <span>{renderWechatEmojiText(item.text, 24)}</span>
                {item.nested?.length ? (
                  <small>包含 {item.nested.length} 条嵌套聊天记录</small>
                ) : null}
              </div>
            ))
          ) : (
            <div className="forward-bundle-empty">暂未解析到可展示的记录</div>
          )}
        </div>
        <div className="forward-bundle-footer">
          <span>聊天记录</span>
          <span className="forward-bundle-footer-action">查看详情</span>
        </div>
      </div>
      <ForwardBundleModalStack
        layers={modalLayers}
        sessionId={sessionId}
        onOpenNested={openNestedModal}
        onCloseFromIndex={closeFromIndex}
        onImageClick={onImageClick}
      />
    </>
  )
}

function LocationBubble({
  data
}: {
  data: Extract<ParsedContent, { type: 'location' }>
}): JSX.Element {
  const { poiname, label, lat, lng } = data
  const locationText = poiname || label || '位置'
  const hasCoords = lat !== 0 || lng !== 0

  const handleClick = (): void => {
    if (hasCoords) {
      const url = `https://maps.apple.com/?q=${encodeURIComponent(locationText)}&ll=${lat},${lng}`
      window.open(url, '_blank')
    }
  }

  return (
    <div className="location-message" onClick={hasCoords ? handleClick : undefined}>
      <div className="location-icon">位置</div>
      <div className="location-info">
        <div className="location-name">{locationText}</div>
        {label && poiname && label !== poiname && <div className="location-label">{label}</div>}
        {hasCoords && (
          <div className="location-coords">
            {lat.toFixed(6)}, {lng.toFixed(6)}
          </div>
        )}
      </div>
    </div>
  )
}

function CardBubble({ data }: { data: Extract<ParsedContent, { type: 'card' }> }): JSX.Element {
  const { username, nickname } = data

  const handleCopy = (e: MouseEvent): void => {
    e.stopPropagation()
    navigator.clipboard.writeText(username)
  }

  return (
    <div className="card-message">
      <div className="card-avatar">{(nickname || username).charAt(0).toUpperCase()}</div>
      <div className="card-info">
        <div className="card-nickname">{nickname || '未知'}</div>
        <div className="card-username" onClick={handleCopy} title="点击复制">
          {username}
        </div>
      </div>
    </div>
  )
}

function formatFileByteSize(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function FileAttachmentBubble({
  data,
  sessionId,
  localId,
  serverId,
  createTime
}: {
  data: Extract<ParsedContent, { type: 'share' }>
  sessionId?: string
  localId?: number
  serverId?: string
  createTime?: number
}): JSX.Element {
  const [localPath, setLocalPath] = useState<string | null>(null)
  const [fileSource, setFileSource] = useState<'wechat' | 'downloaded' | null>(null)
  const [actualSize, setActualSize] = useState<number | undefined>(data.fileSize)
  const [downloading, setDownloading] = useState(false)
  const [statusNote, setStatusNote] = useState<string | null>(null)
  const [errorText, setErrorText] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setLocalPath(null)
    setFileSource(null)
    setActualSize(data.fileSize)
    setStatusNote(null)
    setErrorText(null)
    if (!data.title || typeof window.api?.resolveFile !== 'function') return
    void window.api
      .resolveFile({
        sessionId,
        localId,
        title: data.title,
        createTime,
        fileMd5: data.fileMd5,
        fileSize: data.fileSize
      })
      .then((res) => {
        if (!active || !res.success) return
        if (res.fileSize) setActualSize(res.fileSize)
        if (!res.exists || !res.filePath) return
        setLocalPath(res.filePath)
        setFileSource(res.source || 'wechat')
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [createTime, data.fileMd5, data.fileSize, data.title, localId, sessionId])

  useEffect(() => {
    if (
      !sessionId ||
      !localId ||
      typeof window === 'undefined' ||
      typeof window.api?.onFileDownloaded !== 'function'
    ) {
      return
    }
    return window.api.onFileDownloaded((event) => {
      if (event.sessionId !== sessionId || event.localId !== localId) return
      setLocalPath(event.filePath)
      setFileSource(event.source || 'downloaded')
      if (event.fileSize) setActualSize(event.fileSize)
      setErrorText(null)
    })
  }, [localId, sessionId])

  const handleDownload = async (forceDownload: boolean, event: MouseEvent): Promise<void> => {
    event.stopPropagation()
    if (downloading || typeof window.api?.downloadFile !== 'function') return
    setDownloading(true)
    setErrorText(null)
    setStatusNote(null)
    try {
      const res = await window.api.downloadFile({
        sessionId,
        localId,
        serverId,
        createTime,
        title: data.title,
        fileExt: data.fileExt,
        fileSize: data.fileSize,
        fileMd5: data.fileMd5,
        forceDownload
      })
      if (!res.success || !res.filePath) {
        setErrorText(res.error || '文件下载失败')
        return
      }
      setLocalPath(res.filePath)
      setFileSource(res.source || 'downloaded')
      if (res.fileSize) setActualSize(res.fileSize)
      if (res.verification === 'md5_verified') {
        setStatusNote('下载完成 · MD5 校验一致')
      } else if (res.verification === 'length_verified') {
        setStatusNote('下载完成 · 大小校验一致')
      } else {
        setStatusNote(res.source === 'downloaded' ? '已下载到本地' : '已命中本地文件')
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : '文件下载失败')
    } finally {
      setDownloading(false)
    }
  }

  const handleOpen = async (event: MouseEvent): Promise<void> => {
    event.stopPropagation()
    if (!localPath || typeof window.api?.openLocalFile !== 'function') return
    const res = await window.api.openLocalFile(localPath)
    if (!res.success) setErrorText(res.error || '无法打开文件')
  }

  const handleReveal = async (event: MouseEvent): Promise<void> => {
    event.stopPropagation()
    if (!localPath || typeof window.api?.revealLocalFile !== 'function') return
    const res = await window.api.revealLocalFile(localPath)
    if (!res.success) setErrorText(res.error || '无法定位文件')
  }

  const metaParts = [
    data.fileExt ? data.fileExt.toUpperCase() : '',
    formatFileByteSize(actualSize),
    fileSource === 'downloaded' ? '已下载' : fileSource === 'wechat' ? '本地已有' : ''
  ].filter(Boolean)

  return (
    <div className="share-message file-attachment-message">
      {data.appname && <div className="share-appname">{data.appname}</div>}
      <div className="share-title" title={data.title}>
        {data.title || '文件'}
      </div>
      {metaParts.length > 0 && <div className="file-attachment-meta">{metaParts.join(' · ')}</div>}
      {statusNote && <div className="file-attachment-status">{statusNote}</div>}
      {errorText && <div className="file-attachment-error">{errorText}</div>}
      <div className="file-attachment-actions">
        {localPath ? (
          <>
            <button
              type="button"
              className="file-attachment-btn is-primary"
              onClick={(event) => void handleOpen(event)}
            >
              打开文件
            </button>
            <button
              type="button"
              className="file-attachment-btn"
              onClick={(event) => void handleReveal(event)}
            >
              在文件夹中显示
            </button>
            {sessionId && localId ? (
              <button
                type="button"
                className="file-attachment-btn"
                disabled={downloading}
                onClick={(event) => void handleDownload(true, event)}
              >
                {downloading ? '下载中...' : '重新下载'}
              </button>
            ) : null}
          </>
        ) : (
          <button
            type="button"
            className="file-attachment-btn is-primary"
            disabled={downloading || !sessionId || !localId}
            onClick={(event) => void handleDownload(true, event)}
          >
            {downloading ? '正在下载...' : '下载文件'}
          </button>
        )}
      </div>
    </div>
  )
}

function ShareBubble({
  data,
  sessionId,
  localId,
  serverId,
  createTime
}: {
  data: Extract<ParsedContent, { type: 'share' }>
  sessionId?: string
  localId?: number
  serverId?: string
  createTime?: number
}): JSX.Element {
  if (data.typeVal === '6') {
    return (
      <FileAttachmentBubble
        data={data}
        sessionId={sessionId}
        localId={localId}
        serverId={serverId}
        createTime={createTime}
      />
    )
  }

  const { title, des, url, appname, articles } = data

  if (articles?.length) {
    return (
      <div className="share-message share-message-multi">
        {appname && <div className="share-appname">{appname}</div>}
        <div className="share-article-list">
          {articles.map((article, index) => (
            <button
              type="button"
              className="share-article"
              key={`${article.url}-${index}`}
              onClick={() => article.url && window.open(article.url, '_blank')}
            >
              <span className="share-article-copy">
                <strong>{article.title || '公众号文章'}</strong>
                {article.description ? <small>{article.description}</small> : null}
              </span>
              {article.coverUrl ? <img src={article.coverUrl} alt="" referrerPolicy="no-referrer" /> : null}
            </button>
          ))}
        </div>
      </div>
    )
  }

  const handleClick = (): void => {
    if (url) {
      window.open(url, '_blank')
    }
  }

  const urlHost = getUrlHost(url)

  return (
    <div className="share-message" onClick={handleClick}>
      {appname && <div className="share-appname">{appname}</div>}
      <div className="share-title">{title || '链接'}</div>
      {des && <div className="share-desc">{des}</div>}
      {urlHost && <div className="share-url">{urlHost}</div>}
    </div>
  )
}

function MiniProgramBubble({
  data,
  sessionId,
  onImageClick
}: {
  data: Extract<ParsedContent, { type: 'miniProgram' }>
  sessionId?: string
  onImageClick?: ImageClickHandler
}): JSX.Element {
  return (
    <div className="mini-program-message">
      <div className="mini-program-title">{data.title}</div>
      {data.description && <div className="mini-program-description">{data.description}</div>}
      {data.thumbDataUrl ? (
        <div className="mini-program-preview">
          <img
            className="mini-program-inline-image"
            src={data.thumbDataUrl}
            alt={data.title}
            onClick={() => onImageClick?.(data.thumbDataUrl || '')}
          />
        </div>
      ) : data.thumbMd5 ? (
        <div className="mini-program-preview">
          <ImageBubble
            imageMd5={data.thumbMd5}
            imageDatName={data.thumbDatName}
            sessionId={sessionId}
            isThumb
            fallbackUrl={data.iconUrl}
            onImageClick={onImageClick}
          />
        </div>
      ) : data.iconUrl ? (
        <img className="mini-program-icon" src={data.iconUrl} alt="" referrerPolicy="no-referrer" />
      ) : null}
      <div className="mini-program-footer">
        <span aria-hidden>⌁</span>
        <span>{data.appName || '小程序'}</span>
      </div>
    </div>
  )
}

function RedPacketBubble({
  data
}: {
  data: Extract<ParsedContent, { type: 'redPacket' }>
}): JSX.Element {
  const handleClick = (): void => {
    if (data.url) window.open(data.url, '_blank')
  }

  return (
    <div
      className={`red-packet-message ${data.url ? 'is-clickable' : ''}`}
      onClick={data.url ? handleClick : undefined}
    >
      <div className="red-packet-main">
        <span className="red-packet-icon" aria-hidden>
          ¥
        </span>
        <span className="red-packet-copy">
          <strong>{data.title}</strong>
          <small>{data.description || '恭喜发财，大吉大利'}</small>
        </span>
      </div>
      <div className="red-packet-footer">微信红包</div>
    </div>
  )
}

function VoipBubble({ data }: { data: Extract<ParsedContent, { type: 'voip' }> }): JSX.Element {
  const { status, roomType, duration } = data
  const isVideo = roomType === 1

  const formatDuration = (seconds: number | undefined): string => {
    if (!seconds) return ''
    const mins = Math.floor(seconds / 60)
    const secs = seconds % 60
    if (mins > 0) {
      return `${mins}分${secs}秒`
    }
    return `${secs}秒`
  }

  return (
    <div className="voip-message">
      <span className="voip-icon">{isVideo ? '视频' : '通话'}</span>
      <span className="voip-status">
        {status}
        {duration ? ` ${formatDuration(duration)}` : ''}
      </span>
    </div>
  )
}

function StickerBubble({
  data
}: {
  data: Extract<ParsedContent, { type: 'sticker' }>
}): JSX.Element {
  const { md5, url, thumbUrl } = data
  const sourceUrl = url || thumbUrl || ''
  const cacheKey = md5 || sourceUrl
  const [displayUrl, setDisplayUrl] = useState(() =>
    cacheKey ? stickerDataUrlCache.get(cacheKey) || '' : ''
  )
  const [loading, setLoading] = useState(Boolean(sourceUrl || md5) && !displayUrl)
  const [error, setError] = useState(false)
  const [errorText, setErrorText] = useState('')

  useEffect(() => {
    if (!cacheKey || displayUrl || error) return

    let cancelled = false
    window.api
      .getSticker(sourceUrl, md5)
      .then((result) => {
        if (cancelled) return
        if (result.success && result.data) {
          stickerDataUrlCache.set(cacheKey, result.data)
          setDisplayUrl(result.data)
          setError(false)
          setErrorText('')
        } else {
          setError(true)
          setErrorText(result.error || '表情包未缓存')
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError(true)
          setErrorText('表情包加载失败')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [cacheKey, displayUrl, error, md5, sourceUrl])

  if (displayUrl) {
    return (
      <div className="sticker-message">
        <img src={displayUrl} alt="表情包" className="sticker-image" referrerPolicy="no-referrer" />
      </div>
    )
  }

  if (loading) {
    return (
      <div className="sticker-message">
        <div className="sticker-placeholder">表情包加载中...</div>
      </div>
    )
  }

  return (
    <div className="sticker-message">
      <div className="sticker-placeholder">{error ? errorText || '表情包未缓存' : '表情包'}</div>
      {md5 && <div className="sticker-md5">MD5: {md5}</div>}
    </div>
  )
}

function QuoteBubble({
  data,
  sessionId,
  localId,
  serverId,
  createTime,
  onImageClick
}: {
  data: Extract<ParsedContent, { type: 'quote' }>
  sessionId?: string
  localId?: number
  serverId?: string
  createTime?: number
  onImageClick?: ImageClickHandler
}): JSX.Element {
  const quotedText = data.quotedContent || data.content || '[引用消息]'
  const replyText = data.content || data.title || ''
  // 空白 sender 不渲染：否则只剩下 `.quoted-sender::after` 的冒号，看着像乱码。
  const quotedSender = String(data.quotedSender || data.sender || '').trim()
  const hasQuotedImage = Boolean(data.quotedImageMd5 || data.quotedImageDatName)
  // 引用框里只放一行（超出用省略号），全文交给 hover 的 title 兜底。
  const quotedTitle = quotedSender ? `${quotedSender}: ${quotedText}` : quotedText

  return (
    <div className="quote-message">
      <div
        className={`quoted-message${hasQuotedImage ? ' quoted-message-image' : ''}`}
        title={quotedTitle}
      >
        {quotedSender && <span className="quoted-sender">{quotedSender}</span>}
        {hasQuotedImage ? (
          <ImageBubble
            imageMd5={data.quotedImageMd5}
            imageDatName={data.quotedImageDatName}
            sessionId={sessionId}
            localId={localId}
            serverId={serverId}
            createTime={createTime}
            isThumb
            onImageClick={onImageClick}
          />
        ) : (
          <span className="quoted-text">{renderWechatEmojiText(quotedText, 18)}</span>
        )}
      </div>
      {replyText && <div className="quote-reply">{renderWechatEmojiText(replyText)}</div>}
    </div>
  )
}

function SystemBubble({ data }: { data: Extract<ParsedContent, { type: 'system' }> }): JSX.Element {
  return <div className="message-text">{renderWechatEmojiText(data.content || '[系统消息]')}</div>
}

function getUrlHost(url?: string): string {
  if (!url) return ''
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}
