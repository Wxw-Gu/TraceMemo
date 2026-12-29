import { useState } from 'react'
import type { GroupMemoryBackgroundTask as Task } from '../../../../shared/group-memory'
import { Button } from '../../components/ui'

export function TaskUsage({ task: t }: { task: Task }) {
  const d = t.diagnostics
  return (
    <>
      <p>
        已分析消息单元 {t.analyzedMessages.toLocaleString()} / {t.plannedMessages.toLocaleString()}{' '}
        · 已发现候选记忆 {t.pendingReviewCount} 条
      </p>
      {!!d.summaryTotal && (
        <p>
          档案整理 {d.summariesDone ?? 0} / {d.summaryTotal}
        </p>
      )}
      <details className="my-2 text-sm leading-6">
        <summary className="cursor-pointer">查看详细统计</summary>
        <p>
          原始消息 {d.rawScannedCount} 条 · 提炼批次 {t.processedBatches}/{t.totalBatches} · 剩余{' '}
          {t.remainingMessages} 个单元
        </p>
        <p>
          新增 {t.createdCount} · 补充 {t.updatedCount} · 更新 {t.evolvedCount} · 冲突{' '}
          {t.conflictCount} · 重复 {t.duplicateCount}
        </p>
        <p>
          AI 调用 {t.callsUsed} 次 · 剩余{' '}
          {t.maxCalls === null ? '不限' : Math.max(0, t.maxCalls - t.callsUsed)} · 重试{' '}
          {d.retryCount ?? 0} 次
        </p>
        <p>
          Token 实测 {d.measuredTokens ?? '未知'} · 估算 {d.estimatedTokens ?? 0} · 用量未知{' '}
          {d.unknownCalls ?? 0} 次 · 预留 {d.reservedTokens ?? 0} · 剩余{' '}
          {t.maxTokens === null ? '不限' : Math.max(0, t.maxTokens - t.tokensUsed)}
        </p>
        <p>
          耗时 {Math.round(t.elapsedMs / 1000)} 秒 · 失败 {t.failedBatchCount} 批{' '}
          {t.error || d.autoPauseReason}
        </p>
      </details>
    </>
  )
}
export function Resume({ task: t, done, id }: { task: Task; done: (t: Task) => void; id: string }) {
  const budget = t.status === 'budget_exhausted'
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, error] = useState('')
  const minCalls = t.maxCalls == null ? 0 : Math.max(0, 1 + t.callsUsed - t.maxCalls)
  const minTokens =
    t.maxTokens == null
      ? 0
      : Math.max(0, t.tokensUsed + (t.diagnostics.nextTokens ?? 1) - t.maxTokens)
  const [calls, setCalls] = useState(minCalls ? 50 : 0)
  const [tokens, setTokens] = useState(minTokens ? Math.max(5000, minTokens) : 0)
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {open && (
        <>
          {t.maxCalls != null && (
            <label>
              追加调用次数{' '}
              <input
                className="w-16 border bg-transparent"
                type="number"
                min={minCalls}
                value={calls}
                onChange={(e) => setCalls(+e.target.value)}
              />
            </label>
          )}
          {t.maxTokens != null && (
            <label>
              追加 Token（至少 {minTokens}）
              <input
                className="w-24 border bg-transparent"
                type="number"
                min={minTokens}
                value={tokens}
                onChange={(e) => setTokens(+e.target.value)}
              />
            </label>
          )}
        </>
      )}
      <Button
        variant="outline"
        size="sm"
        data-testid={id}
        disabled={
          busy ||
          (open &&
            (calls < minCalls ||
              tokens < minTokens ||
              ![calls, tokens].every(Number.isSafeInteger)))
        }
        onClick={async () => {
          if (budget && !open) {
            setOpen(true)
            return
          }
          setBusy(true)
          try {
            done(
              await window.api.groupMemoryResumeBackgroundTask({
                taskId: t.taskId,
                ...(budget ? { additionalAiCalls: calls, additionalTokens: tokens } : {})
              })
            )
          } catch (e) {
            error(String(e))
          } finally {
            setBusy(false)
          }
        }}
      >
        {budget ? (open ? '确认追加并继续' : '追加预算并继续') : '继续'}
      </Button>
      {err}
    </div>
  )
}
