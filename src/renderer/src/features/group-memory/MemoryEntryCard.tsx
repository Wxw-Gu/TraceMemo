import { Face, People } from './ProfileView'
import React, { useEffect, useState } from 'react'
import {
  GROUP_MEMORY_KIND_META,
  type GroupMemoryEntry,
  type GroupMemoryResolvedEvidenceItem
} from '../../../../shared/group-memory'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Checkbox,
  Input
} from '../../components/ui'
import {
  AlertIcon,
  CheckIcon,
  ChevronIcon,
  ClockIcon,
  ExternalLocateIcon,
  LockIcon,
  PinIcon
} from './icons'

export interface LocateEvidencePayload {
  conversationKey: string
  anchorMessageId: string
  sentAtMs: number
  messageRef?: string
}

interface MemoryEntryCardProps {
  entry: GroupMemoryEntry
  expanded: boolean
  moduleLabels: Map<string, string>
  selectable?: boolean
  selected?: boolean
  onSelectChange?: (entryId: string, selected: boolean) => void
  onToggleExpand: (entryId: string) => void
  onConfirm: (entry: GroupMemoryEntry) => Promise<void>
  onPerson: (id: string) => void
  onToggleLock: (entry: GroupMemoryEntry) => Promise<void>
  onTogglePin?: (entry: GroupMemoryEntry) => Promise<void>
  onEdit: (entry: GroupMemoryEntry) => void
  onForget: (entry: GroupMemoryEntry, reason: 'forgotten' | 'ignored') => Promise<void>
  onResolveConflict: (
    entry: GroupMemoryEntry,
    action: 'replace_old' | 'keep_old' | 'limit_time',
    expiresAtMs?: number
  ) => Promise<void>
  onSetExpiryDate: (entry: GroupMemoryEntry, expiresAtMs: number) => Promise<void>
  onLocateEvidence: (payload: LocateEvidencePayload) => Promise<void>
}

function formatShortDate(ms?: number): string {
  if (!ms) return '手动'
  const date = new Date(ms)
  return `${date.getMonth() + 1}/${date.getDate()}`
}

function formatDateTime(ms: number): string {
  const date = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatExpiryDate(ms: number): string {
  const date = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function MemoryEntryCard({
  entry,
  expanded,
  moduleLabels,
  selectable = false,
  selected = false,
  onSelectChange,
  onToggleExpand,
  onConfirm,
  onPerson,
  onToggleLock,
  onTogglePin,
  onEdit,
  onForget,
  onResolveConflict,
  onSetExpiryDate,
  onLocateEvidence
}: MemoryEntryCardProps): React.ReactElement {
  const [evidenceItems, setEvidenceItems] = useState<GroupMemoryResolvedEvidenceItem[] | null>(null)
  const [evidenceLoading, setEvidenceLoading] = useState(false)
  const [forgetOpen, setForgetOpen] = useState(false)
  const [limitDateInput, setLimitDateInput] = useState('')
  const [expiryInput, setExpiryInput] = useState(
    entry.expiresAtMs ? formatExpiryDate(entry.expiresAtMs) : ''
  )
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!expanded || entry.evidence.length === 0) return
    let active = true
    setEvidenceLoading(true)
    window.api
      .groupMemoryResolveEvidence({
        conversationKey: entry.scope.conversationKey,
        entryId: entry.id
      })
      .then((items) => {
        if (active) setEvidenceItems(items)
      })
      .catch(() => {
        if (active) {
          setEvidenceItems(
            entry.evidence.map((ev) => ({
              evidence: ev,
              status: 'unavailable',
              reason: '原文暂时无法读取，可重试'
            }))
          )
        }
      })
      .finally(() => {
        if (active) setEvidenceLoading(false)
      })
    return () => {
      active = false
    }
  }, [expanded, entry.id, entry.scope.conversationKey, entry.revision, entry.evidence])

  const reloadEvidence = (): void => {
    setEvidenceLoading(true)
    window.api
      .groupMemoryResolveEvidence({
        conversationKey: entry.scope.conversationKey,
        entryId: entry.id
      })
      .then(setEvidenceItems)
      .finally(() => setEvidenceLoading(false))
  }

  const people = React.useContext(People)
  const isPending = entry.review === 'pending'
  const isConflict = entry.review === 'conflict'
  const isExpired = entry.review === 'expired'
  const isUnavailable = entry.review === 'unavailable'
  const isPrivate = entry.kind === 'private_note'
  const isManualOnly = entry.origin === 'manual' && entry.evidence.length === 0
  const kindLabel = moduleLabels.get(entry.kind) || GROUP_MEMORY_KIND_META[entry.kind].defaultLabel

  const statusMeta = isConflict
    ? { label: '存在冲突', cls: 'is-conflict', icon: <AlertIcon size={12} /> }
    : isPending
      ? {
          label: entry.isProposal ? '待确认提议' : '待确认',
          cls: 'is-pending',
          icon: <ClockIcon size={12} />
        }
      : isExpired
        ? { label: '已过期', cls: 'is-expired', icon: <ClockIcon size={12} /> }
        : isUnavailable
          ? { label: '原文暂不可用', cls: 'is-unavailable', icon: <AlertIcon size={12} /> }
          : { label: '已确认', cls: 'is-local', icon: <CheckIcon size={12} /> }

  const runAction = async (fn: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await fn()
    } finally {
      setBusy(false)
    }
  }

  return (
    <article
      id={`group-memory-entry-${entry.id}`}
      data-testid={`group-memory-entry-${entry.id}`}
      className={`gm-entry-card${expanded ? ' is-expanded' : ''}${isPending ? ' is-pending' : ''}${isConflict ? ' is-conflict' : ''}`}
    >
      <div className="gm-entry-head-wrap">
        {selectable ? (
          <label
            className="gm-entry-select-box"
            onClick={(e) => e.stopPropagation()}
            aria-label="选择该条待确认记忆"
          >
            <Checkbox
              checked={selected}
              onCheckedChange={(val) => onSelectChange?.(entry.id, val === true)}
            />
          </label>
        ) : null}
        <button
          type="button"
          className="gm-entry-head"
          aria-expanded={expanded}
          onClick={() => onToggleExpand(entry.id)}
        >
          <span className="gm-entry-meta-row">
            <span className={`gm-entry-kind kind-${entry.kind}`}>
              {entry.pinned ? <PinIcon size={12} /> : null}
              {kindLabel}
            </span>
            <span className={`gm-entry-status ${statusMeta.cls}`}>
              {statusMeta.icon}
              {statusMeta.label}
            </span>
            <span className="gm-spacer" />
            <span className="gm-entry-date">{formatShortDate(entry.lastEvidenceAtMs)}</span>
            <ChevronIcon direction={expanded ? 'up' : 'down'} size={14} />
          </span>
          <strong className="gm-entry-summary">{entry.summary}</strong>
        </button>
      </div>

      {expanded ? (
        <div className="gm-entry-details">
          {entry.references?.map((id) => (
            <button key={id} className="gp-link" onClick={() => onPerson(id)}>
              <Face id={id} size={20} />
              {people.get(id)?.displayName || '查看群友'}
            </button>
          ))}
          {isPending && entry.suggestedTag ? (
            <div className="gm-suggested-tag-row">
              <span>确认后添加标签</span>
              <span className="gm-tag-pill is-auto">{entry.suggestedTag}</span>
            </div>
          ) : null}

          {entry.expiresAtMs ? (
            <div className="gm-expiry-note">
              有效期至：{formatExpiryDate(entry.expiresAtMs)}
              {isExpired ? '（已过期）' : ''}
            </div>
          ) : entry.needsExpiryDate ? (
            <div className="gm-expiry-picker">
              <span>补充截止日期</span>
              <div className="gm-expiry-picker-controls">
                <Input
                  type="date"
                  aria-label="截止日期"
                  value={expiryInput}
                  onChange={(e) => setExpiryInput(e.target.value)}
                  className="h-7 text-xs"
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!expiryInput || busy}
                  onClick={() => {
                    const parsed = Date.parse(`${expiryInput}T23:59:59`)
                    if (Number.isFinite(parsed)) {
                      void runAction(() => onSetExpiryDate(entry, parsed))
                    }
                  }}
                >
                  保存日期
                </Button>
              </div>
            </div>
          ) : null}

          {entry.evidence.length === 0 ? (
            <div className="gm-evidence-quote is-manual">手动添加的本地备注，无聊天原文。</div>
          ) : evidenceLoading ? (
            <div className="gm-evidence-quote">正在核验聊天原文…</div>
          ) : (
            <div className="gm-evidence-list">
              {(evidenceItems ?? []).map((item) => (
                <div
                  key={item.evidence.anchorMessageId}
                  className={`gm-evidence-quote${item.status === 'unavailable' ? ' is-unavailable' : ''}`}
                >
                  <div className="gm-evidence-quote-head">
                    <span>
                      <button className="gp-link" onClick={() => onPerson(item.evidence.senderId)}>
                        <Face id={item.evidence.senderId} name={item.senderName} size={22} />
                        {item.senderName || '群成员'}
                      </button>{' '}
                      {formatDateTime(item.evidence.sentAtMs)}
                    </span>
                    {item.status === 'verified' ? (
                      <Button
                        variant="link"
                        size="sm"
                        className="gm-locate-btn"
                        data-testid={`gm-locate-${entry.id}`}
                        onClick={() =>
                          void onLocateEvidence({
                            conversationKey: entry.scope.conversationKey,
                            anchorMessageId: item.evidence.anchorMessageId,
                            sentAtMs: item.evidence.sentAtMs,
                            messageRef: item.messageRef
                          })
                        }
                      >
                        定位原文
                        <ExternalLocateIcon size={12} />
                      </Button>
                    ) : (
                      <Button
                        variant="link"
                        size="sm"
                        className="gm-locate-btn"
                        onClick={reloadEvidence}
                      >
                        重试核验
                      </Button>
                    )}
                  </div>
                  <p className="gm-evidence-text">
                    {item.status === 'verified' ? item.text : item.reason || '原文暂不可用'}
                  </p>
                </div>
              ))}
            </div>
          )}

          {entry.locked ? (
            <div className="gm-locked-note">
              <LockIcon size={12} />
              已锁定，后续自动提取不会覆盖此条目
            </div>
          ) : null}

          {isConflict ? (
            <div className="gm-conflict-panel" role="region" aria-label="冲突处理">
              <p>两条记忆说法不同，请选择保留哪条。</p>
              <div className="gm-conflict-actions">
                <Button
                  size="sm"
                  variant="default"
                  disabled={busy}
                  onClick={() => void runAction(() => onResolveConflict(entry, 'replace_old'))}
                >
                  替换旧条
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void runAction(() => onResolveConflict(entry, 'keep_old'))}
                >
                  保留旧条
                </Button>
                <div className="gm-conflict-limit">
                  <Input
                    type="date"
                    aria-label="限定截止日期"
                    value={limitDateInput}
                    onChange={(e) => setLimitDateInput(e.target.value)}
                    className="h-7 text-xs"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!limitDateInput || busy}
                    onClick={() => {
                      const parsed = Date.parse(`${limitDateInput}T23:59:59`)
                      if (Number.isFinite(parsed)) {
                        void runAction(() => onResolveConflict(entry, 'limit_time', parsed))
                      }
                    }}
                  >
                    限定时间
                  </Button>
                </div>
              </div>
            </div>
          ) : null}

          <div className="gm-entry-ops">
            {isPending ? (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  className="gm-confirm-btn"
                  disabled={busy}
                  onClick={() => void runAction(() => onConfirm(entry))}
                >
                  <CheckIcon size={13} />
                  确认
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setForgetOpen(true)}
                >
                  忽略
                </Button>
              </>
            ) : isPrivate || isManualOnly ? (
              <span className="gm-private-badge">
                <LockIcon size={12} />
                仅本机使用
              </span>
            ) : null}
            <span className="gm-spacer" />
            {onTogglePin ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void runAction(() => onTogglePin(entry))}
              >
                {entry.pinned ? '取消置顶' : '置顶'}
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void runAction(() => onToggleLock(entry))}
            >
              {entry.locked ? '解锁' : '锁定'}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => onEdit(entry)}>
              编辑
            </Button>
            {!isPending ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setForgetOpen(true)}>
                忘记
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <AlertDialog open={forgetOpen} onOpenChange={setForgetOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{isPending ? '忽略这条建议？' : '忘记这条记忆？'}</AlertDialogTitle>
            <AlertDialogDescription>
              「{entry.summary}
              」将被删除，仅依赖它的自动标签会一同移除。系统会保留最小去重标记，避免同一原文被再次提取；原始聊天记录不会被修改。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground"
              onClick={() =>
                void runAction(() => onForget(entry, isPending ? 'ignored' : 'forgotten'))
              }
            >
              {isPending ? '确认忽略' : '确认忘记'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </article>
  )
}
