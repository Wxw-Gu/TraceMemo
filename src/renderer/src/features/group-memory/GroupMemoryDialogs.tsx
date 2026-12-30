import { resolveEffectiveGroupMemorySettings } from '../../../../shared/group-memory'
import { AtlasFields } from './AtlasFields'
import { AccessSettings } from './ProfileView'
import React, { useEffect, useMemo, useState } from 'react'
import type { AIProviderSummary } from '../../../../shared/ai-provider'
import {
  GROUP_MEMORY_DEPTH_LIMITS,
  GROUP_MEMORY_GROUP_KINDS,
  GROUP_MEMORY_KIND_META,
  GROUP_MEMORY_MEMBER_KINDS,
  type GroupMemoryDepth,
  type GroupMemoryEntry,
  type GroupMemoryGroupKind,
  type GroupMemoryKind,
  type GroupMemoryMemberKind,
  type GroupMemoryMemberSummary,
  type GroupMemoryModuleConfig,
  type GroupMemoryRangePreset,
  type GroupMemorySettingsPatch,
  type GroupMemorySettingsSnapshot,
  type GroupMemorySubject,
  type GroupMemoryTag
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
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea
} from '../../components/ui'
export function TagEditorDialog({
  open,
  onOpenChange,
  memberName,
  tag,
  sourceEntry,
  onSave,
  onDelete,
  onJumpToEntry
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  memberName: string
  tag: GroupMemoryTag | null
  sourceEntry?: GroupMemoryEntry
  onSave: (name: string, tagId?: string) => Promise<void>
  onDelete?: (tagId: string) => Promise<void>
  onJumpToEntry?: (entryId: string) => void
}): React.ReactElement {
  const [name, setName] = useState(tag?.name || '')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setName(tag?.name || '')
    setError(null)
  }, [tag, open])

  const submit = async (): Promise<void> => {
    const trimmed = name.trim()
    if (!trimmed) {
      setError('请输入标签名')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await onSave(trimmed, tag?.id)
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{tag ? '管理标签' : `给 ${memberName} 添加标签`}</DialogTitle>
        </DialogHeader>
        <div className="gm-dialog-stack">
          <label className="gm-field">
            <span>本群标签（最多 16 字）</span>
            <Input
              value={name}
              maxLength={16}
              placeholder="例如：抓虫搭子、前端协作"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          {error ? <p className="gm-error-text">{error}</p> : null}
          {sourceEntry ? (
            <div className="gm-evidence-quote">
              <div className="gm-evidence-quote-head">
                <span>来自已确认记忆</span>
                {onJumpToEntry ? (
                  <Button
                    variant="link"
                    size="sm"
                    className="gm-locate-btn"
                    onClick={() => {
                      onOpenChange(false)
                      onJumpToEntry(sourceEntry.id)
                    }}
                  >
                    查看记忆
                  </Button>
                ) : null}
              </div>
              <p className="gm-evidence-text">{sourceEntry.summary}</p>
            </div>
          ) : null}
          <p className="gm-tip-box">私人标签仅用于本机浏览与筛选。</p>
        </div>
        <DialogFooter>
          {tag && onDelete ? (
            <Button
              variant="destructive"
              size="sm"
              disabled={saving}
              onClick={() => {
                setSaving(true)
                void onDelete(tag.id)
                  .then(() => onOpenChange(false))
                  .finally(() => setSaving(false))
              }}
            >
              移除标签
            </Button>
          ) : null}
          <span className="gm-spacer" />
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button variant="default" disabled={saving} onClick={() => void submit()}>
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function EntryEditorDialog({
  open,
  onOpenChange,
  subject,
  subjectLabel,
  entry,
  onSave
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  subject: GroupMemorySubject
  subjectLabel: string
  entry: GroupMemoryEntry | null
  onSave: (payload: {
    summary: string
    kind: GroupMemoryKind
    expiresAtMs?: number | null
    pinned?: boolean
  }) => Promise<void>
}): React.ReactElement {
  const defaultKind: GroupMemoryKind = entry
    ? entry.kind
    : subject.type === 'group'
      ? 'group_rule'
      : 'private_note'
  const [summary, setSummary] = useState(entry?.summary || '')
  const [kind, setKind] = useState<GroupMemoryKind>(defaultKind)
  const [expiryDate, setExpiryDate] = useState('')
  const [pinned, setPinned] = useState(Boolean(entry?.pinned))
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setSummary(entry?.summary || '')
    setKind(entry ? entry.kind : subject.type === 'group' ? 'group_rule' : 'private_note')
    if (entry?.expiresAtMs) {
      const d = new Date(entry.expiresAtMs)
      const pad = (n: number): string => String(n).padStart(2, '0')
      setExpiryDate(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`)
    } else {
      setExpiryDate('')
    }
    setPinned(Boolean(entry?.pinned))
    setError(null)
  }, [entry, subject.type, open])

  const kindOptions: GroupMemoryKind[] =
    subject.type === 'group'
      ? [...GROUP_MEMORY_GROUP_KINDS, 'private_note']
      : ['private_note', ...GROUP_MEMORY_MEMBER_KINDS]

  const submit = async (): Promise<void> => {
    const trimmed = summary.trim()
    if (!trimmed) {
      setError('请填写记忆内容')
      return
    }
    const expiresAtMs = expiryDate ? Date.parse(`${expiryDate}T23:59:59`) : null
    setSaving(true)
    setError(null)
    try {
      await onSave({
        summary: trimmed,
        kind,
        expiresAtMs: Number.isFinite(expiresAtMs) ? expiresAtMs : null,
        pinned
      })
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{entry ? '编辑记忆' : '添加手动记录'}</DialogTitle>
        </DialogHeader>
        <div className="gm-dialog-stack">
          <p className="gm-muted-text">{subjectLabel}</p>
          <label className="gm-field">
            <span>分类</span>
            <select
              className="gm-select"
              value={kind}
              onChange={(e) => setKind(e.target.value as GroupMemoryKind)}
            >
              {kindOptions.map((item) => (
                <option key={item} value={item}>
                  {GROUP_MEMORY_KIND_META[item].defaultLabel}
                </option>
              ))}
            </select>
          </label>
          <label className="gm-field">
            <span>内容（最多 120 字）</span>
            <Textarea
              rows={4}
              maxLength={120}
              value={summary}
              placeholder="记录可核实的具体偏好、约定或本机备注"
              onChange={(e) => setSummary(e.target.value)}
            />
          </label>
          <label className="gm-field">
            <span>有效期（可选）</span>
            <Input type="date" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} />
          </label>
          {subject.type === 'group' ? (
            <label className="gm-check-row">
              <Checkbox checked={pinned} onCheckedChange={(val) => setPinned(val === true)} />
              <span>置顶该群记忆（仅提升排序，不绕过问题相关性）</span>
            </label>
          ) : null}
          {error ? <p className="gm-error-text">{error}</p> : null}
          <p className="gm-tip-box">
            {entry && entry.evidence.length > 0
              ? '修改后会自动锁定，保留你的写法。'
              : '手动记录仅在本机展示。'}
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button variant="default" disabled={saving} onClick={() => void submit()}>
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const SOURCE_LABELS: Record<string, string> = {
  builtin: '内置默认',
  account: '账号默认',
  group: '本群覆盖',
  member: '成员覆盖',
  run: '本次覆盖'
}

export function GroupMemorySettingsDialog({
  open,
  onOpenChange,
  conversationKey,
  groupName,
  activeMember,
  snapshot,
  onSaved,
  onCleared
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  conversationKey: string
  groupName: string
  activeMember?: GroupMemoryMemberSummary
  snapshot: GroupMemorySettingsSnapshot
  onSaved: (next: GroupMemorySettingsSnapshot) => void
  onCleared: (scope: 'group' | 'member') => Promise<void>
}): React.ReactElement {
  const [scopeTab, setScopeTab] = useState<'group' | 'account' | 'member' | 'access'>('group')
  const [atlas, setAtlas] = useState<
    Partial<import('../../../../shared/memory-atlas').AtlasOptions>
  >({})
  useEffect(() => {
    if (open && scopeTab !== 'access') setAtlas(snapshot[scopeTab]?.atlas ?? {})
  }, [scopeTab, snapshot, open])
  const fields = (
    <AtlasFields
      value={atlas}
      change={setAtlas}
      base={{
        ...(scopeTab !== 'account' ? snapshot.account.atlas : {}),
        ...(scopeTab === 'member' ? snapshot.group.atlas : {})
      }}
    />
  )
  const [enabled, setEnabled] = useState(snapshot.effective.enabled)
  const [rangePreset, setRangePreset] = useState<GroupMemoryRangePreset>(
    snapshot.effective.rangePreset
  )
  const [depth, setDepth] = useState<GroupMemoryDepth>(snapshot.effective.depth)
  const [memberModules, setMemberModules] = useState<
    GroupMemoryModuleConfig<GroupMemoryMemberKind>[]
  >(snapshot.effective.memberModules)
  const [groupModules, setGroupModules] = useState<GroupMemoryModuleConfig<GroupMemoryGroupKind>[]>(
    snapshot.effective.groupModules
  )
  const [extractProviderKey, setExtractProviderKey] = useState('')
  const [excludeMember, setExcludeMember] = useState(snapshot.effective.excludeFromAnalysis)
  const [providers, setProviders] = useState<AIProviderSummary[]>([])
  const [saving, setSaving] = useState(false)
  const [clearTarget, setClearTarget] = useState<'group' | 'member' | null>(null)

  useEffect(() => {
    if (!open) return
    const base = resolveEffectiveGroupMemorySettings({
      account: snapshot.account,
      group: scopeTab === 'account' ? undefined : snapshot.group
    })
    setEnabled(base.enabled)
    setRangePreset(base.rangePreset)
    setDepth(base.depth)
    setMemberModules(base.memberModules)
    setGroupModules(base.groupModules)
    setExtractProviderKey(
      base.extractProvider?.providerId
        ? `${base.extractProvider.providerId}::${base.extractProvider.modelId || ''}`
        : ''
    )
    setExcludeMember(snapshot.effective.excludeFromAnalysis)
    window.api
      .listAIProviders?.()
      .then((res) => {
        if (res?.success) setProviders(res.providers)
      })
      .catch(() => undefined)
  }, [open, snapshot, scopeTab])

  const modelChoices = useMemo(() => {
    const items: Array<{ key: string; label: string; providerId: string; modelId: string }> = []
    for (const provider of providers) {
      for (const model of provider.models) {
        if (!model.capabilities.chat) continue
        items.push({
          key: `${provider.id}::${model.id}`,
          label: `${provider.name} / ${model.name || model.id}`,
          providerId: provider.id,
          modelId: model.id
        })
      }
    }
    return items
  }, [providers])

  const parseModelKey = (key: string): { providerId: string; modelId?: string } | null => {
    if (!key) return null
    const [providerId, modelId] = key.split('::')
    return providerId ? { providerId, ...(modelId ? { modelId } : {}) } : null
  }

  const moveMemberModule = (index: number, delta: -1 | 1): void => {
    const nextIndex = index + delta
    if (nextIndex < 0 || nextIndex >= memberModules.length) return
    const copy = [...memberModules]
    const [moved] = copy.splice(index, 1)
    copy.splice(nextIndex, 0, moved)
    setMemberModules(copy)
  }

  const handleSave = async (): Promise<void> => {
    if (scopeTab === 'access') return
    setSaving(true)
    try {
      let patch: GroupMemorySettingsPatch
      if (scopeTab === 'member' && activeMember) {
        patch = {
          excludeFromAnalysis: excludeMember
        }
      } else {
        patch = {
          enabled,
          rangePreset,
          depth,
          memberModules,
          groupModules,
          extractProvider: parseModelKey(extractProviderKey)
        }
      }
      if (scopeTab === 'account') patch = { enabled, rangePreset, depth }
      const next = await window.api.groupMemorySaveSettings({
        scopeType: scopeTab,
        conversationKey,
        senderId: scopeTab === 'member' ? activeMember?.senderId : undefined,
        patch: { ...patch, atlas }
      })
      onSaved(next)
      onOpenChange(false)
    } finally {
      setSaving(false)
    }
  }

  const handleResetGroupOverrides = async (): Promise<void> => {
    const next = await window.api.groupMemoryResetSettingsKey({
      scopeType: 'group',
      conversationKey,
      keys: ['enabled', 'rangePreset', 'depth', 'memberModules', 'groupModules', 'extractProvider']
    })
    onSaved(next)
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>群记忆设置 · {groupName}</DialogTitle>
          </DialogHeader>

          <Tabs
            value={scopeTab}
            onValueChange={(v) => setScopeTab(v as 'group' | 'account' | 'member' | 'access')}
          >
            <TabsList>
              <TabsTrigger value="group">本群覆盖</TabsTrigger>
              <TabsTrigger value="account">账号默认</TabsTrigger>
              {activeMember ? <TabsTrigger value="member">当前成员规则</TabsTrigger> : null}
              <TabsTrigger value="access">扩展读取</TabsTrigger>
            </TabsList>
            <TabsContent value="access" className="gm-settings-body">
              <AccessSettings conversationKey={conversationKey} />
            </TabsContent>

            <TabsContent value="group" className="gm-settings-body">
              {fields}
              <div className="gm-setting-row">
                <div>
                  <strong>启用本群记忆</strong>
                  <small>
                    继承来源：{SOURCE_LABELS[snapshot.effective.sources.enabled]} ·
                    关闭后暂停提取与读取，保留本机档案
                  </small>
                </div>
                <Switch checked={enabled} aria-label="启用本群记忆" onCheckedChange={setEnabled} />
              </div>

              <div className="gm-setting-grid">
                <label className="gm-field">
                  <span>
                    提取时间范围（{SOURCE_LABELS[snapshot.effective.sources.rangePreset]}）
                  </span>
                  <select
                    className="gm-select"
                    value={rangePreset}
                    onChange={(e) => setRangePreset(e.target.value as GroupMemoryRangePreset)}
                  >
                    <option value="today">今天</option>
                    <option value="7d">最近 7 天</option>
                    <option value="30d">最近 30 天（默认）</option>
                    <option value="90d">最近 90 天</option>
                    <option value="all">全部聊天记录</option>
                  </select>
                </label>

                <label className="gm-field">
                  <span>分析深度（{SOURCE_LABELS[snapshot.effective.sources.depth]}）</span>
                  <select
                    className="gm-select"
                    value={depth}
                    onChange={(e) => setDepth(e.target.value as GroupMemoryDepth)}
                  >
                    <option value="concise">
                      简洁（最多 {GROUP_MEMORY_DEPTH_LIMITS.concise} 条）
                    </option>
                    <option value="standard">
                      标准（最多 {GROUP_MEMORY_DEPTH_LIMITS.standard} 条）
                    </option>
                    <option value="deep">深度（最多 {GROUP_MEMORY_DEPTH_LIMITS.deep} 条）</option>
                  </select>
                </label>
              </div>

              <div className="gm-field">
                <span>
                  成员记忆模块（{SOURCE_LABELS[snapshot.effective.sources.memberModules]}）
                </span>
                <div className="gm-module-list">
                  {memberModules.map((mod, idx) => (
                    <div key={mod.kind} className="gm-module-row">
                      <Checkbox
                        checked={mod.enabled}
                        onCheckedChange={(checked) =>
                          setMemberModules((prev) =>
                            prev.map((item) =>
                              item.kind === mod.kind ? { ...item, enabled: checked === true } : item
                            )
                          )
                        }
                      />
                      <Input
                        value={mod.label}
                        maxLength={16}
                        aria-label={`${mod.kind} 显示名`}
                        onChange={(e) =>
                          setMemberModules((prev) =>
                            prev.map((item) =>
                              item.kind === mod.kind ? { ...item, label: e.target.value } : item
                            )
                          )
                        }
                        className="h-7 text-xs"
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={idx === 0}
                        onClick={() => moveMemberModule(idx, -1)}
                      >
                        上移
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={idx === memberModules.length - 1}
                        onClick={() => moveMemberModule(idx, 1)}
                      >
                        下移
                      </Button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="gm-field">
                <span>
                  本群公共模块（{SOURCE_LABELS[snapshot.effective.sources.groupModules]}）
                </span>
                <div className="gm-check-grid">
                  {groupModules.map((mod) => (
                    <label key={mod.kind} className="gm-check-chip">
                      <Checkbox
                        checked={mod.enabled}
                        onCheckedChange={(checked) =>
                          setGroupModules((prev) =>
                            prev.map((item) =>
                              item.kind === mod.kind ? { ...item, enabled: checked === true } : item
                            )
                          )
                        }
                      />
                      <span>{mod.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="gm-setting-grid">
                <label className="gm-field">
                  <span>AI 提取模型</span>
                  <select
                    className="gm-select"
                    value={extractProviderKey}
                    onChange={(e) => setExtractProviderKey(e.target.value)}
                  >
                    <option value="">跟随全局默认模型</option>
                    {modelChoices.map((choice) => (
                      <option key={choice.key} value={choice.key}>
                        {choice.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="gm-danger-zone">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleResetGroupOverrides()}
                >
                  恢复继承账号默认
                </Button>
                <Button variant="destructive" size="sm" onClick={() => setClearTarget('group')}>
                  清空本群全部记忆
                </Button>
              </div>
            </TabsContent>

            <TabsContent value="account" className="gm-settings-body">
              {fields}
              <p className="gm-muted-text">
                以下设置将作为当前登录账号下新群的默认模板；已单独覆盖的群保留自身配置。
              </p>
              <div className="gm-setting-row">
                <div>
                  <strong>账号默认开关</strong>
                  <small>默认关闭，建议按需在目标群中逐个启用</small>
                </div>
                <Switch checked={enabled} aria-label="账号默认启用" onCheckedChange={setEnabled} />
              </div>
              <div className="gm-setting-grid">
                <label className="gm-field">
                  <span>默认提取窗口</span>
                  <select
                    className="gm-select"
                    value={rangePreset}
                    onChange={(e) => setRangePreset(e.target.value as GroupMemoryRangePreset)}
                  >
                    <option value="today">今天</option>
                    <option value="7d">最近 7 天</option>
                    <option value="30d">最近 30 天</option>
                    <option value="90d">最近 90 天</option>
                    <option value="all">全部聊天记录</option>
                  </select>
                </label>
                <label className="gm-field">
                  <span>默认分析深度</span>
                  <select
                    className="gm-select"
                    value={depth}
                    onChange={(e) => setDepth(e.target.value as GroupMemoryDepth)}
                  >
                    <option value="concise">简洁（≤3）</option>
                    <option value="standard">标准（≤6）</option>
                    <option value="deep">深度（≤10）</option>
                  </select>
                </label>
              </div>
            </TabsContent>

            {activeMember ? (
              <TabsContent value="member" className="gm-settings-body">
                {fields}
                <p className="gm-muted-text">成员：{activeMember.displayName}</p>
                <div className="gm-setting-row">
                  <div>
                    <strong>设为不分析</strong>
                    <small>本群提取和个人提取均跳过该成员的消息</small>
                  </div>
                  <Switch
                    checked={excludeMember}
                    aria-label="设为不分析"
                    onCheckedChange={setExcludeMember}
                  />
                </div>
                <div className="gm-danger-zone">
                  <Button variant="destructive" size="sm" onClick={() => setClearTarget('member')}>
                    清空该成员本群档案
                  </Button>
                </div>
              </TabsContent>
            ) : null}
          </Tabs>

          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              {scopeTab === 'access' ? '关闭' : '取消'}
            </Button>
            {scopeTab !== 'access' && (
              <Button variant="default" disabled={saving} onClick={() => void handleSave()}>
                保存设置
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={clearTarget !== null} onOpenChange={(o) => !o && setClearTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {clearTarget === 'member'
                ? `清空「${activeMember?.displayName || ''}」的本群档案？`
                : `清空「${groupName}」的全部群记忆？`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              该操作会删除对应范围内的全部记忆条目、标签、提取进度与去重标记，并关闭自动分析。原始微信聊天记录不会被修改。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground"
              onClick={() => {
                const target = clearTarget
                setClearTarget(null)
                if (target) {
                  void onCleared(target).then(() => onOpenChange(false))
                }
              }}
            >
              确认清空
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
