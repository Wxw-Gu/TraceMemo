import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  buildModuleLabelMap,
  type GroupMemoryBackgroundTask,
  type GroupMemoryEntry,
  type GroupMemoryKind,
  type GroupMemoryOverview,
  type GroupMemorySubject,
  type GroupMemorySubjectDetail,
  type GroupMemoryTag
} from '../../../../shared/group-memory'
import type { Contact, Message } from '../../../../shared/types'
import {
  Button,
  Checkbox,
  IconButton,
  Progress,
  Tabs,
  TabsList,
  TabsTrigger,
  useToast
} from '../../components/ui'
import { CloseIcon } from '../../components/chat/icons'
import { EntryEditorDialog, GroupMemorySettingsDialog, TagEditorDialog } from './GroupMemoryDialogs'
import { GroupMemoryRefineDialog } from './GroupMemoryRefineDialog'
import { TaskDiagnosticsPanel, isTaskActiveStatus } from './GroupMemoryTaskCenter'
import { BookMemoryIcon, LockIcon, PlusIcon, SettingsGearIcon, SparkleIcon } from './icons'
import { MemoryEntryCard, type LocateEvidencePayload } from './MemoryEntryCard'
import { Directory, ProfileView, People } from './ProfileView'

type ReviewFilterMode = 'all' | 'confirmed' | 'pending' | 'conflict'

export interface GroupMemoryDrawerProps {
  open: boolean
  contact: Contact
  messages: Message[]
  initialSenderId?: string | null
  initialTab?: 'member' | 'group'
  navigationRequest?: {
    seq: number
    fromTask?: boolean
    tab: 'member' | 'group'
    senderId?: string | null
  } | null
  onClose: () => void
  onLocateEvidence: (payload: LocateEvidencePayload) => Promise<void>
}

export function GroupMemoryDrawer({
  open,
  contact,
  messages,
  initialSenderId,
  initialTab = 'member',
  navigationRequest,
  onClose,
  onLocateEvidence
}: GroupMemoryDrawerProps): React.ReactElement | null {
  const { toast } = useToast()
  const [activeTab, setActiveTab] = useState<'member' | 'group'>(initialTab)
  const [overview, setOverview] = useState<GroupMemoryOverview | null>(null)
  const [selectedSenderId, setSelectedSenderId] = useState<string | null>(null)
  const [loadedDetail, setDetail] = useState<GroupMemorySubjectDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [expandedEntryId, setExpandedEntryId] = useState<string | null>(null)
  const [reviewFilter, setReviewFilter] = useState<ReviewFilterMode>('all')
  const [selectedPendingIds, setSelectedPendingIds] = useState<string[]>([])
  const [manualOnlyBypass, setManualOnlyBypass] = useState(false)
  const [groupTasks, setGroupTasks] = useState<GroupMemoryBackgroundTask[]>([])
  const [showInlineDiag, setShowInlineDiag] = useState(false)

  // 弹窗状态
  const [directory, setDirectory] = useState(!initialSenderId)
  const [historyOverride, setHistory] = useState<boolean>()
  const [sourceIds, setSourceIds] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [pageSize, setPageSize] = useState(20)
  const people = useMemo(() => {
    const map = new Map<string, { displayName: string; avatar?: string }>()
    for (const m of overview?.members ?? []) map.set(m.senderId, m)
    for (const msg of messages) {
      if (!msg.senderId || !msg.img) continue
      const old = map.get(msg.senderId)
      map.set(msg.senderId, {
        displayName: old?.displayName || msg.name || '群友',
        avatar: msg.img
      })
    }
    return map
  }, [messages, overview])
  const selectMember = (id: string) => {
    pinnedSenderIdRef.current = id
    setSelectedSenderId(id)
    setDirectory(false)
    setActiveTab('member')
    setSelectedPendingIds([])
    setReviewFilter('all')
    setHistory(false)
  }
  useEffect(() => {
    setHistory(undefined)
    setSourceIds([])
    setQuery('')
    setPageSize(20)
    setReviewFilter('all')
    setSelectedPendingIds([])
    const body = drawerRef.current?.querySelector('.gm-drawer-body')
    if (body) body.scrollTop = 0
  }, [contact.md5, selectedSenderId, activeTab, navigationRequest?.seq, directory])

  const [settingsOpen, setSettingsOpen] = useState(false)
  const [extractOpen, setExtractOpen] = useState(false)
  const [focusedTaskForDialog, setFocusedTaskForDialog] =
    useState<GroupMemoryBackgroundTask | null>(null)
  const [editingEntry, setEditingEntry] = useState<GroupMemoryEntry | null | undefined>(undefined)
  const [editingTag, setEditingTag] = useState<GroupMemoryTag | null | undefined>(undefined)

  // overview 与 detail 必须使用各自的请求序号，共用同一序号会导致并发刷新互相丢弃响应。
  const overviewSeqRef = useRef(0)
  const detailSeqRef = useRef(0)
  const pinnedSenderIdRef = useRef<string | null>(initialSenderId ?? null)
  const drawerRef = useRef<HTMLElement>(null)

  const anyDialogOpen =
    settingsOpen || extractOpen || editingEntry !== undefined || editingTag !== undefined

  useEffect(() => {
    const targetSender = navigationRequest?.senderId ?? initialSenderId ?? null
    pinnedSenderIdRef.current = targetSender
    setGroupTasks([])
    setDirectory(!targetSender)
    setOverview(null)
    setSelectedSenderId(targetSender)
    setDetail(null)
    setExpandedEntryId(null)
    setReviewFilter('all')
    setSelectedPendingIds([])
    setManualOnlyBypass(false)
    setShowInlineDiag(false)
    setError(null)
    setActiveTab(navigationRequest?.tab ?? initialTab)
  }, [contact.md5])

  useEffect(() => {
    if (initialSenderId) {
      setDirectory(false)
      pinnedSenderIdRef.current = initialSenderId
      setSelectedSenderId(initialSenderId)
      setActiveTab('member')
      setReviewFilter('all')
      setSelectedPendingIds([])
    }
  }, [initialSenderId])

  useEffect(() => {
    if (!navigationRequest) return
    setDetail(null)
    setDirectory(false)
    setActiveTab(navigationRequest.tab)
    setReviewFilter('all')
    setSelectedPendingIds([])
    setShowInlineDiag(false)
    setExtractOpen(false)
    if (navigationRequest.tab === 'member' && navigationRequest.senderId) {
      pinnedSenderIdRef.current = navigationRequest.senderId
      setSelectedSenderId(navigationRequest.senderId)
    }
  }, [navigationRequest?.seq])

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab)
    }
  }, [initialTab])

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (
        event.key === 'Escape' &&
        !anyDialogOpen &&
        !event.defaultPrevented &&
        !document.querySelector('[role="dialog"][data-state="open"]')
      ) {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [open, anyDialogOpen, onClose])

  const loadTasks = useCallback(async (): Promise<void> => {
    if (!window.api.groupMemoryListBackgroundTasks) return
    try {
      const list = await window.api.groupMemoryListBackgroundTasks(contact.md5)
      setGroupTasks(list)
    } catch {
      // 忽略异常
    }
  }, [contact.md5])

  const loadOverview = useCallback(async (): Promise<GroupMemoryOverview | null> => {
    const seq = ++overviewSeqRef.current
    setLoading(true)
    setError(null)
    try {
      const data = await window.api.groupMemoryGetOverview(contact.md5)
      if (seq !== overviewSeqRef.current) return null
      setOverview(data)
      setSelectedSenderId((current) => {
        // 显式指定的目标成员（如任务中心「查看结果」或点击聊天头像）绝不能被回退覆盖成列表首项。
        if (current && current === pinnedSenderIdRef.current) return current
        if (current && data.members.some((m) => m.senderId === current)) return current
        if (pinnedSenderIdRef.current) return pinnedSenderIdRef.current
        if (
          data.lastViewedSenderId &&
          data.members.some((m) => m.senderId === data.lastViewedSenderId)
        ) {
          return data.lastViewedSenderId
        }
        return data.members[0]?.senderId ?? null
      })
      return data
    } catch (err) {
      if (seq === overviewSeqRef.current) {
        setError(err instanceof Error ? err.message : '加载群记忆失败')
      }
      return null
    } finally {
      if (seq === overviewSeqRef.current) setLoading(false)
    }
  }, [contact.md5])

  useEffect(() => {
    if (!open) return
    void loadOverview()
    void loadTasks()
  }, [open, loadOverview, loadTasks])

  const currentSubject: GroupMemorySubject | null = useMemo(() => {
    if (activeTab === 'group') return { type: 'group' }
    if (directory || !selectedSenderId) return null
    return { type: 'member', senderId: selectedSenderId }
  }, [activeTab, selectedSenderId, directory])

  const detail =
    loadedDetail?.conversationKey === contact.md5 &&
    (currentSubject?.type === 'group'
      ? loadedDetail.subject.type === 'group'
      : loadedDetail.subject.type === 'member' &&
        loadedDetail.subject.senderId === selectedSenderId)
      ? loadedDetail
      : null

  const loadDetail = useCallback(
    async (subject: GroupMemorySubject | null, preserveExpanded = false): Promise<void> => {
      if (!subject) {
        setDetail(null)
        return
      }
      const seq = ++detailSeqRef.current
      try {
        const next = await window.api.groupMemoryGetSubjectDetail({
          conversationKey: contact.md5,
          subject
        })
        if (seq !== detailSeqRef.current) return
        setDetail(next)
        if (!preserveExpanded) {
          setExpandedEntryId(next.entries[0]?.id ?? null)
        }
      } catch (err) {
        if (seq === detailSeqRef.current) {
          setError(err instanceof Error ? err.message : '读取档案失败')
        }
      }
    },
    [contact.md5]
  )

  // 不等待整群统计 overview 返回，只要目标 subject 明确即刻并行读取 SQLite 记忆条目。
  useEffect(() => {
    if (!open) return
    void loadDetail(currentSubject)
  }, [open, activeTab, currentSubject, navigationRequest?.seq, loadDetail])

  const history = historyOverride ?? Boolean(
    navigationRequest?.fromTask && detail && detail.subject.type === navigationRequest.tab &&
    (detail.subject.type === 'group' || detail.subject.senderId === navigationRequest.senderId) &&
    detail.entries.length && (detail.entries.length <= 20 || !detail.profile?.cards.length)
  )

  const refreshAll = useCallback(
    async (preserveExpanded = true, overrideSubject?: GroupMemorySubject | null): Promise<void> => {
      const targetSub = overrideSubject === undefined ? currentSubject : overrideSubject
      await Promise.all([
        loadOverview(),
        targetSub ? loadDetail(targetSub, preserveExpanded) : Promise.resolve(),
        loadTasks()
      ])
    },
    [loadOverview, loadDetail, loadTasks, activeTab, currentSubject]
  )

  // 实时订阅后台批次写入与任务状态变更：每成功写入一批记忆，立即刷新页面展示！
  useEffect(() => {
    if (!open) return
    const unsubs: Array<() => void> = []
    if (window.api.onGroupMemoryDataChanged) {
      unsubs.push(
        window.api.onGroupMemoryDataChanged((evt) => {
          if (evt.conversationKey === contact.md5) {
            void refreshAll(true)
          }
        })
      )
    }
    if (window.api.onGroupMemoryTaskUpdated) {
      unsubs.push(
        window.api.onGroupMemoryTaskUpdated((updated) => {
          if (updated.conversationKey !== contact.md5) return
          setGroupTasks((prev) => {
            const idx = prev.findIndex((t) => t.taskId === updated.taskId)
            if (idx < 0) return [updated, ...prev]
            const copy = [...prev]
            copy[idx] = updated
            return copy
          })
        })
      )
    }
    return () => {
      for (const fn of unsubs) fn()
    }
  }, [open, contact.md5, refreshAll])

  const activeMember = useMemo(() => {
    const overviewHit = overview?.members.find((m) => m.senderId === selectedSenderId)
    const detailHit =
      detail?.member && detail.member.senderId === selectedSenderId ? detail.member : undefined
    if (overviewHit || detailHit) {
      const msgName = selectedSenderId
        ? messages.find((m) => m.senderId === selectedSenderId && (m.name || m.from))
        : undefined
      const base = overviewHit ?? detailHit!
      const betterName =
        base.displayName && !base.displayName.startsWith('群成员')
          ? base.displayName
          : msgName?.name || msgName?.from || detailHit?.displayName || base.displayName
      return {
        ...base,
        displayName: betterName,
        avatar: base.avatar || msgName?.img || detailHit?.avatar || '',
        messageCount: overviewHit?.messageCount ?? detailHit?.messageCount ?? null,
        activeDays: detailHit?.activeDays ?? overviewHit?.activeDays ?? null,
        entryCount: detail ? detail.entries.length : base.entryCount
      }
    }
    if (!selectedSenderId) return null
    const fromMsg = messages.find((m) => m.senderId === selectedSenderId)
    return {
      senderId: selectedSenderId,
      displayName: fromMsg?.name || fromMsg?.from || `群成员 (${selectedSenderId.slice(0, 8)})`,
      groupNickname: '',
      avatar: fromMsg?.img || '',
      messageCount: null,
      activeDays: null,
      statsFreshness: 'unknown' as const,
      entryCount: detail?.entries.length ?? 0,
      pendingCount: 0,
      tags: detail?.tags ?? [],
      isFormerMember: false,
      excludeFromAnalysis: false,
      forbidReplyReference: false
    }
  }, [detail, overview?.members, selectedSenderId, messages])

  // 匹配当前视图关联的最近后台任务（支持单成员、本群或全群综合任务）
  const relevantTask = useMemo(() => {
    if (!currentSubject) return null
    return (
      groupTasks.find((t) => {
        if (t.scopeMode === 'comprehensive') return true
        if (currentSubject.type === 'group') return t.scopeMode === 'group'
        return (
          t.scopeMode === 'member' &&
          t.subject.type === 'member' &&
          t.subject.senderId === currentSubject.senderId
        )
      }) ?? null
    )
  }, [groupTasks, currentSubject])

  const moduleLabels = useMemo(() => {
    const effective = detail?.settings.effective || overview?.settings.effective
    if (!effective) return new Map<string, string>()
    return buildModuleLabelMap(effective.memberModules, effective.groupModules)
  }, [detail?.settings.effective, overview?.settings.effective])

  const entries = detail?.entries ?? []
  const confirmedEntries = useMemo(
    () => entries.filter((item) => item.review === 'confirmed'),
    [entries]
  )
  const pendingOnlyEntries = useMemo(
    () => entries.filter((item) => item.review === 'pending'),
    [entries]
  )
  const conflictEntries = useMemo(
    () => entries.filter((item) => item.review === 'conflict'),
    [entries]
  )
  const filteredEntries = useMemo(() => {
    if (reviewFilter === 'confirmed') return confirmedEntries
    if (reviewFilter === 'pending') return pendingOnlyEntries
    if (reviewFilter === 'conflict') return conflictEntries
    return entries
  }, [entries, confirmedEntries, pendingOnlyEntries, conflictEntries, reviewFilter])

  const visibleEntries = filteredEntries.filter(
    (e) =>
      (!sourceIds.length || sourceIds.includes(e.id)) &&
      (e.summary + ' ' + (e.suggestedTag || '')).toLowerCase().includes(query.trim().toLowerCase())
  )
  const actionablePendingEntries = visibleEntries.filter((e) => e.review === 'pending')
  const isEnabled = Boolean(overview?.settings.effective.enabled)
  const showOnboarding = Boolean(
    overview &&
    !isEnabled &&
    !manualOnlyBypass &&
    overview.groupEntryCount === 0 &&
    entries.length === 0 &&
    groupTasks.length === 0
  )

  const openRefineModal = (taskToFocus?: GroupMemoryBackgroundTask | null): void => {
    setFocusedTaskForDialog(taskToFocus ?? null)
    setExtractOpen(true)
  }

  const jumpToEntry = (entryId: string): void => {
    setReviewFilter('all')
    setHistory(true)
    setQuery('')
    setPageSize(20)
    setSourceIds([entryId])
    setExpandedEntryId(entryId)
    window.requestAnimationFrame(() => {
      document.getElementById(`group-memory-entry-${entryId}`)?.scrollIntoView({ block: 'nearest' })
    })
  }

  const handleConfirm = async (entry: GroupMemoryEntry): Promise<void> => {
    await window.api.groupMemoryConfirmEntry({
      conversationKey: contact.md5,
      entryId: entry.id,
      expectedRevision: entry.revision
    })
    setSelectedPendingIds((prev) => prev.filter((id) => id !== entry.id))
    toast({ description: '已确认记忆' })
    await refreshAll(true)
  }

  const handleBatchConfirm = async (): Promise<void> => {
    const targetIds =
      selectedPendingIds.length > 0
        ? selectedPendingIds.filter((id) => actionablePendingEntries.some((e) => e.id === id))
        : actionablePendingEntries.map((e) => e.id)
    if (targetIds.length === 0 || !window.api.groupMemoryConfirmEntriesBatch) return
    const confirmed = await window.api.groupMemoryConfirmEntriesBatch({
      conversationKey: contact.md5,
      entryIds: targetIds
    })
    setSelectedPendingIds([])
    toast({ description: `已批量确认 ${confirmed.length} 条记忆` })
    await refreshAll(true)
  }

  const handleToggleLock = async (entry: GroupMemoryEntry): Promise<void> => {
    await window.api.groupMemoryUpdateEntry({
      conversationKey: contact.md5,
      entryId: entry.id,
      expectedRevision: entry.revision,
      locked: !entry.locked
    })
    toast({ description: !entry.locked ? '已锁定，自动提取不会覆盖' : '已解除锁定' })
    await refreshAll(true)
  }

  const handleTogglePin = async (entry: GroupMemoryEntry): Promise<void> => {
    await window.api.groupMemoryUpdateEntry({
      conversationKey: contact.md5,
      entryId: entry.id,
      expectedRevision: entry.revision,
      pinned: !entry.pinned
    })
    await refreshAll(true)
  }

  const handleForget = async (
    entry: GroupMemoryEntry,
    reason: 'forgotten' | 'ignored'
  ): Promise<void> => {
    await window.api.groupMemoryForgetEntry({
      conversationKey: contact.md5,
      entryId: entry.id,
      expectedRevision: entry.revision,
      reason
    })
    if (expandedEntryId === entry.id) setExpandedEntryId(null)
    setSelectedPendingIds((prev) => prev.filter((id) => id !== entry.id))
    toast({ description: reason === 'ignored' ? '已忽略该建议' : '已忘记该记忆' })
    await refreshAll(false)
  }

  const handleResolveConflict = async (
    entry: GroupMemoryEntry,
    action: 'replace_old' | 'keep_old' | 'limit_time',
    expiresAtMs?: number
  ): Promise<void> => {
    await window.api.groupMemoryResolveConflict({
      conversationKey: contact.md5,
      resolution: {
        entryId: entry.id,
        action,
        expectedRevision: entry.revision,
        ...(expiresAtMs ? { expiresAtMs } : {})
      }
    })
    toast({ description: '已处理冲突' })
    await refreshAll(false)
  }

  const handleSetExpiryDate = async (
    entry: GroupMemoryEntry,
    expiresAtMs: number
  ): Promise<void> => {
    await window.api.groupMemoryUpdateEntry({
      conversationKey: contact.md5,
      entryId: entry.id,
      expectedRevision: entry.revision,
      expiresAtMs,
      needsExpiryDate: false
    })
    toast({ description: '已补充截止日期' })
    await refreshAll(true)
  }

  const handleSaveEntry = async (payload: {
    summary: string
    kind: GroupMemoryKind
    expiresAtMs?: number | null
    pinned?: boolean
  }): Promise<void> => {
    if (editingEntry) {
      await window.api.groupMemoryUpdateEntry({
        conversationKey: contact.md5,
        entryId: editingEntry.id,
        expectedRevision: editingEntry.revision,
        summary: payload.summary,
        kind: payload.kind,
        expiresAtMs: payload.expiresAtMs,
        pinned: payload.pinned
      })
      toast({ description: '记忆已更新并锁定' })
    } else if (currentSubject) {
      const created = await window.api.groupMemoryCreateManualEntry({
        conversationKey: contact.md5,
        subject: currentSubject,
        kind: payload.kind,
        summary: payload.summary,
        expiresAtMs: payload.expiresAtMs ?? undefined,
        pinned: payload.pinned
      })
      setExpandedEntryId(created.id)
      toast({ description: '已添加手动记录，仅本机展示' })
    }
    await refreshAll(true)
  }

  const handleSaveTag = async (name: string, tagId?: string): Promise<void> => {
    if (!currentSubject || currentSubject.type !== 'member') return
    await window.api.groupMemoryUpsertTag({
      conversationKey: contact.md5,
      subject: currentSubject,
      tagId,
      name
    })
    toast({ description: '标签已保存，仅在本群显示' })
    await refreshAll(true)
  }

  const handleDeleteTag = async (tagId: string): Promise<void> => {
    await window.api.groupMemoryDeleteTag({
      conversationKey: contact.md5,
      tagId
    })
    toast({ description: '已移除标签，相关记忆原文保持不变' })
    await refreshAll(true)
  }

  if (!open) return null

  const groupName = contact.m_nsNickName || contact.m_nsUsrName || '当前群聊'
  const subjectLabel =
    activeTab === 'group'
      ? `${groupName} · 本群记忆`
      : `${activeMember?.displayName || '群成员'} · ${groupName}`

  const isTaskRunningOrPrechecking = relevantTask ? isTaskActiveStatus(relevantTask.status) : false

  return (
    <People.Provider value={people}>
      <aside
        ref={drawerRef}
        className="gm-drawer"
        aria-label="群记忆"
        data-testid="group-memory-drawer"
      >
        <div className="gm-drawer-head">
          <div className="gm-drawer-title">
            <BookMemoryIcon size={18} className="gm-brand-icon" />
            <h2>群记忆</h2>
            <span className="gm-scope-badge">
              <LockIcon size={11} />
              仅本群
            </span>
          </div>
          <div className="gm-drawer-head-actions">
            <IconButton
              label="群记忆设置"
              variant="ghost"
              className="h-8 w-8"
              data-testid="gm-open-settings-btn"
              onClick={() => setSettingsOpen(true)}
            >
              <SettingsGearIcon size={16} />
            </IconButton>
            <IconButton
              label="关闭群记忆"
              variant="ghost"
              className="h-8 w-8"
              data-testid="gm-close-drawer-btn"
              onClick={onClose}
            >
              <CloseIcon />
            </IconButton>
          </div>
        </div>

        <Tabs
          value={activeTab}
          onValueChange={(value) => {
            setDirectory(value === 'member')
            setActiveTab(value as 'member' | 'group')
            setReviewFilter('all')
            setSelectedPendingIds([])
            setShowInlineDiag(false)
          }}
          className="gm-tabs-root"
        >
          <TabsList className="gm-tabs-list">
            <TabsTrigger value="member">成员档案</TabsTrigger>
            <TabsTrigger value="group">本群记忆</TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="gm-drawer-body">
          {loading && !overview ? <p className="gm-muted-text">正在读取群友资料…</p> : null}
          {error ? <p className="gm-error-text">{error}</p> : null}

          {showOnboarding ? (
            <div className="gm-onboarding" data-testid="gm-onboarding">
              <BookMemoryIcon size={36} className="gm-brand-icon" />
              <h3>为「{groupName}」开启群记忆</h3>
              <p>认识群友，记住重要的事，看看群里常说的梗从哪来。</p>
              <div className="gm-onboarding-card">
                <div>
                  <strong>数据去向与边界</strong>
                  <small>
                    本机独立存储，仅限当前群；打开抽屉、切成员、滚动与搜索不会触发任何大模型。
                  </small>
                </div>
                <div>
                  <strong>首轮默认范围</strong>
                  <small>近 30 天 · 沟通偏好 / 技能与设备 / 兴趣话题 / 近期约定 · 标准深度</small>
                </div>
              </div>
              <div className="gm-onboarding-actions">
                <Button
                  variant="default"
                  data-testid="gm-enable-group-btn"
                  onClick={async () => {
                    await window.api.groupMemorySaveSettings({
                      scopeType: 'group',
                      conversationKey: contact.md5,
                      patch: { enabled: true }
                    })
                    toast({ description: '已为当前群开启群记忆' })
                    await refreshAll(false)
                  }}
                >
                  开启本群分析
                </Button>
                <Button variant="outline" onClick={() => setManualOnlyBypass(true)}>
                  仅做本机手动备注
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setSettingsOpen(true)}>
                  自定义范围与模型
                </Button>
              </div>
            </div>
          ) : activeTab === 'member' && directory ? (
            <Directory
              conversationKey={contact.md5}
              members={overview?.members ?? []}
              select={selectMember}
              favorite={async (m) => {
                await window.api.groupMemoryProfile({
                  action: 'favorite',
                  conversationKey: contact.md5,
                  subject: { type: 'member', senderId: m.senderId },
                  enabled: !m.profile?.favorite
                })
                await loadOverview()
              }}
            />
          ) : (
            <>
              {overview && !isEnabled && (
                <button className="gp-link" onClick={() => setSettingsOpen(true)}>
                  已暂停提炼 · 打开设置
                </button>
              )}
              {detail && (
                <ProfileView
                  key={activeTab + (selectedSenderId ?? '')}
                  detail={detail}
                  members={overview?.members}
                  member={activeMember}
                  groupName={groupName}
                  select={selectMember}
                  back={() => setDirectory(true)}
                  editTag={setEditingTag}
                  show={(ids) => {
                    if (ids.length) {
                      jumpToEntry(ids[0])
                      setSourceIds(ids)
                    }
                  }}
                  refresh={() => refreshAll(true)}
                />
              )}
              {relevantTask?.status === 'ready' && relevantTask.preflight ? (
                <div className="gm-inline-task-banner" data-testid="gm-inline-ready-banner">
                  <strong>已选出 {relevantTask.preflight.selectedForAiCount} 条消息</strong>
                  <Button size="sm" variant="outline" onClick={() => openRefineModal(relevantTask)}>
                    查看预检计划
                  </Button>
                </div>
              ) : null}
              {/* 状态 2 & 3：正在预检 / 正在后台连续提炼的实时状态横幅 */}
              {relevantTask && relevantTask.status === 'prechecking' ? (
                <div className="gm-inline-task-banner" data-testid="gm-inline-prechecking-banner">
                  <div className="gm-preflight-row">
                    <strong>正在分析历史聊天记录…</strong>
                    <span>
                      {relevantTask.percent !== null ? `进度 ${relevantTask.percent}%` : '扫描中'}
                    </span>
                  </div>
                  <p className="gm-muted-text">
                    已扫描 {(relevantTask.preflightProgress?.scannedMessages ?? 0).toLocaleString()}{' '}
                    条消息 · {relevantTask.currentPhaseLabel}
                  </p>
                  {relevantTask.percent !== null ? (
                    <Progress value={Math.max(4, relevantTask.percent)} />
                  ) : (
                    <div className="gm-indeterminate-bar" />
                  )}
                  <div className="gm-inline-task-actions">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openRefineModal(relevantTask)}
                    >
                      查看任务
                    </Button>
                  </div>
                </div>
              ) : null}

              {relevantTask &&
              (relevantTask.status === 'queued' ||
                relevantTask.status === 'running' ||
                relevantTask.status === 'merging') ? (
                <div className="gm-inline-task-banner" data-testid="gm-inline-running-banner">
                  <div className="gm-preflight-row">
                    <strong>AI 正在提炼长期记忆…</strong>
                    <span>已完成 {relevantTask.percent ?? 0}%</span>
                  </div>
                  <p className="gm-muted-text">
                    批次 {relevantTask.processedBatches}/{relevantTask.totalBatches} · 已生成{' '}
                    {relevantTask.pendingReviewCount} 条候选记忆
                  </p>
                  <Progress value={Math.max(4, relevantTask.percent ?? 5)} />
                  <div className="gm-inline-task-actions">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openRefineModal(relevantTask)}
                    >
                      查看任务
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        void window.api.groupMemoryPauseBackgroundTask(relevantTask.taskId)
                      }}
                    >
                      暂停
                    </Button>
                  </div>
                </div>
              ) : null}

              {/* 状态 6：提炼失败、异常熔断或预算暂停横幅（绝不假装正常完成或留白） */}
              {relevantTask &&
              !isTaskRunningOrPrechecking &&
              (relevantTask.status === 'failed' ||
                relevantTask.status === 'partial' ||
                relevantTask.status === 'budget_exhausted' ||
                relevantTask.status === 'interrupted') ? (
                <div
                  className="gm-inline-task-banner is-error"
                  data-testid="gm-inline-failed-banner"
                >
                  <strong>
                    {relevantTask.status === 'budget_exhausted'
                      ? '任务已达设定预算上限并暂停'
                      : relevantTask.status === 'interrupted'
                        ? relevantTask.canResume
                          ? '上次提炼任务中断，可从断点继续'
                          : '上次预检未完成，请重新预检'
                        : '提炼遇到异常，已自动暂停保护'}
                  </strong>
                  <p className="gm-warning-text">
                    {relevantTask.status === 'interrupted' && !relevantTask.canResume
                      ? '未完成的预检没有可恢复的批次。'
                      : relevantTask.error || relevantTask.currentPhaseLabel}
                  </p>
                  {showInlineDiag ? (
                    <TaskDiagnosticsPanel diagnostics={relevantTask.diagnostics} />
                  ) : null}
                  <div className="gm-inline-task-actions">
                    {relevantTask.canRetryFailed ? (
                      <Button
                        size="sm"
                        variant="default"
                        onClick={async () => {
                          await window.api.groupMemoryResumeBackgroundTask({
                            taskId: relevantTask.taskId,
                            retryFailedOnly: true
                          })
                        }}
                      >
                        重试失败批次 ({relevantTask.failedBatchCount})
                      </Button>
                    ) : relevantTask.canResume ? (
                      <Button
                        size="sm"
                        variant="default"
                        onClick={async () => {
                          await window.api.groupMemoryResumeBackgroundTask({
                            taskId: relevantTask.taskId,
                            ...(relevantTask.status === 'budget_exhausted'
                              ? { additionalAiCalls: 50 }
                              : {})
                          })
                        }}
                      >
                        {relevantTask.status === 'budget_exhausted' ? '追加预算继续' : '从断点继续'}
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setShowInlineDiag((v) => !v)}
                    >
                      {showInlineDiag ? '收起详情' : '查看诊断'}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => openRefineModal(null)}>
                      重新配置提炼
                    </Button>
                  </div>
                </div>
              ) : null}

              {/* 仅在已有档案或任务运行中显示栏内提炼按钮，空状态只保留下方主引导按钮避免双按钮重复。 */}
              <div className="gm-section-controls">
                {entries.length > 0 && (
                  <button
                    className="gp-link"
                    data-testid="gm-history"
                    onClick={() => {
                      setHistory(!history)
                      setSourceIds([])
                      setQuery('')
                      setPageSize(20)
                      setReviewFilter('all')
                    }}
                  >
                    {history ? '收起历史' : activeTab === 'group' ? '更多历史记忆' : '查看更多记忆'}
                  </button>
                )}
                <span className="gm-spacer" />
                {entries.length > 0 || isTaskRunningOrPrechecking ? (
                  activeTab === 'member' && activeMember ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!isEnabled}
                      data-testid="gm-member-refine-btn"
                      onClick={() =>
                        openRefineModal(isTaskRunningOrPrechecking ? relevantTask : null)
                      }
                    >
                      <SparkleIcon size={13} />
                      {isTaskRunningOrPrechecking ? '查看进度' : '提炼记忆'}
                    </Button>
                  ) : activeTab === 'group' ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!isEnabled}
                      data-testid="gm-group-refine-btn"
                      onClick={() =>
                        openRefineModal(isTaskRunningOrPrechecking ? relevantTask : null)
                      }
                    >
                      <SparkleIcon size={13} />
                      {isTaskRunningOrPrechecking ? '查看进度' : '提炼本群记忆'}
                    </Button>
                  ) : null
                ) : null}
                {entries.length > 0 ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="gm-add-manual-btn"
                    onClick={() => setEditingEntry(null)}
                  >
                    <PlusIcon size={14} />
                    添加
                  </Button>
                ) : null}
              </div>

              {!history && conflictEntries.length > 0 && (
                <button
                  className="gp-link"
                  onClick={() => {
                    setReviewFilter('conflict')
                    setHistory(true)
                    setSourceIds([])
                  }}
                >
                  有 {conflictEntries.length} 条说法需要核对 ›
                </button>
              )}
              {history && entries.length > 0 && (
                <>
                  {sourceIds.length > 0 && (
                    <button className="gp-link" onClick={() => setSourceIds([])}>
                      正在查看依据 · 返回全部记忆
                    </button>
                  )}
                  <input
                    className="gm-select"
                    value={query}
                    placeholder="搜索记忆内容或标签"
                    onChange={(e) => {
                      setQuery(e.target.value)
                      setPageSize(20)
                    }}
                  />
                </>
              )}
              {(history || entries.length === 0) && (
                <>
                  {/* 状态 4：四态筛选入口（全部 / 已确认 / 待确认 / 冲突）与批量确认操作条 */}
                  {entries.length > 0 ? (
                    <div className="gm-filter-bar" data-testid="gm-review-filter-bar">
                      <div className="gm-filter-tabs" role="tablist" aria-label="记忆状态筛选">
                        <button
                          type="button"
                          className={`gm-filter-pill${reviewFilter === 'all' ? ' is-active' : ''}`}
                          onClick={() => setReviewFilter('all')}
                        >
                          全部 {entries.length}
                        </button>
                        <button
                          type="button"
                          className={`gm-filter-pill${reviewFilter === 'confirmed' ? ' is-active' : ''}`}
                          onClick={() => setReviewFilter('confirmed')}
                        >
                          已确认 {confirmedEntries.length}
                        </button>
                        <button
                          type="button"
                          className={`gm-filter-pill${reviewFilter === 'pending' ? ' is-active' : ''}`}
                          onClick={() => setReviewFilter('pending')}
                        >
                          待确认 {pendingOnlyEntries.length}
                        </button>
                        {conflictEntries.length > 0 || reviewFilter === 'conflict' ? (
                          <button
                            type="button"
                            className={`gm-filter-pill${reviewFilter === 'conflict' ? ' is-active' : ''}`}
                            onClick={() => setReviewFilter('conflict')}
                          >
                            冲突 {conflictEntries.length}
                          </button>
                        ) : null}
                      </div>

                      {actionablePendingEntries.length > 0 ? (
                        <div className="gm-batch-confirm-bar">
                          <label className="gm-batch-select-all">
                            <Checkbox
                              checked={
                                selectedPendingIds.length > 0 &&
                                selectedPendingIds.length === actionablePendingEntries.length
                              }
                              onCheckedChange={(val) =>
                                setSelectedPendingIds(
                                  val === true ? actionablePendingEntries.map((e) => e.id) : []
                                )
                              }
                            />
                            <span>
                              {selectedPendingIds.length > 0
                                ? `已选 ${selectedPendingIds.length} 条`
                                : `待确认 ${actionablePendingEntries.length} 条`}
                            </span>
                          </label>
                          <Button
                            size="sm"
                            variant="outline"
                            data-testid="gm-batch-confirm-btn"
                            onClick={handleBatchConfirm}
                          >
                            {selectedPendingIds.length > 0 ? '批量确认选中' : '一键确认全部待确认'}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {/* 状态 1 / 状态 5 / 条目列表展示 */}
                  {currentSubject && !detail ? (
                    <div className="gm-empty-box" role="status">
                      {error ? (
                        <Button variant="outline" onClick={() => void loadDetail(currentSubject)}>
                          重试读取记忆
                        </Button>
                      ) : (
                        '正在读取记忆…'
                      )}
                    </div>
                  ) : visibleEntries.length === 0 ? (
                    relevantTask?.status === 'completed_empty' && entries.length === 0 ? (
                      <div className="gm-empty-box" data-testid="gm-empty-completed-box">
                        <BookMemoryIcon size={28} className="gm-brand-icon" />
                        <strong>本次已分析 {relevantTask.analyzedMessages} 条有效消息</strong>
                        <p>未发现符合当前分类要求的长期记忆。</p>
                        {showInlineDiag ? (
                          <TaskDiagnosticsPanel diagnostics={relevantTask.diagnostics} />
                        ) : null}
                        <div className="gm-empty-actions">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setShowInlineDiag((v) => !v)}
                          >
                            {showInlineDiag ? '收起分析详情' : '查看分析详情'}
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => openRefineModal(null)}>
                            调整提炼分类 / 扩大时间范围
                          </Button>
                          <Button
                            size="sm"
                            variant="default"
                            data-testid={
                              !isTaskRunningOrPrechecking
                                ? activeTab === 'group'
                                  ? 'gm-group-refine-btn'
                                  : 'gm-member-refine-btn'
                                : undefined
                            }
                            onClick={() => openRefineModal(null)}
                          >
                            重新提炼
                          </Button>
                        </div>
                      </div>
                    ) : entries.length === 0 ? (
                      <div className="gm-empty-box" data-testid="gm-empty-never-refined">
                        <BookMemoryIcon size={28} className="gm-brand-icon" />
                        <strong>尚未建立记忆档案</strong>
                        <p>
                          {activeTab === 'group'
                            ? '可通过 AI 分析本群历史聊天记录，提炼群内约定、常用梗与协作共识。'
                            : '可通过 AI 分析该成员的历史聊天记录，建立兴趣标签、沟通习惯与长期记忆。'}
                        </p>
                        <div className="gm-empty-actions">
                          <Button
                            size="sm"
                            variant="default"
                            disabled={!isEnabled || !currentSubject}
                            data-testid={
                              !isTaskRunningOrPrechecking
                                ? activeTab === 'group'
                                  ? 'gm-group-refine-btn'
                                  : 'gm-member-refine-btn'
                                : undefined
                            }
                            onClick={() => openRefineModal(null)}
                          >
                            <SparkleIcon size={13} />
                            {activeTab === 'group' ? '提炼本群记忆' : '提炼记忆'}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            data-testid="gm-add-manual-btn"
                            onClick={() => setEditingEntry(null)}
                          >
                            <PlusIcon size={13} />
                            手动添加
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="gm-empty-box">
                        <strong>当前筛选分类下暂无记录</strong>
                        <Button size="sm" variant="outline" onClick={() => setReviewFilter('all')}>
                          查看全部 ({entries.length})
                        </Button>
                      </div>
                    )
                  ) : (
                    <div className="gm-entry-list">
                      {visibleEntries.slice(0, pageSize).map((entry) => (
                        <MemoryEntryCard
                          key={entry.id}
                          entry={entry}
                          expanded={expandedEntryId === entry.id}
                          moduleLabels={moduleLabels}
                          selectable={entry.review === 'pending'}
                          selected={selectedPendingIds.includes(entry.id)}
                          onSelectChange={(id, checked) =>
                            setSelectedPendingIds((prev) =>
                              checked
                                ? Array.from(new Set([...prev, id]))
                                : prev.filter((x) => x !== id)
                            )
                          }
                          onToggleExpand={(id) =>
                            setExpandedEntryId((prev) => (prev === id ? null : id))
                          }
                          onPerson={selectMember}
                          onConfirm={handleConfirm}
                          onToggleLock={handleToggleLock}
                          onTogglePin={handleTogglePin}
                          onEdit={(item) => setEditingEntry(item)}
                          onForget={handleForget}
                          onResolveConflict={handleResolveConflict}
                          onSetExpiryDate={handleSetExpiryDate}
                          onLocateEvidence={onLocateEvidence}
                        />
                      ))}
                    </div>
                  )}
                  {visibleEntries.length > pageSize && (
                    <Button variant="ghost" onClick={() => setPageSize((p) => p + 20)}>
                      加载更多
                    </Button>
                  )}
                </>
              )}
            </>
          )}
        </div>

        {overview ? (
          <>
            <GroupMemorySettingsDialog
              open={settingsOpen}
              onOpenChange={setSettingsOpen}
              conversationKey={contact.md5}
              groupName={groupName}
              activeMember={activeMember ?? undefined}
              snapshot={detail?.settings || overview.settings}
              onSaved={() => {
                toast({ description: '群记忆设置已保存' })
                void refreshAll(true)
              }}
              onCleared={async (scope) => {
                await window.api.groupMemoryClearScope({
                  conversationKey: contact.md5,
                  ...(scope === 'member' && activeMember ? { senderId: activeMember.senderId } : {})
                })
                toast({
                  description: scope === 'member' ? '已清空该成员本群档案' : '已清空本群全部记忆'
                })
                await refreshAll(false)
              }}
            />
          </>
        ) : null}

        {currentSubject ? (
          <>
            <EntryEditorDialog
              open={editingEntry !== undefined}
              onOpenChange={(isOpen) => {
                if (!isOpen) setEditingEntry(undefined)
              }}
              subject={currentSubject}
              subjectLabel={subjectLabel}
              entry={editingEntry ?? null}
              onSave={handleSaveEntry}
            />

            <GroupMemoryRefineDialog
              open={extractOpen}
              onOpenChange={(next) => {
                setExtractOpen(next)
                if (!next) setFocusedTaskForDialog(null)
              }}
              conversationKey={contact.md5}
              groupName={groupName}
              subject={currentSubject}
              activeMember={activeMember}
              allMembers={overview?.members ?? []}
              settingsSnapshot={detail?.settings || overview?.settings}
              initialTask={focusedTaskForDialog}
              onOpenSettings={() => setSettingsOpen(true)}
              onTaskFinished={(finishedTask) => {
                if (finishedTask.scopeMode === 'group' || finishedTask.subject.type === 'group') {
                  if (finishedTask.scopeMode === 'group') {
                    setActiveTab('group')
                  }
                  setReviewFilter('all')
                  setActiveTab('group')
                  void refreshAll(false, { type: 'group' })
                  return
                }
                if (finishedTask.subject.type === 'member') {
                  pinnedSenderIdRef.current = finishedTask.subject.senderId
                  setDirectory(false)
                  setSelectedSenderId(finishedTask.subject.senderId)
                  setActiveTab('member')
                  setReviewFilter('all')
                  void refreshAll(false, finishedTask.subject)
                  return
                }
                void refreshAll(true)
              }}
            />
          </>
        ) : null}

        {activeMember ? (
          <>
            <TagEditorDialog
              open={editingTag !== undefined}
              onOpenChange={(isOpen) => {
                if (!isOpen) setEditingTag(undefined)
              }}
              memberName={activeMember.displayName}
              tag={editingTag ?? null}
              sourceEntry={
                editingTag?.entryId
                  ? entries.find((item) => item.id === editingTag.entryId)
                  : undefined
              }
              onSave={handleSaveTag}
              onDelete={handleDeleteTag}
              onJumpToEntry={jumpToEntry}
            />
          </>
        ) : null}
      </aside>
    </People.Provider>
  )
}
