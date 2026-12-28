import React from 'react'
import { Contact } from '../../../../shared/types'
import { isGroupExitEventMessage } from '../../../../shared/group-exit-event-message'
import { GroupExitEventBubble } from './GroupExitEventBubble'
import { MessageBubble } from './MessageBubble'
import type { ImageClickHandler } from '../ImageBubble'
import { MessageGroupModel } from './messageGrouping'

interface MessageGroupProps {
  group: MessageGroupModel
  contact: Contact
  isGroupChat: boolean
  showAvatar: boolean
  onImageClick: ImageClickHandler
  jumpTargetMessageId?: string
  onSelectGroupMember?: (senderId: string) => void
}

export function MessageGroup({
  group,
  contact,
  isGroupChat,
  showAvatar,
  onImageClick,
  jumpTargetMessageId,
  onSelectGroupMember
}: MessageGroupProps): React.ReactElement {
  const firstMessage = group.messages[0]

  if (group.isSystem) {
    return (
      <>
        {group.timeLabel && <div className="chat-time-separator">{group.timeLabel}</div>}
        {group.messages.map((message) =>
          // 退群推断事件与真实微信系统消息都落在 isSystem 分支，
          // 但必须分开渲染：前者是本地推断，后者是微信原话。
          isGroupExitEventMessage(message) ? (
            <GroupExitEventBubble key={message.id} message={message} />
          ) : (
            <div key={message.id} className="wechat-system-message-row">
              <div className="wechat-system-message">{message.content}</div>
            </div>
          )
        )}
      </>
    )
  }

  const isMine = group.isMine
  const displayName = isMine
    ? '我'
    : isGroupChat
      ? firstMessage.name || firstMessage.from
      : contact.m_nsNickName
  const avatarSrc = isMine ? firstMessage.img : firstMessage.img || contact.avatar
  const shouldShowAvatar = showAvatar
  const stableSenderId = !isMine && isGroupChat ? String(firstMessage.senderId || '').trim() : ''
  const canOpenMemberProfile = Boolean(stableSenderId && onSelectGroupMember)

  return (
    <>
      {group.timeLabel && <div className="chat-time-separator">{group.timeLabel}</div>}
      <div className={`wechat-message-row ${isMine ? 'mine' : 'other'} grouped`}>
        {!isMine && shouldShowAvatar && (
          canOpenMemberProfile ? (
            <button
              type="button"
              className="message-avatar message-avatar-trigger"
              title={`查看 ${displayName} 的本群档案`}
              aria-label={`查看 ${displayName} 的本群档案`}
              onClick={() => onSelectGroupMember?.(stableSenderId)}
            >
              {avatarSrc ? (
                <img src={avatarSrc} alt={displayName} referrerPolicy="no-referrer" />
              ) : (
                (displayName || '?').charAt(0)
              )}
            </button>
          ) : (
            <div className="message-avatar">
              {avatarSrc ? (
                <img src={avatarSrc} alt={displayName} referrerPolicy="no-referrer" />
              ) : (
                (displayName || '?').charAt(0)
              )}
            </div>
          )
        )}
        {!isMine && !shouldShowAvatar && <div className="message-avatar-spacer" aria-hidden />}
        <div className="message-stack">
          {!isMine && isGroupChat && (
            canOpenMemberProfile ? (
              <button
                type="button"
                className="message-sender-name message-sender-trigger"
                title={`查看 ${displayName} 的本群档案`}
                onClick={() => onSelectGroupMember?.(stableSenderId)}
              >
                {displayName}
              </button>
            ) : (
              <div className="message-sender-name">{displayName}</div>
            )
          )}
          {group.messages.map((message, index) => (
            <MessageBubble
              key={message.id}
              message={message}
              contact={contact}
              isGroupChat={isGroupChat}
              isMine={isMine}
              showAvatarSpace={index === 0}
              onImageClick={onImageClick}
              isJumpTarget={message.id === jumpTargetMessageId}
            />
          ))}
        </div>
        {isMine && shouldShowAvatar && (
          <div className="message-avatar mine-avatar">
            {avatarSrc ? <img src={avatarSrc} alt="我" referrerPolicy="no-referrer" /> : '我'}
          </div>
        )}
        {isMine && !shouldShowAvatar && <div className="message-avatar-spacer" aria-hidden />}
      </div>
    </>
  )
}
