import React from 'react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { TooltipProvider, ToastProvider } from '../../src/renderer/src/components/ui'
import { ChatHeader } from '../../src/renderer/src/components/chat/ChatHeader'
import { MessageGroup } from '../../src/renderer/src/components/chat/MessageGroup'
import { GroupMemoryDrawer } from '../../src/renderer/src/features/group-memory/GroupMemoryDrawer'
import {
  buildDefaultGroupModules,
  buildDefaultMemberModules,
  resolveEffectiveGroupMemorySettings,
  type GroupMemoryEntry,
  type GroupMemoryOverview,
  type GroupMemorySubjectDetail
} from '../../src/shared/group-memory'
import type { Contact, Message } from '../../src/shared/types'

const standardGroupContact: Contact = {
  m_nsUsrName: 'group_alpha@chatroom',
  m_nsNickName: '产品测试群',
  md5: 'md5-group-a',
  type: 'group'
}

const corpGroupContact: Contact = {
  m_nsUsrName: 'corp_team@qy_g',
  m_nsNickName: '企业测试群',
  md5: 'md5-corp-g',
  type: 'group'
}

const privateContact: Contact = {
  m_nsUsrName: 'wxid_friend_1',
  m_nsNickName: '李四',
  md5: 'md5-private',
  type: 'user'
}

const baseEntry: GroupMemoryEntry = {
  id: 'entry-1',
  scope: {
    accountKey: 'wxid_acct_a',
    conversationKey: 'md5-group-a',
    subject: { type: 'member', senderId: 'wxid_member_1' }
  },
  kind: 'communication',
  summary: '排查问题时，先看复现步骤，需要时再补日志。',
  origin: 'extract',
  review: 'confirmed',
  allowReply: true,
  locked: false,
  pinned: false,
  evidence: [
    {
      anchorMessageId: '103',
      sentAtMs: Date.parse('2026-12-24T09:07:00+08:00'),
      senderId: 'wxid_member_1',
      sourceFingerprint: 'fp-103'
    }
  ],
  lastEvidenceAtMs: Date.parse('2026-12-24T09:07:00+08:00'),
  revision: 1,
  createdAtMs: Date.parse('2026-12-24T09:10:00+08:00'),
  updatedAtMs: Date.parse('2026-12-24T09:10:00+08:00')
}

function makeOverview(enabled = true): GroupMemoryOverview {
  const effective = resolveEffectiveGroupMemorySettings({
    group: {
      enabled,
      memberModules: buildDefaultMemberModules(),
      groupModules: buildDefaultGroupModules()
    }
  })
  return {
    accountKey: 'wxid_acct_a',
    conversationKey: 'md5-group-a',
    groupName: '产品测试群',
    settings: {
      accountKey: 'wxid_acct_a',
      conversationKey: 'md5-group-a',
      account: {},
      group: { enabled },
      effective
    },
    members: [
      {
        senderId: 'wxid_member_1',
        displayName: '张三',
        groupNickname: '张三',
        avatar: '',
        messageCount: 126,
        activeDays: 18,
        statsFreshness: 'fresh',
        entryCount: enabled ? 1 : 0,
        pendingCount: 0,
        tags: [],
        isFormerMember: false,
        excludeFromAnalysis: false,
        forbidReplyReference: false
      }
    ],
    lastViewedSenderId: 'wxid_member_1',
    groupEntryCount: 0,
    groupPendingCount: 0,
    statsFreshness: 'fresh'
  }
}

function makeDetail(enabled = true): GroupMemorySubjectDetail {
  const ov = makeOverview(enabled)
  return {
    accountKey: ov.accountKey,
    conversationKey: ov.conversationKey,
    subject: { type: 'member', senderId: 'wxid_member_1' },
    member: ov.members[0],
    impression: enabled
      ? {
          summary: '排查问题时，先看复现步骤。',
          sourceEntryIds: ['entry-1'],
          updatedAtMs: baseEntry.updatedAtMs
        }
      : null,
    entries: enabled ? [baseEntry] : [],
    tags: enabled
      ? [
          {
            id: 'tag-1',
            scope: baseEntry.scope,
            name: '先看步骤',
            source: 'auto',
            entryId: 'entry-1',
            locked: false,
            createdAtMs: baseEntry.createdAtMs,
            updatedAtMs: baseEntry.updatedAtMs
          }
        ]
      : [],
    settings: ov.settings
  }
}

function wrap(ui: React.ReactElement): React.ReactElement {
  return (
    <TooltipProvider>
      <ToastProvider>{ui}</ToastProvider>
    </TooltipProvider>
  )
}

describe('GroupMemory UI 组件与入口验收', () => {
  const mockApi = {
    groupMemoryGetOverview: vi.fn(),
    groupMemoryGetSubjectDetail: vi.fn(),
    groupMemoryResolveEvidence: vi.fn(),
    groupMemoryInspectReplyContext: vi.fn(),
    groupMemoryGenerateReplyPreview: vi.fn(),
    groupMemorySaveSettings: vi.fn(),
    groupMemorySetAllowReply: vi.fn(),
    listAIProviders: vi.fn().mockResolvedValue({ success: true, providers: [] }),
    sendPersonalWechatMessage: vi.fn()
  }

  beforeEach(() => {
    vi.clearAllMocks()
    Object.assign(window, { api: { ...(window.api || {}), ...mockApi } })
  })

  it('验收 02：仅普通微信群显示群记忆入口，企业群与私聊不显示；隐藏头像时昵称入口仍可达', () => {
    const onToggle = vi.fn()
    const { rerender } = render(
      wrap(
        <ChatHeader
          contact={standardGroupContact}
          isGroupChat
          loadedCount={10}
          filteredCount={10}
          contentFilter=""
          isAiLoading={false}
          onContentFilterChange={() => undefined}
          onTestSend={() => undefined}
          onOpenAiSettings={() => undefined}
          onToggleGroupMemory={onToggle}
        />
      )
    )
    expect(screen.getByTestId('chat-header-group-memory-btn')).toBeInTheDocument()

    rerender(
      wrap(
        <ChatHeader
          contact={corpGroupContact}
          isGroupChat
          loadedCount={10}
          filteredCount={10}
          contentFilter=""
          isAiLoading={false}
          onContentFilterChange={() => undefined}
          onTestSend={() => undefined}
          onOpenAiSettings={() => undefined}
          onToggleGroupMemory={onToggle}
        />
      )
    )
    expect(screen.queryByTestId('chat-header-group-memory-btn')).not.toBeInTheDocument()

    rerender(
      wrap(
        <ChatHeader
          contact={privateContact}
          isGroupChat={false}
          loadedCount={10}
          filteredCount={10}
          contentFilter=""
          isAiLoading={false}
          onContentFilterChange={() => undefined}
          onTestSend={() => undefined}
          onOpenAiSettings={() => undefined}
          onToggleGroupMemory={onToggle}
        />
      )
    )
    expect(screen.queryByTestId('chat-header-group-memory-btn')).not.toBeInTheDocument()

    // 隐藏头像时点击群成员昵称仍可打开档案
    const onSelectMember = vi.fn()
    const sampleMessage: Message = {
      id: '103',
      from: 'user',
      type: '普通文本',
      datetime: '2026-12-24 09:07:00',
      content: '先给我复现步骤',
      isSender: false,
      senderId: 'wxid_member_1',
      name: '张三',
      createTime: 1798074420
    }
    render(
      wrap(
        <MessageGroup
          group={{
            id: 'g1',
            messages: [sampleMessage],
            isSystem: false,
            isMine: false
          }}
          contact={standardGroupContact}
          isGroupChat
          showAvatar={false}
          onImageClick={() => undefined}
          onSelectGroupMember={onSelectMember}
        />
      )
    )
    fireEvent.click(screen.getByRole('button', { name: '张三' }))
    expect(onSelectMember).toHaveBeenCalledWith('wxid_member_1')
  })

  it('成员目录可进入档案，展开历史查看依据，主界面不含预演与发送操作', async () => {
    mockApi.groupMemoryGetOverview.mockResolvedValue(makeOverview(true))
    mockApi.groupMemoryGetSubjectDetail.mockResolvedValue(makeDetail(true))
    mockApi.groupMemoryResolveEvidence.mockResolvedValue([
      {
        evidence: baseEntry.evidence[0],
        status: 'verified',
        senderName: '张三',
        text: '先给我复现步骤，日志有需要我再找你要。',
        messageRef: 'ref-103'
      }
    ])
    const onLocate = vi.fn().mockResolvedValue(undefined)
    render(
      wrap(
        <GroupMemoryDrawer
          open
          contact={standardGroupContact}
          messages={[]}
          onClose={() => undefined}
          onLocateEvidence={onLocate}
        />
      )
    )

    fireEvent.click(await screen.findByText('张三'))
    expect(await screen.findByTestId('gm-impression-bar')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('gm-history'))
    expect(await screen.findByText('先给我复现步骤，日志有需要我再找你要。')).toBeInTheDocument()

    // 2) 点击定位原文
    fireEvent.click(screen.getByTestId('gm-locate-entry-1'))
    expect(onLocate).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationKey: 'md5-group-a',
        anchorMessageId: '103'
      })
    )

    expect(screen.queryByText(/预演|允许回复参考/)).not.toBeInTheDocument()
    expect(mockApi.groupMemoryGenerateReplyPreview).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /发送到/ })).not.toBeInTheDocument()
    expect(mockApi.sendPersonalWechatMessage).not.toHaveBeenCalled()
  })

  it('查看结果跳转与并发保护：空状态无重复提炼按钮，navigationRequest 锁定目标成员不被慢 overview 重置回首项', async () => {
    const baseOv = makeOverview(true)
    const multiMemberOverview: GroupMemoryOverview = {
      ...baseOv,
      members: [
        {
          senderId: 'wxid_top_empty',
          displayName: '张三',
          groupNickname: '张三',
          avatar: '',
          messageCount: 1200,
          activeDays: null,
          statsFreshness: 'fresh',
          entryCount: 0,
          pendingCount: 0,
          tags: [],
          isFormerMember: false,
          excludeFromAnalysis: false,
          forbidReplyReference: false
        },
        {
          senderId: 'wxid_refined_member',
          displayName: '李四',
          groupNickname: '李四',
          avatar: '',
          messageCount: 60,
          activeDays: null,
          statsFreshness: 'fresh',
          entryCount: 2,
          pendingCount: 2,
          tags: [],
          isFormerMember: false,
          excludeFromAnalysis: false,
          forbidReplyReference: false
        }
      ],
      lastViewedSenderId: 'wxid_top_empty'
    }

    const pendingEntry: GroupMemoryEntry = {
      ...baseEntry,
      id: 'entry-pending-b1',
      scope: {
        accountKey: 'wxid_acct_a',
        conversationKey: 'md5-group-a',
        subject: { type: 'member', senderId: 'wxid_refined_member' }
      },
      review: 'pending',
      allowReply: false,
      summary: '习惯使用 M4 MacBook Air 进行日常开发。'
    }

    // 模拟 getOverview 比 getSubjectDetail 慢返回，验证序号隔离与目标成员锁定
    mockApi.groupMemoryGetOverview.mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve(multiMemberOverview), 40)
        })
    )
    mockApi.groupMemoryGetSubjectDetail.mockImplementation(
      async (req: { subject: { type: string; senderId?: string } }) => {
        if (req.subject.type === 'member' && req.subject.senderId === 'wxid_refined_member') {
          return {
            accountKey: 'wxid_acct_a',
            conversationKey: 'md5-group-a',
            subject: { type: 'member', senderId: 'wxid_refined_member' },
            member: multiMemberOverview.members[1],
            impression: null,
            entries: [pendingEntry],
            tags: [],
            settings: multiMemberOverview.settings
          } satisfies GroupMemorySubjectDetail
        }
        return {
          accountKey: 'wxid_acct_a',
          conversationKey: 'md5-group-a',
          subject: { type: 'member', senderId: 'wxid_top_empty' },
          member: multiMemberOverview.members[0],
          impression: null,
          entries: [],
          tags: [],
          settings: multiMemberOverview.settings
        } satisfies GroupMemorySubjectDetail
      }
    )

    const { rerender } = render(
      wrap(
        <GroupMemoryDrawer
          open
          contact={standardGroupContact}
          messages={[]}
          onClose={() => undefined}
          onLocateEvidence={vi.fn()}
        />
      )
    )

    // 加载期间不得误闪「已关闭」横幅
    expect(screen.queryByText(/自动分析与回复读取已关闭/)).not.toBeInTheDocument()

    // 初始落在首项空档案成员：全屏只能存在唯一一个「提炼记忆」按钮，绝不双按钮重复
    fireEvent.click(await screen.findByText('张三'))
    expect(await screen.findByTestId('gm-empty-never-refined')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /提炼记忆/ })).toHaveLength(1)

    // 模拟在后台任务中心点击「查看结果」跳转到李四（wxid_refined_member）
    rerender(
      wrap(
        <GroupMemoryDrawer
          open
          contact={standardGroupContact}
          messages={[]}
          initialSenderId="wxid_refined_member"
          navigationRequest={{
            seq: 1,
            fromTask: true,
            tab: 'member',
            senderId: 'wxid_refined_member'
          }}
          onClose={() => undefined}
          onLocateEvidence={vi.fn()}
        />
      )
    )

    // 立即切换到李四并渲染待确认记忆条目，不被慢返回的 overview 重置回张三
    expect(
      await screen.findByText('习惯使用 M4 MacBook Air 进行日常开发。')
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '李四' })).toBeInTheDocument()
    expect(screen.getByTestId('gm-review-filter-bar')).toHaveTextContent('待确认 1')
  })
})
