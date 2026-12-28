import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  DEFAULT_COMPREHENSIVE_CONFIG,
  DEFAULT_TASK_BUDGET_CONFIG,
  GROUP_MEMORY_DEPTH_LIMITS,
  GROUP_MEMORY_GROUP_REFINE_TOPICS,
  GROUP_MEMORY_REFINE_TOPICS,
  GROUP_MEMORY_SMART_SELECT_BUDGETS,
  type GroupMemoryBackgroundTask,
  type GroupMemoryDepth,
  type GroupMemoryExtractPreflight,
  type GroupMemoryExtractRequest,
  type GroupMemoryExtractStrategy,
  type GroupMemoryGroupRefineTopicKey,
  type GroupMemoryMemberSummary,
  type GroupMemoryPreflightProgress,
  type GroupMemoryRangePreset,
  type GroupMemoryRefineScopeMode,
  type GroupMemoryRefineTopicKey,
  type GroupMemorySettingsSnapshot,
  type GroupMemorySubject
} from '../../../../shared/group-memory'
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Progress,
  Switch,
  Textarea
} from '../../components/ui'
import {
  TASK_STATUS_LABELS,
  TaskDiagnosticsPanel,
  formatTaskDuration,
  isTaskActiveStatus
} from './GroupMemoryTaskCenter'
import { LockIcon, SparkleIcon } from './icons'

type RefineStep = 'configure' | 'prechecking' | 'preflight' | 'running' | 'result'

const RANGE_OPTIONS: Array<{ value: GroupMemoryRangePreset; label: string }> = [
  { value: 'today', label: '今天' },
  { value: '7d', label: '最近 7 天' },
  { value: '30d', label: '最近 30 天（默认）' },
  { value: '90d', label: '最近 90 天' },
  { value: 'all', label: '全部聊天记录' },
  { value: 'custom', label: '自定义时间范围' }
]

const RANGE_LABELS: Record<GroupMemoryRangePreset, string> = {
  today: '今天',
  '7d': '最近 7 天',
  '30d': '最近 30 天',
  '90d': '最近 90 天',
  all: '全部聊天记录',
  custom: '自定义时间范围'
}

const DEPTH_LABELS: Record<GroupMemoryDepth, string> = {
  concise: '简洁',
  standard: '标准',
  deep: '深度'
}

export interface GroupMemoryRefineDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  conversationKey: string
  groupName: string
  subject: GroupMemorySubject
  activeMember?: GroupMemoryMemberSummary | null
  allMembers?: GroupMemoryMemberSummary[]
  settingsSnapshot?: GroupMemorySettingsSnapshot
  initialTask?: GroupMemoryBackgroundTask | null
  onTaskFinished?: (task: GroupMemoryBackgroundTask) => void
  onOpenSettings: () => void
}

function matchesTargetTask(
  task: Pick<GroupMemoryBackgroundTask, 'conversationKey' | 'scopeMode' | 'subject'>,
  conversationKey: string,
  scopeMode: GroupMemoryRefineScopeMode,
  subject: GroupMemorySubject
): boolean {
  if (task.conversationKey !== conversationKey) return false
  if (task.scopeMode !== scopeMode) return false
  if (scopeMode === 'comprehensive' || scopeMode === 'group') return true
  return (
    subject.type === 'member' &&
    task.subject.type === 'member' &&
    task.subject.senderId === subject.senderId
  )
}

export function GroupMemoryRefineDialog({
  open,
  onOpenChange,
  conversationKey,
  groupName,
  subject,
  activeMember,
  allMembers = [],
  settingsSnapshot,
  initialTask,
  onTaskFinished,
  onOpenSettings
}: GroupMemoryRefineDialogProps): React.ReactElement {
  const effective = settingsSnapshot?.effective

  const defaultScopeMode: GroupMemoryRefineScopeMode = subject.type === 'group' ? 'group' : 'member'

  const [step, setStep] = useState<RefineStep>('configure')
  const [scopeMode, setScopeMode] = useState<GroupMemoryRefineScopeMode>(defaultScopeMode)
  const [rangePreset, setRangePreset] = useState<GroupMemoryRangePreset>(
    effective?.rangePreset ?? '30d'
  )
  const [customStart, setCustomStart] = useState('')
  const [customEnd, setCustomEnd] = useState('')
  const [strategy, setStrategy] = useState<GroupMemoryExtractStrategy>(
    effective?.strategy ?? 'smart'
  )
  const [depth, setDepth] = useState<GroupMemoryDepth>(effective?.depth ?? 'standard')
  const [refineTopics, setRefineTopics] = useState<GroupMemoryRefineTopicKey[]>(
    effective?.refineTopics ??
      GROUP_MEMORY_REFINE_TOPICS.filter((t) => t.defaultEnabled).map((t) => t.key)
  )
  const [groupRefineTopics, setGroupRefineTopics] = useState<GroupMemoryGroupRefineTopicKey[]>(
    effective?.groupRefineTopics ??
      GROUP_MEMORY_GROUP_REFINE_TOPICS.filter((t) => t.defaultEnabled).map((t) => t.key)
  )
  const [customPrompt, setCustomPrompt] = useState(effective?.customPrompt ?? '')

  // 任务级预算管理
  const [executeAllPlanned, setExecuteAllPlanned] = useState(
    effective?.taskBudget?.executeAllPlanned ?? true
  )
  const [maxAiCallsInput, setMaxAiCallsInput] = useState<string>(
    effective?.taskBudget?.maxAiCalls ? String(effective.taskBudget.maxAiCalls) : ''
  )
  const [maxTotalTokensInput, setMaxTotalTokensInput] = useState<string>(
    effective?.taskBudget?.maxTotalTokens ? String(effective.taskBudget.maxTotalTokens) : ''
  )
  const [concurrency, setConcurrency] = useState<number>(
    effective?.taskBudget?.concurrency ?? DEFAULT_TASK_BUDGET_CONFIG.concurrency
  )
  const [requestIntervalMs, setRequestIntervalMs] = useState<number>(
    effective?.taskBudget?.requestIntervalMs ?? DEFAULT_TASK_BUDGET_CONFIG.requestIntervalMs
  )
  const [maxRetriesPerBatch, setMaxRetriesPerBatch] = useState<number>(
    effective?.taskBudget?.maxRetriesPerBatch ?? DEFAULT_TASK_BUDGET_CONFIG.maxRetriesPerBatch
  )
  const [batchTokenBudget, setBatchTokenBudget] = useState(effective?.batchTokenBudget ?? 3072)
  const [showAdvancedBudget, setShowAdvancedBudget] = useState(false)

  // 全群综合提炼配置
  const [minMessageCount, setMinMessageCount] = useState(
    effective?.comprehensiveConfig?.minMessageCount ?? DEFAULT_COMPREHENSIVE_CONFIG.minMessageCount
  )
  const [maxMembers, setMaxMembers] = useState(
    effective?.comprehensiveConfig?.maxMembers ?? DEFAULT_COMPREHENSIVE_CONFIG.maxMembers
  )
  const [onlyActiveMembers, setOnlyActiveMembers] = useState(
    effective?.comprehensiveConfig?.onlyActiveMembers ?? true
  )
  const [includeGroupMemory, setIncludeGroupMemory] = useState(
    effective?.comprehensiveConfig?.includeGroupMemory ?? true
  )
  const [blacklistSenderIds, setBlacklistSenderIds] = useState<string[]>(
    effective?.comprehensiveConfig?.blacklistSenderIds ?? []
  )

  const [excludedCandidateIds, setExcludedCandidateIds] = useState<string[]>([])
  const [showCandidateList, setShowCandidateList] = useState(false)
  const [showDiagnostics, setShowDiagnostics] = useState(false)
  const [preflight, setPreflight] = useState<GroupMemoryExtractPreflight | null>(null)
  const [preflightProgress, setPreflightProgress] = useState<GroupMemoryPreflightProgress | null>(
    null
  )
  const taskIdRef = useRef<string | null>(null)
  const [currentTask, setCurrentTask] = useState<GroupMemoryBackgroundTask | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [repairMessage, setRepairMessage] = useState<string | null>(null)

  const targetSubjectKey = subject.type === 'member' ? subject.senderId : '__group__'

  const syncFromTask = useCallback(
    (task: GroupMemoryBackgroundTask): void => {
      taskIdRef.current = task.taskId
      setCurrentTask(task)
      if (task.preflightProgress) setPreflightProgress(task.preflightProgress)
      if (task.preflight) setPreflight(task.preflight)
      if (task.error) setError(task.error)

      if (task.status === 'prechecking') {
        setStep('prechecking')
      } else if (task.status === 'ready') {
        setStep('preflight')
      } else if (
        task.status === 'queued' ||
        task.status === 'running' ||
        task.status === 'merging'
      ) {
        setStep('running')
      } else if (
        task.status === 'completed' ||
        task.status === 'completed_empty' ||
        task.status === 'partial' ||
        task.status === 'failed' ||
        task.status === 'budget_exhausted' ||
        task.status === 'paused' ||
        task.status === 'cancelled' ||
        task.status === 'interrupted'
      ) {
        setStep('result')
        onTaskFinished?.(task)
      }
    },
    [onTaskFinished]
  )

  // 打开弹窗时：优先恢复同一目标正在后台运行的预检或提炼任务（不丢进度、不重复扫描）
  useEffect(() => {
    if (!open) return
    const nextScope: GroupMemoryRefineScopeMode =
      initialTask?.scopeMode ?? (subject.type === 'group' ? 'group' : 'member')
    setScopeMode(nextScope)
    setRangePreset(effective?.rangePreset ?? '30d')
    setStrategy(effective?.strategy ?? 'smart')
    setDepth(effective?.depth ?? 'standard')
    setRefineTopics(
      effective?.refineTopics ??
        GROUP_MEMORY_REFINE_TOPICS.filter((t) => t.defaultEnabled).map((t) => t.key)
    )
    setGroupRefineTopics(
      effective?.groupRefineTopics ??
        GROUP_MEMORY_GROUP_REFINE_TOPICS.filter((t) => t.defaultEnabled).map((t) => t.key)
    )
    setCustomPrompt(effective?.customPrompt ?? '')
    setExcludedCandidateIds([])
    setShowCandidateList(false)
    setShowDiagnostics(false)
    setError(null)
    setRepairMessage(null)

    if (initialTask) {
      syncFromTask(initialTask)
      return
    }

    setStep('configure')
    setPreflight(null)
    setPreflightProgress(null)
    taskIdRef.current = null
    setCurrentTask(null)

    if (window.api.groupMemoryListBackgroundTasks) {
      void window.api
        .groupMemoryListBackgroundTasks(conversationKey)
        .then((tasks) => {
          const runningHit = tasks.find(
            (t) =>
              matchesTargetTask(t, conversationKey, nextScope, subject) &&
              isTaskActiveStatus(t.status)
          )
          if (runningHit) {
            syncFromTask(runningHit)
          }
        })
        .catch(() => undefined)
    }
  }, [open, conversationKey, subject.type, targetSubjectKey, initialTask?.taskId])

  useEffect(() => {
    if (!open) return
    const unsubs: Array<() => void> = []
    if (window.api.onGroupMemoryTaskUpdated) {
      unsubs.push(
        window.api.onGroupMemoryTaskUpdated((updated) => {
          if (
            taskIdRef.current === updated.taskId ||
            (!taskIdRef.current &&
              matchesTargetTask(updated, conversationKey, scopeMode, subject) &&
              isTaskActiveStatus(updated.status))
          ) {
            syncFromTask(updated)
          }
        })
      )
    }
    if (window.api.onGroupMemoryPreflightProgress) {
      unsubs.push(
        window.api.onGroupMemoryPreflightProgress((prog) => {
          if (
            prog.conversationKey === conversationKey &&
            (taskIdRef.current
              ? prog.taskId === taskIdRef.current
              : matchesTargetTask(prog, conversationKey, scopeMode, subject))
          ) {
            setPreflightProgress(prog)
          }
        })
      )
    }
    return () => {
      for (const fn of unsubs) fn()
    }
  }, [open, conversationKey, scopeMode, subject, syncFromTask])

  const customRangeMs = useMemo(() => {
    if (rangePreset !== 'custom') return { startMs: null, endMs: null }
    const startMs = customStart ? Date.parse(`${customStart}T00:00:00`) : NaN
    const endMs = customEnd ? Date.parse(`${customEnd}T23:59:59`) : NaN
    return {
      startMs: Number.isFinite(startMs) ? startMs : null,
      endMs: Number.isFinite(endMs) ? endMs : null
    }
  }, [rangePreset, customStart, customEnd])

  const resolvedSubject: GroupMemorySubject = useMemo(() => {
    if (scopeMode === 'group' || scopeMode === 'comprehensive') {
      return { type: 'group' }
    }
    return subject.type === 'member'
      ? subject
      : activeMember
        ? { type: 'member', senderId: activeMember.senderId }
        : { type: 'group' }
  }, [scopeMode, subject, activeMember])

  const buildRequest = useCallback(
    (overrides?: {
      excludedIds?: string[]
      forceRefreshPreflight?: boolean
      forceReanalyze?: boolean
    }): GroupMemoryExtractRequest => {
      const parsedMaxCalls = maxAiCallsInput.trim() ? Number(maxAiCallsInput) : null
      const parsedMaxTokens = maxTotalTokensInput.trim() ? Number(maxTotalTokensInput) : null
      return {
        conversationKey,
        subject: resolvedSubject,
        summarize: true,
        scopeMode,
        ...(scopeMode === 'member' && activeMember?.displayName
          ? { targetDisplayNameHint: activeMember.displayName }
          : {}),
        override: {
          rangePreset,
          customStartMs: customRangeMs.startMs,
          customEndMs: customRangeMs.endMs,
          strategy,
          depth,
          refineTopics,
          groupRefineTopics,
          customPrompt: customPrompt.trim(),
          ...(parsedMaxCalls && parsedMaxCalls > 0
            ? { maxAiCallsPerRun: Math.floor(parsedMaxCalls) }
            : {}),
          batchTokenBudget,
          taskBudget: {
            executeAllPlanned: parsedMaxCalls ? false : executeAllPlanned,
            maxAiCalls: parsedMaxCalls && parsedMaxCalls > 0 ? Math.floor(parsedMaxCalls) : null,
            maxTotalTokens:
              parsedMaxTokens && parsedMaxTokens > 0 ? Math.floor(parsedMaxTokens) : null,
            concurrency,
            requestIntervalMs,
            maxRetriesPerBatch
          },
          comprehensiveConfig: {
            minMessageCount,
            maxMembers,
            whitelistSenderIds: [],
            blacklistSenderIds,
            onlyActiveMembers,
            includeGroupMemory
          }
        },
        excludedCandidateIds: overrides?.excludedIds ?? excludedCandidateIds,
        ...(overrides?.forceRefreshPreflight ? { forceRefreshPreflight: true } : {}),
        ...(overrides?.forceReanalyze ? { forceReanalyze: true } : {})
      }
    },
    [
      conversationKey,
      resolvedSubject,
      scopeMode,
      rangePreset,
      customRangeMs.startMs,
      customRangeMs.endMs,
      strategy,
      depth,
      refineTopics,
      groupRefineTopics,
      customPrompt,
      maxAiCallsInput,
      maxTotalTokensInput,
      batchTokenBudget,
      executeAllPlanned,
      concurrency,
      requestIntervalMs,
      maxRetriesPerBatch,
      minMessageCount,
      maxMembers,
      blacklistSenderIds,
      onlyActiveMembers,
      includeGroupMemory,
      excludedCandidateIds
    ]
  )

  const persistConfigQuietly = async (): Promise<void> => {
    await window.api
      .groupMemorySaveSettings({
        scopeType: 'group',
        conversationKey,
        patch: {
          rangePreset,
          customStartMs: customRangeMs.startMs,
          customEndMs: customRangeMs.endMs,
          strategy,
          depth,
          refineTopics,
          groupRefineTopics,
          customPrompt: customPrompt.trim(),
          batchTokenBudget
        }
      })
      .catch(() => undefined)
  }

  const runPreflight = async (options?: {
    nextExcluded?: string[]
    forceRefresh?: boolean
  }): Promise<void> => {
    if (rangePreset === 'custom' && (!customRangeMs.startMs || !customRangeMs.endMs)) {
      setError('请选择完整的自定义开始与结束日期')
      return
    }
    setError(null)
    taskIdRef.current = null
    setCurrentTask(null)
    setPreflightProgress(null)
    setStep('prechecking')
    try {
      await persistConfigQuietly()
      const req = buildRequest({
        excludedIds: options?.nextExcluded,
        forceRefreshPreflight: options?.forceRefresh
      })
      if (window.api.groupMemoryStartPreflightTask) {
        const bgTask = await window.api.groupMemoryStartPreflightTask(req)
        const latest = await window.api.groupMemoryGetBackgroundTask?.(bgTask.taskId)
        syncFromTask(latest ?? bgTask)
      } else {
        const data = await window.api.groupMemoryPreflightExtract(req)
        setPreflight(data)
        setStep('preflight')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '本地预检失败')
      setStep('configure')
    }
  }

  const startRefine = async (): Promise<void> => {
    setError(null)
    setStep('running')
    try {
      const req = buildRequest()
      if (window.api.groupMemoryStartBackgroundExtractTask) {
        const bgTask = await window.api.groupMemoryStartBackgroundExtractTask({
          request: req,
          preflightTaskId: currentTask?.taskId
        })
        const latest = await window.api.groupMemoryGetBackgroundTask?.(bgTask.taskId)
        syncFromTask(latest ?? bgTask)
      } else {
        const res = await window.api.groupMemoryRunExtract({ request: req })
        setStep('result')
        void res
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '启动后台提炼任务失败')
      setStep('preflight')
    }
  }

  const toggleTopic = (key: GroupMemoryRefineTopicKey, checked: boolean): void => {
    setRefineTopics((prev) =>
      checked ? Array.from(new Set([...prev, key])) : prev.filter((item) => item !== key)
    )
  }

  const toggleGroupTopic = (key: GroupMemoryGroupRefineTopicKey, checked: boolean): void => {
    setGroupRefineTopics((prev) =>
      checked ? Array.from(new Set([...prev, key])) : prev.filter((item) => item !== key)
    )
  }

  const toggleCandidate = (unitId: string, keep: boolean): void => {
    const next = keep
      ? excludedCandidateIds.filter((id) => id !== unitId)
      : Array.from(new Set([...excludedCandidateIds, unitId]))
    setExcludedCandidateIds(next)
    void runPreflight({ nextExcluded: next })
  }

  const handleRepairHistory = async (): Promise<void> => {
    if (!window.api.groupMemoryRepairZeroOutputHistory) return
    const res = await window.api.groupMemoryRepairZeroOutputHistory({
      conversationKey,
      subject: scopeMode === 'comprehensive' ? undefined : resolvedSubject
    })
    setRepairMessage(
      res.resetMessageCount > 0 || res.clearedRunCount > 0
        ? `已修复 ${res.resetMessageCount} 条此前零产出的已跳过消息，可重新预检提炼。`
        : '未发现误标为零产出的历史消息。'
    )
  }

  const dialogTitleText =
    scopeMode === 'comprehensive'
      ? `全群综合提炼 · ${groupName}`
      : scopeMode === 'group'
        ? `提炼本群公共记忆 · ${groupName}`
        : `提炼成员记忆 · ${activeMember?.displayName || '群成员'} · ${groupName}`

  const isRunningTask = currentTask ? isTaskActiveStatus(currentTask.status) : false

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // 关闭弹窗绝不中断正在运行的后台预检或提炼任务！
        onOpenChange(next)
      }}
    >
      <DialogContent className="max-w-2xl" data-testid="gm-refine-dialog">
        <DialogHeader>
          <DialogTitle>
            <span className="gm-inline-title">
              <SparkleIcon size={16} className="gm-brand-icon" />
              {dialogTitleText}
            </span>
          </DialogTitle>
        </DialogHeader>

        {error ? <p className="gm-error-text">{error}</p> : null}
        {repairMessage ? <p className="gm-tip-box">{repairMessage}</p> : null}

        {step === 'configure' ? (
          <div className="gm-refine-body" data-testid="gm-refine-config-step">
            {/* 三大提炼范围选择器，彻底杜绝对象传错 */}
            <div className="gm-scope-mode-bar" role="radiogroup" aria-label="提炼范围">
              {activeMember ? (
                <button
                  type="button"
                  className={`gm-scope-mode-chip${scopeMode === 'member' ? ' is-active' : ''}`}
                  data-testid="gm-scope-mode-member"
                  onClick={() => setScopeMode('member')}
                >
                  <strong>当前成员提炼</strong>
                  <small>{activeMember.displayName}</small>
                </button>
              ) : null}
              <button
                type="button"
                className={`gm-scope-mode-chip${scopeMode === 'group' ? ' is-active' : ''}`}
                data-testid="gm-scope-mode-group"
                onClick={() => setScopeMode('group')}
              >
                <strong>本群公共记忆</strong>
                <small>群规 / 约定 / 群梗 / 结论</small>
              </button>
              <button
                type="button"
                className={`gm-scope-mode-chip${scopeMode === 'comprehensive' ? ' is-active' : ''}`}
                data-testid="gm-scope-mode-comprehensive"
                onClick={() => setScopeMode('comprehensive')}
              >
                <strong>全群综合提炼</strong>
                <small>单次扫描建全群与成员档案</small>
              </button>
            </div>

            {/* 明确展示提炼目标摘要卡片 */}
            <div className="gm-target-identity-card" data-testid="gm-refine-target-card">
              {scopeMode === 'member' && activeMember ? (
                <>
                  <div>
                    <span>提炼类型：</span>
                    <strong>提炼成员记忆（仅写入该成员在本群档案）</strong>
                  </div>
                  <div>
                    <span>群聊：{groupName}</span>
                    <span> · 成员：{activeMember.displayName}</span>
                    {activeMember.messageCount !== null ? (
                      <span> · 最近 30 天发言：{activeMember.messageCount} 条</span>
                    ) : null}
                  </div>
                </>
              ) : scopeMode === 'group' ? (
                <>
                  <div>
                    <span>提炼类型：</span>
                    <strong>提炼本群公共记忆（写入本群公共档案）</strong>
                  </div>
                  <div>
                    <span>
                      群聊：{groupName} · 聚焦群规、群内约定、常用梗、集体讨论结论与协作习惯
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <span>提炼类型：</span>
                    <strong>全群综合提炼（一次本地扫描，按成员身份分组严格隔离归属）</strong>
                  </div>
                  <div>
                    <span>
                      群聊：{groupName} · 个人喜好归个人档案，集体共识归本群记忆，绝不混写
                    </span>
                  </div>
                </>
              )}
            </div>

            <div className="gm-setting-grid">
              <label className="gm-field">
                <span>历史时间范围</span>
                <select
                  className="gm-select"
                  aria-label="历史时间范围"
                  value={rangePreset}
                  onChange={(e) => setRangePreset(e.target.value as GroupMemoryRangePreset)}
                >
                  {RANGE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="gm-field">
                <span>执行模式</span>
                <select
                  className="gm-select"
                  aria-label="提炼策略"
                  value={strategy}
                  onChange={(e) => setStrategy(e.target.value as GroupMemoryExtractStrategy)}
                >
                  <option value="smart">智能精选（高价值代表，省 Token）</option>
                  <option value="full">自动完整提炼（连续跑完全部合格消息）</option>
                  <option value="incremental">增量提炼（仅分析上次之后的新增消息）</option>
                </select>
              </label>
            </div>

            {rangePreset === 'custom' ? (
              <div className="gm-setting-grid">
                <label className="gm-field">
                  <span>开始日期</span>
                  <Input
                    type="date"
                    aria-label="自定义开始日期"
                    value={customStart}
                    onChange={(e) => setCustomStart(e.target.value)}
                  />
                </label>
                <label className="gm-field">
                  <span>结束日期</span>
                  <Input
                    type="date"
                    aria-label="自定义结束日期"
                    value={customEnd}
                    onChange={(e) => setCustomEnd(e.target.value)}
                  />
                </label>
              </div>
            ) : null}

            {scopeMode === 'comprehensive' ? (
              <div className="gm-preflight-card" data-testid="gm-comprehensive-config">
                <h4>全群综合筛选条件（单次扫描按成员分组）</h4>
                <div className="gm-setting-grid">
                  <label className="gm-field">
                    <span>最低发言数量门槛（条）</span>
                    <Input
                      type="number"
                      min={1}
                      max={5000}
                      value={minMessageCount}
                      onChange={(e) =>
                        setMinMessageCount(Math.max(1, Number(e.target.value) || 20))
                      }
                    />
                  </label>
                  <label className="gm-field">
                    <span>最多分析成员数量</span>
                    <Input
                      type="number"
                      min={1}
                      max={200}
                      value={maxMembers}
                      onChange={(e) => setMaxMembers(Math.max(1, Number(e.target.value) || 20))}
                    />
                  </label>
                </div>
                <div className="gm-inline-switches">
                  <label className="gm-inline-switch">
                    <Switch checked={onlyActiveMembers} onCheckedChange={setOnlyActiveMembers} />
                    <span>仅分析当前在群活跃成员</span>
                  </label>
                  <label className="gm-inline-switch">
                    <Switch checked={includeGroupMemory} onCheckedChange={setIncludeGroupMemory} />
                    <span>同时提炼本群公共记忆</span>
                  </label>
                </div>
                {allMembers.length > 0 ? (
                  <details className="gm-compact-details">
                    <summary>排除指定成员（已排除 {blacklistSenderIds.length} 人）</summary>
                    <div className="gm-topic-grid">
                      {allMembers.slice(0, 40).map((m) => (
                        <label key={m.senderId} className="gm-check-chip">
                          <Checkbox
                            checked={blacklistSenderIds.includes(m.senderId)}
                            onCheckedChange={(val) =>
                              setBlacklistSenderIds((prev) =>
                                val === true
                                  ? [...prev, m.senderId]
                                  : prev.filter((id) => id !== m.senderId)
                              )
                            }
                          />
                          <span>{m.displayName}</span>
                        </label>
                      ))}
                    </div>
                  </details>
                ) : null}
              </div>
            ) : null}

            <div className="gm-setting-grid">
              <label className="gm-field">
                <span>分析深度</span>
                <select
                  className="gm-select"
                  aria-label="分析深度"
                  value={depth}
                  onChange={(e) => setDepth(e.target.value as GroupMemoryDepth)}
                >
                  <option value="concise">
                    简洁（精选 ≤{GROUP_MEMORY_SMART_SELECT_BUDGETS.concise} 条 → 优先{' '}
                    {GROUP_MEMORY_DEPTH_LIMITS.concise} 条记忆）
                  </option>
                  <option value="standard">
                    标准（精选 ≤{GROUP_MEMORY_SMART_SELECT_BUDGETS.standard} 条 → 优先{' '}
                    {GROUP_MEMORY_DEPTH_LIMITS.standard} 条记忆）
                  </option>
                  <option value="deep">
                    深度（精选 ≤{GROUP_MEMORY_SMART_SELECT_BUDGETS.deep} 条 → 优先{' '}
                    {GROUP_MEMORY_DEPTH_LIMITS.deep} 条记忆）
                  </option>
                </select>
              </label>

              <div className="gm-field">
                <span>任务预算策略</span>
                <div className="gm-budget-quick-row">
                  <label className="gm-inline-switch">
                    <Switch
                      checked={executeAllPlanned}
                      onCheckedChange={(val) => {
                        setExecuteAllPlanned(val)
                        if (val) setMaxAiCallsInput('')
                      }}
                    />
                    <span>按预检计划自动连续执行到底</span>
                  </label>
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    onClick={() => setShowAdvancedBudget((v) => !v)}
                  >
                    {showAdvancedBudget ? '收起预算限制' : '自定义预算上限'}
                  </Button>
                </div>
              </div>
            </div>

            {showAdvancedBudget || !executeAllPlanned ? (
              <div className="gm-setting-grid" data-testid="gm-advanced-budget-panel">
                <label className="gm-field">
                  <span>最大 AI 调用次数（留空=按计划全跑）</span>
                  <Input
                    type="number"
                    min={1}
                    max={5000}
                    placeholder="例如 50"
                    value={maxAiCallsInput}
                    onChange={(e) => setMaxAiCallsInput(e.target.value)}
                  />
                </label>
                <label className="gm-field">
                  <span>最大 Token 消耗（留空=不限）</span>
                  <Input
                    type="number"
                    min={1000}
                    placeholder="例如 200000"
                    value={maxTotalTokensInput}
                    onChange={(e) => setMaxTotalTokensInput(e.target.value)}
                  />
                </label>
                <label className="gm-field">
                  <span>单批原文预算 / 失败重试次数</span>
                  <div className="gm-dual-inputs">
                    <Input
                      type="number"
                      min={1024}
                      max={8192}
                      value={batchTokenBudget}
                      onChange={(e) =>
                        setBatchTokenBudget(Math.max(1024, Number(e.target.value) || 3072))
                      }
                      title="单批原文 Token 预算"
                    />
                    <Input
                      type="number"
                      min={0}
                      max={5}
                      value={maxRetriesPerBatch}
                      onChange={(e) =>
                        setMaxRetriesPerBatch(Math.max(0, Math.min(5, Number(e.target.value) || 0)))
                      }
                      title="单批最大重试次数"
                    />
                  </div>
                </label>
                <label className="gm-field">
                  <span>并发数（默认 1 保守串行）/ 批次间隔(ms)</span>
                  <div className="gm-dual-inputs">
                    <Input
                      type="number"
                      min={1}
                      max={3}
                      value={concurrency}
                      onChange={(e) =>
                        setConcurrency(Math.max(1, Math.min(3, Number(e.target.value) || 1)))
                      }
                    />
                    <Input
                      type="number"
                      min={0}
                      max={5000}
                      value={requestIntervalMs}
                      onChange={(e) =>
                        setRequestIntervalMs(Math.max(0, Number(e.target.value) || 0))
                      }
                    />
                  </div>
                </label>
              </div>
            ) : null}

            {scopeMode === 'member' || scopeMode === 'comprehensive' ? (
              <div className="gm-field">
                <span>成员提炼内容模块</span>
                <div className="gm-topic-grid">
                  {GROUP_MEMORY_REFINE_TOPICS.map((topic) => (
                    <label key={topic.key} className="gm-check-chip">
                      <Checkbox
                        checked={refineTopics.includes(topic.key)}
                        onCheckedChange={(val) => toggleTopic(topic.key, val === true)}
                      />
                      <span>{topic.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            ) : null}

            {scopeMode === 'group' || (scopeMode === 'comprehensive' && includeGroupMemory) ? (
              <div className="gm-field">
                <span>本群公共记忆提炼模块</span>
                <div className="gm-topic-grid">
                  {GROUP_MEMORY_GROUP_REFINE_TOPICS.map((topic) => (
                    <label key={topic.key} className="gm-check-chip">
                      <Checkbox
                        checked={groupRefineTopics.includes(topic.key)}
                        onCheckedChange={(val) => toggleGroupTopic(topic.key, val === true)}
                      />
                      <span>{topic.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            ) : null}

            <label className="gm-field">
              <span>自定义提炼要求（可选）</span>
              <Textarea
                rows={2}
                maxLength={300}
                value={customPrompt}
                placeholder="例如：重点关注开发工具、测试设备与发版排期，不要记录日常闲聊段子"
                onChange={(e) => setCustomPrompt(e.target.value)}
              />
            </label>

            <div className="gm-tip-row">
              <span>
                关闭弹窗后任务会继续。重新打开可查看进度，预检完成后可复用缓存。退出应用会中断预检，提炼可从已保存的批次继续。
              </span>
              <Button type="button" variant="link" size="sm" onClick={handleRepairHistory}>
                修复零产出历史
              </Button>
            </div>
          </div>
        ) : null}

        {/* 10 阶段真实本地预检实时进度界面 */}
        {step === 'prechecking' ? (
          <div className="gm-refine-body" data-testid="gm-refine-prechecking-step">
            <div className="gm-progress-box">
              <div className="gm-preflight-row">
                <strong>正在进行本地预检（零 AI 消耗）</strong>
                <span>
                  {preflightProgress?.percent !== null && preflightProgress?.percent !== undefined
                    ? `进度 ${preflightProgress.percent}%`
                    : '正在流式扫描'}
                </span>
              </div>

              {preflightProgress?.percent !== null && preflightProgress?.percent !== undefined ? (
                <Progress value={Math.max(4, preflightProgress.percent)} />
              ) : (
                <div className="gm-indeterminate-bar" />
              )}

              <p className="gm-task-phase">
                当前阶段（{preflightProgress?.stageIndex ?? 1}/
                {preflightProgress?.totalStages ?? 10}）：
                {preflightProgress?.stageLabel ||
                  currentTask?.currentPhaseLabel ||
                  '正在读取数据库…'}
              </p>

              <div className="gm-funnel-grid">
                <div className="gm-funnel-item">
                  <span>已扫描消息</span>
                  <strong>
                    {(preflightProgress?.scannedMessages ?? 0).toLocaleString()}
                    {preflightProgress?.totalMessages
                      ? ` / ${preflightProgress.totalMessages.toLocaleString()}`
                      : ' 条'}
                  </strong>
                </div>
                <div className="gm-funnel-item">
                  <span>目标范围发言</span>
                  <strong>{(preflightProgress?.memberMessages ?? 0).toLocaleString()} 条</strong>
                </div>
                <div className="gm-funnel-item">
                  <span>已过滤无效消息</span>
                  <strong>{(preflightProgress?.filteredMessages ?? 0).toLocaleString()} 条</strong>
                </div>
                <div className="gm-funnel-item is-highlight">
                  <span>有效候选消息</span>
                  <strong>{(preflightProgress?.validCandidates ?? 0).toLocaleString()} 条</strong>
                </div>
                <div className="gm-funnel-item">
                  <span>已用时间</span>
                  <strong>{formatTaskDuration(preflightProgress?.elapsedMs ?? 0)}</strong>
                </div>
                <div className="gm-funnel-item">
                  <span>预计剩余</span>
                  <strong>
                    {preflightProgress?.estimatedRemainingMs !== null &&
                    preflightProgress?.estimatedRemainingMs !== undefined
                      ? formatTaskDuration(preflightProgress.estimatedRemainingMs)
                      : '统计中'}
                  </strong>
                </div>
              </div>

              <p className="gm-tip-box">
                任务将在后台继续运行，即使现在关闭此弹窗也不会中断计算，下次打开直接恢复结果。
              </p>
            </div>
          </div>
        ) : null}

        {/* 本地预检结果与计划确认页 */}
        {step === 'preflight' && preflight ? (
          <div className="gm-refine-body" data-testid="gm-refine-preflight-step">
            <div className="gm-preflight-sections">
              <div className="gm-preflight-card">
                <div className="gm-preflight-row">
                  <h4>提炼对象与缓存状态</h4>
                  <Button
                    variant="link"
                    size="sm"
                    data-testid="gm-force-refresh-preflight-btn"
                    onClick={() => void runPreflight({ forceRefresh: true })}
                  >
                    重新预检
                  </Button>
                </div>
                <div className="gm-preflight-row">
                  <span>群聊 / 目标</span>
                  <strong>
                    {preflight.groupName} · {preflight.targetDisplayName}
                  </strong>
                </div>
                <div className="gm-preflight-row">
                  <span>时间范围 / 模式</span>
                  <strong>
                    {RANGE_LABELS[preflight.rangePreset]} ·{' '}
                    {preflight.strategy === 'smart'
                      ? '智能精选'
                      : preflight.strategy === 'incremental'
                        ? '增量提炼'
                        : '自动完整提炼'}
                    （{DEPTH_LABELS[preflight.depth]}）
                    {preflight.fromCache ? ' · 已命中预检缓存' : ''}
                  </strong>
                </div>
              </div>

              {preflight.comprehensiveSummary ? (
                <div className="gm-preflight-card">
                  <h4>全群单遍扫描分组概览</h4>
                  <p className="gm-muted-text">
                    达标成员 {preflight.comprehensiveSummary.eligibleMembers.length} 人
                    {preflight.comprehensiveSummary.includeGroupMemory
                      ? `，另含本群公共候选 ${preflight.comprehensiveSummary.groupCandidateCount} 条`
                      : ''}
                  </p>
                  <div className="gm-member-mini-tags">
                    {preflight.comprehensiveSummary.eligibleMembers.slice(0, 12).map((m) => (
                      <span key={m.senderId} className="gm-scope-badge">
                        {m.displayName}（{m.messageCount}→{m.selectedCount}条）
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="gm-preflight-card" data-testid="gm-preflight-funnel">
                <h4>数据分析（零 AI 调用）</h4>
                <div className="gm-funnel-grid">
                  <div className="gm-funnel-item">
                    <span>群聊总消息</span>
                    <strong>{preflight.groupTotalMessages.toLocaleString()} 条</strong>
                  </div>
                  <div className="gm-funnel-item">
                    <span>目标范围发言</span>
                    <strong>{preflight.memberTotalMessages.toLocaleString()} 条</strong>
                  </div>
                  <div className="gm-funnel-item">
                    <span>本地过滤</span>
                    <strong>{preflight.filteredOutCount.toLocaleString()} 条</strong>
                  </div>
                  <div className="gm-funnel-item">
                    <span>增量跳过已分析</span>
                    <strong>{preflight.alreadyAnalyzedCount.toLocaleString()} 条</strong>
                  </div>
                  <div className="gm-funnel-item">
                    <span>有效候选总量</span>
                    <strong>{preflight.validCandidateCount.toLocaleString()} 条</strong>
                  </div>
                  <div className="gm-funnel-item is-highlight">
                    <span>计划连续分析</span>
                    <strong>{preflight.selectedForAiCount.toLocaleString()} 条</strong>
                  </div>
                  <div className="gm-funnel-item">
                    <span>未纳入本次历史</span>
                    <strong>{preflight.remainingUnanalyzedCount.toLocaleString()} 条</strong>
                  </div>
                </div>
              </div>

              <div className="gm-preflight-card" data-testid="gm-preflight-cost">
                <h4>任务总预算与 AI 消耗预估（确认后自动连续执行，无需逐轮点击）</h4>
                <div className="gm-preflight-row">
                  <span>当前模型及服务商</span>
                  <strong>
                    {preflight.destination.configured
                      ? `${preflight.destination.providerName} / ${preflight.destination.modelName}${
                          preflight.destination.willSendExternal ? '（远端服务）' : '（本机服务）'
                        }`
                      : '尚未配置可用模型'}
                  </strong>
                </div>
                <div className="gm-preflight-row">
                  <span>预计 AI 批次 / 耗时</span>
                  <strong>
                    共 {preflight.estimatedBatches} 批 · 约{' '}
                    {formatTaskDuration((preflight.estimatedDurationSec ?? 5) * 1000)}
                  </strong>
                </div>
                <div className="gm-preflight-row">
                  <span>预计输入 / 输出</span>
                  <strong>
                    约 {preflight.estimatedInputTokens.toLocaleString()} /{' '}
                    {preflight.estimatedOutputTokens.toLocaleString()} Tokens
                  </strong>
                </div>
                <div className="gm-preflight-row">
                  <span>最后整理印象</span>
                  <strong>
                    预算内另计，最多{' '}
                    {scopeMode === 'comprehensive'
                      ? (preflight.comprehensiveSummary?.eligibleMembers.length ?? maxMembers) +
                        (includeGroupMemory ? 1 : 0)
                      : 1}{' '}
                    次，每次约 1,500～5,100 Token
                  </strong>
                </div>
                <div className="gm-preflight-row">
                  <span>提取费用</span>
                  <strong>{preflight.estimatedCostLabel}</strong>
                </div>
                {preflight.coverageGaps.map((gap, i) => (
                  <p key={i} className="gm-warning-text">
                    {gap}
                  </p>
                ))}
              </div>
            </div>

            {preflight.previewCandidates.length > 0 ? (
              <div className="gm-candidate-review">
                <div className="gm-preflight-row">
                  <span className="gm-inline-title">
                    <LockIcon size={13} />
                    即将提交给 AI 的脱敏消息（预览前 {preflight.previewCandidates.length}{' '}
                    条，可手动取消排除）
                  </span>
                  <Button
                    variant="link"
                    size="sm"
                    data-testid="gm-toggle-candidates-btn"
                    onClick={() => setShowCandidateList((prev) => !prev)}
                  >
                    {showCandidateList ? '收起列表' : '查看并筛选消息'}
                  </Button>
                </div>
                {showCandidateList ? (
                  <div className="gm-candidate-list">
                    {preflight.previewCandidates.map((cand) => (
                      <label key={cand.unitId} className="gm-candidate-row">
                        <Checkbox
                          checked={!excludedCandidateIds.includes(cand.unitId)}
                          onCheckedChange={(val) => toggleCandidate(cand.unitId, val === true)}
                        />
                        <div className="gm-candidate-text">
                          <small>
                            {cand.atLabel} · {cand.bucketLabel}
                            {cand.topicHint ? ` · ${cand.topicHint}` : ''} · 评分 {cand.score}
                            {cand.hasSemanticShift ? ' · 变化信号' : ''}
                          </small>
                          <span>{cand.text}</span>
                        </div>
                      </label>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="gm-tip-box">
                当前范围内没有新增待分析的有效消息，点击开始将立即完成且 AI 调用次数为 0。
              </p>
            )}
          </div>
        ) : null}

        {/* 完整实时 AI 连续提炼进度界面 */}
        {step === 'running' && currentTask ? (
          <div className="gm-refine-body" data-testid="gm-refine-running-step">
            <div className="gm-progress-box">
              <div className="gm-preflight-row">
                <strong>正在提炼记忆</strong>
                <span>
                  总体进度 {currentTask.percent !== null ? `${currentTask.percent}%` : '准备中'}
                </span>
              </div>

              <Progress value={Math.max(3, currentTask.percent ?? 5)} />

              <p className="gm-task-phase">{currentTask.currentPhaseLabel}</p>

              <div className="gm-funnel-grid">
                <div className="gm-funnel-item">
                  <span>已完成批次</span>
                  <strong>
                    {currentTask.processedBatches} / {currentTask.totalBatches}
                  </strong>
                </div>
                <div className="gm-funnel-item">
                  <span>已分析消息</span>
                  <strong>
                    {currentTask.analyzedMessages.toLocaleString()} /{' '}
                    {currentTask.plannedMessages.toLocaleString()}
                  </strong>
                </div>
                <div className="gm-funnel-item">
                  <span>剩余计划消息</span>
                  <strong>{currentTask.remainingMessages.toLocaleString()} 条</strong>
                </div>
                <div className="gm-funnel-item is-highlight">
                  <span>新增记忆</span>
                  <strong>{currentTask.createdCount} 条</strong>
                </div>
                <div className="gm-funnel-item">
                  <span>补充记忆</span>
                  <strong>{currentTask.updatedCount} 条</strong>
                </div>
                <div className="gm-funnel-item">
                  <span>更新 / 冲突</span>
                  <strong>{currentTask.evolvedCount + currentTask.conflictCount} 条</strong>
                </div>
                <div className="gm-funnel-item">
                  <span>重复记忆</span>
                  <strong>{currentTask.duplicateCount} 条</strong>
                </div>
                <div className="gm-funnel-item is-highlight">
                  <span>新记忆</span>
                  <strong>{currentTask.pendingReviewCount} 条</strong>
                </div>
                <div className="gm-funnel-item">
                  <span>AI 调用</span>
                  <strong>{currentTask.callsUsed} 次</strong>
                </div>
                <div className="gm-funnel-item">
                  <span>Token 消耗</span>
                  <strong>{currentTask.tokensUsed.toLocaleString()}</strong>
                </div>
                <div className="gm-funnel-item">
                  <span>已用时间</span>
                  <strong>{formatTaskDuration(currentTask.elapsedMs)}</strong>
                </div>
                <div className="gm-funnel-item">
                  <span>预计剩余</span>
                  <strong>{formatTaskDuration(currentTask.estimatedRemainingMs)}</strong>
                </div>
              </div>

              <p className="gm-tip-box">
                任务将在后台继续运行，每个批次生成的记忆已实时写入档案，可点击「后台运行」一边浏览档案一边等待完成。
              </p>
            </div>
          </div>
        ) : null}

        {/* 结果、空结果、预算暂停与异常诊断恢复页 */}
        {step === 'result' && currentTask ? (
          <div className="gm-refine-body" data-testid="gm-refine-result-step">
            <div className="gm-preflight-card">
              <div className="gm-preflight-row">
                <h4>{TASK_STATUS_LABELS[currentTask.status] || '提炼结束'}</h4>
                <Button
                  variant="link"
                  size="sm"
                  data-testid="gm-toggle-diagnostics-btn"
                  onClick={() => setShowDiagnostics((v) => !v)}
                >
                  {showDiagnostics ? '收起诊断详情' : '查看分析详情'}
                </Button>
              </div>
              <p className="gm-muted-text">{currentTask.currentPhaseLabel}</p>

              <div className="gm-funnel-grid">
                <div className="gm-funnel-item is-highlight">
                  <span>新增记忆</span>
                  <strong>{currentTask.createdCount} 条</strong>
                </div>
                <div className="gm-funnel-item">
                  <span>补充记忆</span>
                  <strong>{currentTask.updatedCount} 条</strong>
                </div>
                <div className="gm-funnel-item">
                  <span>演化更新</span>
                  <strong>{currentTask.evolvedCount} 条</strong>
                </div>
                <div className="gm-funnel-item">
                  <span>重复记忆</span>
                  <strong>{currentTask.duplicateCount} 条</strong>
                </div>
                <div className="gm-funnel-item">
                  <span>冲突记忆</span>
                  <strong>{currentTask.conflictCount} 条</strong>
                </div>
                <div className="gm-funnel-item">
                  <span>建议标签</span>
                  <strong>{currentTask.newTagCount} 个</strong>
                </div>
                <div className="gm-funnel-item">
                  <span>AI 调用</span>
                  <strong>{currentTask.callsUsed} 次</strong>
                </div>
                <div className="gm-funnel-item">
                  <span>Token 消耗</span>
                  <strong>{currentTask.tokensUsed.toLocaleString()}</strong>
                </div>
                <div className="gm-funnel-item">
                  <span>提炼耗时</span>
                  <strong>{formatTaskDuration(currentTask.elapsedMs)}</strong>
                </div>
              </div>

              {currentTask.unselectedHistoryMessages > 0 ? (
                <p className="gm-muted-text">
                  本次智能精选之外还有 {currentTask.unselectedHistoryMessages.toLocaleString()}{' '}
                  条历史候选未参与 AI 分析，如需全量覆盖可切换「自动完整提炼」。
                </p>
              ) : null}

              {showDiagnostics ? (
                <TaskDiagnosticsPanel diagnostics={currentTask.diagnostics} />
              ) : null}
            </div>

            {currentTask.status === 'completed_empty' ? (
              <div className="gm-tip-box">
                本次已正常分析 {currentTask.analyzedMessages}{' '}
                条有效消息，模型未发现符合当前分类要求的长期记忆。可尝试调整提炼分类或扩大时间范围。
              </div>
            ) : (
              <p className="gm-tip-box">
                重点内容已收进档案。展开更多记忆，可以查看原文、纠正或删除。
              </p>
            )}
          </div>
        ) : null}

        <DialogFooter>
          {step === 'configure' ? (
            <>
              <Button
                variant="ghost"
                onClick={() => {
                  onOpenChange(false)
                  onOpenSettings()
                }}
              >
                模型与高级设置
              </Button>
              <span className="gm-spacer" />
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button
                variant="default"
                disabled={
                  (scopeMode === 'member' && refineTopics.length === 0) ||
                  (scopeMode === 'group' && groupRefineTopics.length === 0)
                }
                data-testid="gm-run-preflight-btn"
                onClick={() => void runPreflight()}
              >
                下一步：本地预检
              </Button>
            </>
          ) : null}

          {step === 'prechecking' ? (
            <>
              <Button
                variant="ghost"
                onClick={() => {
                  if (currentTask) {
                    void window.api.groupMemoryCancelBackgroundTask(currentTask.taskId)
                  }
                  setStep('configure')
                }}
              >
                取消预检
              </Button>
              <span className="gm-spacer" />
              <Button
                variant="default"
                data-testid="gm-precheck-run-bg-btn"
                onClick={() => onOpenChange(false)}
              >
                后台运行
              </Button>
            </>
          ) : null}

          {step === 'preflight' ? (
            <>
              <Button variant="outline" onClick={() => setStep('configure')}>
                调整配置
              </Button>
              <span className="gm-spacer" />
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                关闭
              </Button>
              <Button
                variant="default"
                disabled={!preflight || !preflight.destination.configured}
                data-testid="gm-start-refine-btn"
                onClick={() => void startRefine()}
              >
                开始连续提炼
              </Button>
            </>
          ) : null}

          {step === 'running' && currentTask ? (
            <>
              <Button
                variant="ghost"
                data-testid="gm-cancel-running-btn"
                onClick={() => {
                  void window.api.groupMemoryCancelBackgroundTask(currentTask.taskId)
                }}
              >
                取消任务
              </Button>
              <Button
                variant="outline"
                data-testid="gm-pause-running-btn"
                onClick={() => {
                  void window.api.groupMemoryPauseBackgroundTask(currentTask.taskId)
                }}
              >
                暂停任务
              </Button>
              <span className="gm-spacer" />
              <Button
                variant="default"
                data-testid="gm-run-in-background-btn"
                onClick={() => onOpenChange(false)}
              >
                后台运行（查看已生成记忆）
              </Button>
            </>
          ) : null}

          {step === 'result' && currentTask ? (
            <>
              <Button variant="outline" onClick={() => setStep('configure')}>
                调整范围 / 分类
              </Button>
              {currentTask.canRetryFailed && !isRunningTask ? (
                <Button
                  variant="outline"
                  data-testid="gm-retry-failed-batches-btn"
                  onClick={async () => {
                    const resumed = await window.api.groupMemoryResumeBackgroundTask({
                      taskId: currentTask.taskId,
                      retryFailedOnly: true
                    })
                    syncFromTask(resumed)
                  }}
                >
                  重试失败批次 ({currentTask.failedBatchCount})
                </Button>
              ) : null}
              {currentTask.canResume && !isRunningTask ? (
                <Button
                  variant="outline"
                  data-testid="gm-resume-task-btn"
                  onClick={async () => {
                    const resumed = await window.api.groupMemoryResumeBackgroundTask({
                      taskId: currentTask.taskId,
                      ...(currentTask.status === 'budget_exhausted'
                        ? { additionalAiCalls: 50 }
                        : {})
                    })
                    syncFromTask(resumed)
                  }}
                >
                  {currentTask.status === 'budget_exhausted' ? '追加预算并继续' : '继续剩余任务'}
                </Button>
              ) : null}
              <span className="gm-spacer" />
              <Button
                variant="default"
                data-testid="gm-finish-refine-btn"
                onClick={() => {
                  onTaskFinished?.(currentTask)
                  onOpenChange(false)
                }}
              >
                返回查看档案
              </Button>
            </>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
