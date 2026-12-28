import React, { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  GroupMemoryBackgroundTask,
  GroupMemoryBackgroundTaskStatus,
  GroupMemorySubject,
  GroupMemoryTaskDiagnostics,
  GroupMemoryTaskNotification
} from '../../../../shared/group-memory'
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Progress
} from '../../components/ui'
import { SparkleIcon } from './icons'

export const TASK_STATUS_LABELS: Record<GroupMemoryBackgroundTaskStatus, string> = {
  pending: '等待中',
  prechecking: '本地预检中',
  ready: '预检就绪',
  queued: '队列等待中',
  running: 'AI 提炼中',
  merging: '合并归纳中',
  paused: '已暂停',
  budget_exhausted: '已达预算上限',
  completed: '已完成',
  completed_empty: '已完成（无匹配记忆）',
  partial: '部分完成（含失败批次）',
  failed: '提炼失败',
  cancelled: '已取消',
  interrupted: '上次退出中断（可继续）'
}

export function isTaskActiveStatus(status: GroupMemoryBackgroundTaskStatus): boolean {
  return (
    status === 'prechecking' ||
    status === 'queued' ||
    status === 'running' ||
    status === 'merging'
  )
}

export function formatTaskDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '计算中'
  if (ms < 1000) return `${Math.round(ms)} 毫秒`
  const sec = Math.round(ms / 1000)
  if (sec < 60) return `${sec} 秒`
  const m = Math.floor(sec / 60)
  const s = sec % 60
  if (m < 60) return `${m} 分 ${s} 秒`
  const h = Math.floor(m / 60)
  return `${h} 小时 ${m % 60} 分`
}

export function TaskDiagnosticsPanel({
  diagnostics
}: {
  diagnostics: GroupMemoryTaskDiagnostics
}): React.ReactElement {
  const reasonEntries = Object.entries(diagnostics.filterReasons || {})
  return (
    <div className="gm-diag-box" data-testid="gm-task-diagnostics">
      <div className="gm-diag-grid">
        <div>
          <span>原始扫描消息</span>
          <strong>{diagnostics.rawScannedCount.toLocaleString()}</strong>
        </div>
        <div>
          <span>初筛范围消息</span>
          <strong>{diagnostics.preliminaryFilteredCount.toLocaleString()}</strong>
        </div>
        <div>
          <span>提交 AI 单元</span>
          <strong>{diagnostics.submittedToAiCount.toLocaleString()}</strong>
        </div>
        <div>
          <span>AI 实际调用</span>
          <strong>{diagnostics.aiActualCalls} 次</strong>
        </div>
        <div>
          <span>AI 原始返回</span>
          <strong>{diagnostics.aiRawReturnCount} 条</strong>
        </div>
        <div>
          <span>JSON 解析成功</span>
          <strong>
            {diagnostics.jsonParseSuccessCount} 批
            {diagnostics.jsonParseFailCount > 0
              ? `（失败 ${diagnostics.jsonParseFailCount} 批）`
              : ''}
          </strong>
        </div>
        <div>
          <span>Schema 校验通过</span>
          <strong>{diagnostics.schemaValidCount} 条</strong>
        </div>
        <div>
          <span>证据核验通过</span>
          <strong>{diagnostics.evidenceValidCount} 条</strong>
        </div>
        <div>
          <span>被过滤条目</span>
          <strong>{diagnostics.filteredItemCount} 条</strong>
        </div>
        <div>
          <span>重复归并</span>
          <strong>{diagnostics.duplicateCount} 条</strong>
        </div>
        <div>
          <span>数据库写入</span>
          <strong>{diagnostics.dbWrittenCount} 条</strong>
        </div>
        <div>
          <span>当前档案可见</span>
          <strong>{diagnostics.frontendVisibleCount} 条</strong>
        </div>
      </div>
      {reasonEntries.length > 0 ? (
        <p className="gm-muted-text">
          过滤原因分布：
          {reasonEntries.map(([k, v]) => `${k}=${v}`).join('，')}
        </p>
      ) : null}
      {diagnostics.autoPauseReason ? (
        <p className="gm-warning-text">{diagnostics.autoPauseReason}</p>
      ) : null}
    </div>
  )
}

export interface GroupMemoryGlobalTaskBarProps {
  dbReady: boolean
  onNavigateToTarget: (payload: {
    conversationKey: string
    subject: GroupMemorySubject
    scopeMode: GroupMemoryBackgroundTask['scopeMode']
  }) => void
}

export function GroupMemoryGlobalTaskBar({
  dbReady,
  onNavigateToTarget
}: GroupMemoryGlobalTaskBarProps): React.ReactElement | null {
  const [tasks, setTasks] = useState<GroupMemoryBackgroundTask[]>([])
  const [dialogOpen, setDialogOpen] = useState(false)
  const [latestNotice, setLatestNotice] = useState<GroupMemoryTaskNotification | null>(null)
  const [expandedDiagTaskId, setExpandedDiagTaskId] = useState<string | null>(null)

  const reloadTasks = useCallback(async (): Promise<void> => {
    if (!dbReady || !window.api.groupMemoryListBackgroundTasks) return
    try {
      const list = await window.api.groupMemoryListBackgroundTasks()
      setTasks(list)
    } catch {
      // 尚未连接账号时静默忽略
    }
  }, [dbReady])

  useEffect(() => {
    void reloadTasks()
  }, [reloadTasks])

  useEffect(() => {
    if (!window.api.onGroupMemoryTaskUpdated) return
    return window.api.onGroupMemoryTaskUpdated((updated) => {
      setTasks((prev) => {
        const idx = prev.findIndex((t) => t.taskId === updated.taskId)
        if (idx < 0) return [updated, ...prev]
        const copy = [...prev]
        copy[idx] = updated
        return copy
      })
    })
  }, [])

  useEffect(() => {
    if (!window.api.onGroupMemoryTaskNotification) return
    return window.api.onGroupMemoryTaskNotification((notif) => {
      setLatestNotice(notif)
    })
  }, [])

  const activeTasks = useMemo(
    () => tasks.filter((t) => isTaskActiveStatus(t.status)),
    [tasks]
  )
  const attentionTasks = useMemo(
    () =>
      tasks.filter(
        (t) =>
          t.status === 'paused' ||
          t.status === 'budget_exhausted' ||
          t.status === 'partial' ||
          t.status === 'failed' ||
          t.status === 'interrupted'
      ),
    [tasks]
  )

  const primaryActive = activeTasks[0] ?? null

  if (!dbReady || (tasks.length === 0 && !latestNotice)) {
    return null
  }

  const badgeText = primaryActive
    ? `群记忆 · ${primaryActive.status === 'prechecking' ? '预检中' : '提炼中'}${
        primaryActive.percent !== null ? ` ${Math.round(primaryActive.percent)}%` : ''
      }${activeTasks.length > 1 ? ` (+${activeTasks.length - 1})` : ''}`
    : attentionTasks.length > 0
      ? `群记忆任务 · ${attentionTasks.length} 项待继续`
      : `群记忆任务 (${tasks.length})`

  return (
    <>
      <div className="gm-global-task-slot">
        {latestNotice ? (
          <div className="gm-global-notice-pill" data-testid="gm-global-task-notice">
            <span>{latestNotice.title}</span>
            <button
              type="button"
              className="gm-notice-jump-btn"
              onClick={() => {
                const n = latestNotice
                setLatestNotice(null)
                onNavigateToTarget({
                  conversationKey: n.conversationKey,
                  subject: n.subject,
                  scopeMode: n.scopeMode
                })
              }}
            >
              查看结果
            </button>
            <button
              type="button"
              className="gm-notice-close-btn"
              aria-label="关闭通知"
              onClick={() => setLatestNotice(null)}
            >
              ×
            </button>
          </div>
        ) : null}

        <button
          type="button"
          className={`gm-global-task-pill${primaryActive ? ' is-running' : ''}`}
          data-testid="gm-global-task-center-btn"
          onClick={() => {
            void reloadTasks()
            setDialogOpen(true)
          }}
        >
          <SparkleIcon size={13} />
          <span>{badgeText}</span>
        </button>
      </div>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-3xl" data-testid="gm-task-center-dialog">
          <DialogHeader>
            <DialogTitle>
              <span className="gm-inline-title">
                <SparkleIcon size={16} className="gm-brand-icon" />
                群记忆后台任务中心
              </span>
            </DialogTitle>
          </DialogHeader>

          <div className="gm-task-center-body">
            {tasks.length === 0 ? (
              <p className="gm-muted-text">当前没有后台提炼任务记录。</p>
            ) : (
              tasks.map((task) => {
                const produced =
                  task.createdCount + task.updatedCount + task.evolvedCount + task.conflictCount
                const active = isTaskActiveStatus(task.status)
                const scopeLabel =
                  task.scopeMode === 'comprehensive'
                    ? '全群综合提炼'
                    : task.scopeMode === 'group'
                      ? '本群公共记忆'
                      : '成员档案提炼'
                const strategyLabel =
                  task.strategy === 'full'
                    ? '自动完整提炼'
                    : task.strategy === 'incremental'
                      ? '增量提炼'
                      : '智能精选'

                return (
                  <div
                    key={task.taskId}
                    className="gm-task-card"
                    data-testid={`gm-task-item-${task.taskId}`}
                  >
                    <div className="gm-task-card-head">
                      <div>
                        <strong>
                          {task.groupName} · {task.targetDisplayName}
                        </strong>
                        <small>
                          {scopeLabel} · {strategyLabel} · 开始于{' '}
                          {new Date(task.startedAtMs).toLocaleTimeString('zh-CN', {
                            hour12: false
                          })}
                        </small>
                      </div>
                      <span className={`gm-task-status-badge status-${task.status}`}>
                        {TASK_STATUS_LABELS[task.status] || task.status}
                      </span>
                    </div>

                    <div className="gm-task-progress-row">
                      {task.percent !== null ? (
                        <Progress value={Math.max(2, Math.min(100, task.percent))} />
                      ) : (
                        <div className="gm-indeterminate-bar" />
                      )}
                      <span className="gm-task-pct">
                        {task.percent !== null ? `${task.percent}%` : '扫描中'}
                      </span>
                    </div>

                    <p className="gm-task-phase">{task.currentPhaseLabel}</p>

                    <div className="gm-task-metrics">
                      <span>
                        批次 {task.processedBatches}/{task.totalBatches}
                      </span>
                      <span>
                        已分析 {task.analyzedMessages}/{task.plannedMessages} 条
                      </span>
                      <span>生成记忆 {produced} 条</span>
                      <span>AI 调用 {task.callsUsed} 次</span>
                      <span>Token {task.tokensUsed.toLocaleString()}</span>
                      <span>耗时 {formatTaskDuration(task.elapsedMs)}</span>
                    </div>

                    {expandedDiagTaskId === task.taskId ? (
                      <TaskDiagnosticsPanel diagnostics={task.diagnostics} />
                    ) : null}

                    <div className="gm-task-actions">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setExpandedDiagTaskId((prev) =>
                            prev === task.taskId ? null : task.taskId
                          )
                        }
                      >
                        {expandedDiagTaskId === task.taskId ? '收起诊断' : '诊断统计'}
                      </Button>

                      <span className="gm-spacer" />

                      {active ? (
                        <Button
                          size="sm"
                          variant="outline"
                          data-testid={`gm-task-pause-${task.taskId}`}
                          onClick={async () => {
                            await window.api.groupMemoryPauseBackgroundTask(task.taskId)
                            await reloadTasks()
                          }}
                        >
                          暂停
                        </Button>
                      ) : null}

                      {task.canRetryFailed && !active ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={async () => {
                            await window.api.groupMemoryResumeBackgroundTask({
                              taskId: task.taskId,
                              retryFailedOnly: true
                            })
                            await reloadTasks()
                          }}
                        >
                          重试失败批次 ({task.failedBatchCount})
                        </Button>
                      ) : null}

                      {task.canResume && !active ? (
                        <Button
                          size="sm"
                          variant="outline"
                          data-testid={`gm-task-resume-${task.taskId}`}
                          onClick={async () => {
                            await window.api.groupMemoryResumeBackgroundTask({
                              taskId: task.taskId,
                              ...(task.status === 'budget_exhausted'
                                ? { additionalAiCalls: 50 }
                                : {})
                            })
                            await reloadTasks()
                          }}
                        >
                          {task.status === 'budget_exhausted' ? '追加预算并继续' : '继续'}
                        </Button>
                      ) : null}

                      {active || task.canResume ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          data-testid={`gm-task-cancel-${task.taskId}`}
                          onClick={async () => {
                            await window.api.groupMemoryCancelBackgroundTask(task.taskId)
                            await reloadTasks()
                          }}
                        >
                          取消
                        </Button>
                      ) : null}

                      <Button
                        size="sm"
                        variant="default"
                        data-testid={`gm-task-view-${task.taskId}`}
                        onClick={() => {
                          setDialogOpen(false)
                          onNavigateToTarget({
                            conversationKey: task.conversationKey,
                            subject: task.subject,
                            scopeMode: task.scopeMode
                          })
                        }}
                      >
                        查看结果
                      </Button>
                    </div>
                  </div>
                )
              })
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
