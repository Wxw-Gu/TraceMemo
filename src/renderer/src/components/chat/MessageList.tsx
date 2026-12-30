import React from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Contact, Message } from '../../../../shared/types'
import { isGroupExitEventMessage } from '../../../../shared/group-exit-event-message'
import { MessageGroup } from './MessageGroup'

const TOP_HARD_THRESHOLD_PX = 48
const TOP_PREFETCH_THRESHOLD_PX = 240
import type { ImageClickHandler } from '../ImageBubble'
import { buildMessageGroups } from './messageGrouping'
import { resolveMessageJumpTarget } from './messageJump'

interface MessageListProps {
  contact: Contact
  messages: Message[]
  hiddenMessageCount: number
  isLoadingMessages?: boolean
  messageHistoryStatus?: 'idle' | 'end' | 'error'
  isGroupChat: boolean
  showAvatar: boolean
  listRef: React.RefObject<HTMLDivElement | null>
  bottomRef: React.RefObject<HTMLDivElement | null>
  onScroll: (event: React.UIEvent<HTMLDivElement>) => void
  onReachTop?: () => Promise<void>
  onImageClick: ImageClickHandler
  jumpToTime?: number | null
  /**
   * 精确跳转目标（规范化消息 id，即去掉 `local:` 前缀后的 WCDB 本地 id）。
   *
   * 优先于 `jumpToTime`：时间只能找到"附近的第一条"，秒级时间戳在群聊里经常
   * 对应多条消息，于是会定位并高亮错一条。有 id 时必须按 id 找。
   */
  jumpToMessageId?: string | null
  onSelectGroupMember?: (senderId: string) => void
}

export function MessageList({
  contact,
  messages,
  hiddenMessageCount,
  isLoadingMessages,
  messageHistoryStatus,
  isGroupChat,
  showAvatar,
  listRef,
  bottomRef,
  onScroll,
  onReachTop,
  onImageClick,
  jumpToTime,
  jumpToMessageId,
  onSelectGroupMember
}: MessageListProps): React.ReactElement {
  const groups = React.useMemo(() => buildMessageGroups(messages), [messages])
  const groupsRef = React.useRef(groups)
  const loadingOlderRef = React.useRef(false)
  const lastScrollTopRef = React.useRef(0)
  groupsRef.current = groups

  React.useEffect(() => {
    lastScrollTopRef.current = 0
    loadingOlderRef.current = false
  }, [contact.md5])
  const virtualizer = useVirtualizer({
    count: groups.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => 96,
    getItemKey: (index) => groups[index]?.id || index,
    overscan: 8
  })
  const virtualItems = virtualizer.getVirtualItems()
  const jumpTarget = React.useMemo(
    () => resolveMessageJumpTarget(groups, jumpToTime, jumpToMessageId),
    [groups, jumpToTime, jumpToMessageId]
  )

  React.useEffect(() => {
    if (!jumpTarget) return
    const frame = window.requestAnimationFrame(() => {
      virtualizer.scrollToIndex(jumpTarget.groupIndex, { align: 'center' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [jumpTarget, virtualizer])

  const handleScroll = (event: React.UIEvent<HTMLDivElement>): void => {
    onScroll(event)
    const scrollElement = event.currentTarget
    const currentScrollTop = scrollElement.scrollTop
    const previousRecordedScrollTop = lastScrollTopRef.current
    lastScrollTopRef.current = currentScrollTop
    const scrollingUp = currentScrollTop < previousRecordedScrollTop
    const hasOverflow = scrollElement.scrollHeight > scrollElement.clientHeight + 16
    const nearTop =
      currentScrollTop < TOP_HARD_THRESHOLD_PX ||
      (scrollingUp && hasOverflow && currentScrollTop < TOP_PREFETCH_THRESHOLD_PX)

    if (
      (jumpToTime !== undefined && jumpToTime !== null) ||
      (jumpToMessageId !== undefined && jumpToMessageId !== null) ||
      messageHistoryStatus === 'end' ||
      !nearTop ||
      loadingOlderRef.current ||
      isLoadingMessages ||
      !onReachTop
    ) {
      return
    }

    loadingOlderRef.current = true
    const previousGroupCount = groups.length
    const previousScrollTop = currentScrollTop
    const previousScrollHeight = scrollElement.scrollHeight
    const firstVisibleItem = virtualizer
      .getVirtualItems()
      .find((item) => item.end > previousScrollTop)
    const visibleGroupIndex = firstVisibleItem ? firstVisibleItem.index : 0
    let anchorGroupIndex = visibleGroupIndex
    if (groups[anchorGroupIndex]?.messages.every((message) => isGroupExitEventMessage(message))) {
      const realGroupIndex = groups.findIndex(
        (group, idx) =>
          idx >= visibleGroupIndex &&
          group.messages.some((message) => !isGroupExitEventMessage(message))
      )
      if (realGroupIndex >= 0) anchorGroupIndex = realGroupIndex
    }
    const anchorMessage =
      groups[anchorGroupIndex]?.messages.find((message) => !isGroupExitEventMessage(message)) ||
      groups[anchorGroupIndex]?.messages[0]
    const anchorMessageId = anchorMessage?.id
    void (async () => {
      try {
        await onReachTop()
        for (let frame = 0; frame < 8; frame += 1) {
          if (groupsRef.current.length > previousGroupCount) break
          await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
        }
        if (!anchorMessageId) return
        const anchorIndex = groupsRef.current.findIndex((group) =>
          group.messages.some((message) => message.id === anchorMessageId)
        )
        if (anchorIndex <= anchorGroupIndex) return
        virtualizer.measure()
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
        const addedHeight = scrollElement.scrollHeight - previousScrollHeight
        if (addedHeight > 0) {
          const nextScrollTop = previousScrollTop + addedHeight
          scrollElement.scrollTop = nextScrollTop
          lastScrollTopRef.current = nextScrollTop
        } else {
          virtualizer.scrollToIndex(anchorIndex, { align: 'start' })
          lastScrollTopRef.current = scrollElement.scrollTop
        }

        // 变高消息组可能晚一帧完成测量，补一次锚点校验防止跳回顶部。
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
        if (scrollElement.scrollTop < TOP_HARD_THRESHOLD_PX) {
          virtualizer.scrollToIndex(anchorIndex, { align: 'start' })
          lastScrollTopRef.current = scrollElement.scrollTop
        }
      } finally {
        window.setTimeout(() => {
          loadingOlderRef.current = false
        }, 250)
      }
    })()
  }

  return (
    <div className="message-list wechat-message-list" ref={listRef} onScroll={handleScroll}>
      {isLoadingMessages && <div className="message-loading-pill">正在加载聊天记录...</div>}
      {messageHistoryStatus === 'end' && (
        <div className="wechat-system-message-row">
          <div className="wechat-system-message">已显示本地数据库中的最早记录</div>
        </div>
      )}
      {messageHistoryStatus === 'error' && (
        <div className="wechat-system-message-row">
          <div className="wechat-system-message">
            无法读取更早记录，请检查数据目录或当前微信数据版本
          </div>
        </div>
      )}
      {hiddenMessageCount > 0 && (
        <div className="wechat-system-message-row">
          <div className="wechat-system-message">
            已隐藏较早的 {hiddenMessageCount} 条消息，当前显示最新 {messages.length} 条
          </div>
        </div>
      )}
      <div className="virtual-message-list" style={{ height: `${virtualizer.getTotalSize()}px` }}>
        {virtualItems.map((virtualItem) => {
          const group = groups[virtualItem.index]
          if (!group) return null
          return (
            <div
              key={virtualItem.key}
              ref={virtualizer.measureElement}
              data-index={virtualItem.index}
              className={`virtual-message-group ${jumpTarget?.groupIndex === virtualItem.index ? 'archive-jump-target-group' : ''}`}
              style={{ transform: `translateY(${virtualItem.start}px)` }}
            >
              <MessageGroup
                group={group}
                contact={contact}
                isGroupChat={isGroupChat}
                showAvatar={showAvatar}
                onImageClick={onImageClick}
                jumpTargetMessageId={jumpTarget?.messageId}
                onSelectGroupMember={onSelectGroupMember}
              />
            </div>
          )
        })}
      </div>
      <div ref={bottomRef} />
    </div>
  )
}
