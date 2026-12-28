import React, { useState } from 'react'
import { Contact } from '../../../../shared/types'
import { isStandardWechatGroupSession } from '../../../../shared/group-memory'
import { Button, IconButton, Tooltip, TooltipContent, TooltipTrigger } from '../ui'
import { ConversationContentSearch } from './ConversationContentSearch'
import { AiIcon, RefreshIcon, SearchIcon, SendIcon, StatsIcon } from './icons'
import { BookMemoryIcon } from '../../features/group-memory/icons'
import { supportsPersonalWechatSend } from '../../utils/runtime-environment'
import { GroupMemberStatsDialog } from '../group-stats/GroupMemberStatsDialog'

interface ChatHeaderProps {
  contact: Contact
  isGroupChat: boolean
  loadedCount: number
  filteredCount: number
  contentFilter: string
  isAiLoading: boolean
  onContentFilterChange: (value: string) => void
  onRefresh?: () => void
  onTestSend: () => void
  onOpenAiSettings: () => void
  /** 跳到「设置 · 本地索引」（群统计发现索引没追平时用）。 */
  onOpenLocalIndexSettings?: () => void
  groupMemoryOpen?: boolean
  onToggleGroupMemory?: () => void
  onOpenMemberMemoryProfile?: (senderId: string) => void
  groupMemoryButtonRef?: React.RefObject<HTMLButtonElement | null>
}

export function ChatHeader({
  contact,
  isGroupChat,
  loadedCount,
  filteredCount,
  contentFilter,
  isAiLoading,
  onContentFilterChange,
  onRefresh,
  onTestSend,
  onOpenAiSettings,
  onOpenLocalIndexSettings,
  groupMemoryOpen = false,
  onToggleGroupMemory,
  onOpenMemberMemoryProfile,
  groupMemoryButtonRef
}: ChatHeaderProps): React.ReactElement {
  const [searchOpen, setSearchOpen] = useState(Boolean(contentFilter))
  const [statsOpen, setStatsOpen] = useState(false)
  const supportsGroupMemory = isStandardWechatGroupSession(contact)
  const displayName = contact.m_nsNickName || contact.m_nsUsrName || '未命名会话'
  const typeLabel = isGroupChat ? '群聊' : '联系人'
  const visibleCount = contentFilter ? filteredCount : loadedCount

  const handleCloseSearch = (): void => {
    onContentFilterChange('')
    setSearchOpen(false)
  }

  return (
    <div className={`chat-archive-header${searchOpen ? ' is-searching' : ''}`}>
      <div className="chat-title-block">
        <div className="chat-title-avatar">
          {contact.avatar ? (
            <img src={contact.avatar} alt={displayName} referrerPolicy="no-referrer" />
          ) : (
            displayName.charAt(0)
          )}
        </div>
        <div className="chat-title-text">
          <h2>{displayName}</h2>
          <div className="chat-title-meta">
            <span>{typeLabel}</span>
            <span>{visibleCount} 条消息</span>
          </div>
        </div>
      </div>
      <div className="chat-header-actions">
        {searchOpen ? (
          <ConversationContentSearch
            value={contentFilter}
            resultCount={filteredCount}
            onChange={onContentFilterChange}
            onClose={handleCloseSearch}
          />
        ) : (
          <IconButton
            label="搜索当前聊天"
            variant="ghost"
            className="h-8 w-8"
            onClick={() => setSearchOpen(true)}
          >
            <SearchIcon />
          </IconButton>
        )}
        <IconButton label="刷新聊天记录" variant="ghost" className="h-8 w-8" onClick={onRefresh}>
          <RefreshIcon />
        </IconButton>
        {/* 群发言统计只对群聊有意义；单聊没有「成员名单」这个概念。 */}
        {isGroupChat ? (
          <Button
            variant="outline"
            size="sm"
            className="chat-header-text-action"
            aria-label="群发言统计"
            title="群发言统计"
            onClick={() => setStatsOpen(true)}
          >
            <StatsIcon />
            <span>群发言统计</span>
          </Button>
        ) : null}
        {supportsGroupMemory && onToggleGroupMemory ? (
          <Button
            ref={groupMemoryButtonRef}
            variant={groupMemoryOpen ? 'secondary' : 'outline'}
            size="sm"
            className="chat-header-text-action chat-memory-action"
            data-testid="chat-header-group-memory-btn"
            aria-label="群记忆"
            aria-expanded={groupMemoryOpen}
            title="群记忆"
            onClick={onToggleGroupMemory}
          >
            <BookMemoryIcon size={15} />
            <span>群记忆</span>
            <b aria-hidden="true">新</b>
          </Button>
        ) : null}
        {supportsPersonalWechatSend ? (
          <Button
            variant="outline"
            size="sm"
            className="chat-header-text-action"
            aria-label="文字转语音"
            title="文字转语音"
            onClick={onTestSend}
          >
            <SendIcon />
            <span>文字转语音</span>
          </Button>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <span tabIndex={0} aria-label="仅支持 macOS 和 Windows">
                <Button
                  variant="outline"
                  size="sm"
                  className="chat-header-text-action"
                  aria-label="文字转语音"
                  title="文字转语音"
                  onClick={onTestSend}
                  disabled
                >
                  <SendIcon />
                  <span>文字转语音</span>
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>仅支持 macOS 和 Windows</TooltipContent>
          </Tooltip>
        )}
        <Button
          variant="default"
          size="sm"
          className="chat-header-text-action"
          aria-label={isAiLoading ? '生成中' : '生成 AI 日报'}
          onClick={onOpenAiSettings}
          disabled={isAiLoading}
          aria-busy={isAiLoading}
          title={isGroupChat ? '生成 AI 日报' : 'AI 日报当前仅支持群聊'}
        >
          <AiIcon />
          <span>{isAiLoading ? '生成中' : '生成 AI 日报'}</span>
        </Button>
      </div>
      {isGroupChat ? (
        <GroupMemberStatsDialog
          open={statsOpen}
          onOpenChange={setStatsOpen}
          contact={contact}
          onOpenLocalIndexSettings={onOpenLocalIndexSettings}
          onOpenMemberProfile={supportsGroupMemory ? onOpenMemberMemoryProfile : undefined}
        />
      ) : null}
    </div>
  )
}
