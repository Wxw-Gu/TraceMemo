import React from 'react'
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Progress } from '../../../components/ui'
import { formatBytes } from '../../../components/search/searchFormatters'
import type {
  IndexStorageMigrationPlan,
  IndexStorageSummary
} from '../../../../../shared/index-storage'

interface IndexStorageCardProps {
  onNotice: (message: string) => void
}

type PendingAction = 'change' | 'restore' | null

const PHASE_LABEL: Record<IndexStorageMigrationPlan['phase'], string> = {
  pending: '等待重启执行',
  copying: '正在复制',
  verifying: '正在校验',
  committing: '正在切换',
  completed: '已完成',
  'cleanup-pending': '已完成（旧副本待清理）',
  failed: '失败'
}

/**
 * 「索引存储位置」卡片（Issue #86）。
 *
 * 位置语义只有三种状态，UI 也只用三种表达，不做第四种模糊态：
 * - 默认位置：路径 + 「更改存储位置」
 * - 自定义位置：路径 + 「更改 / 打开 / 恢复默认」
 * - 不可用：红色提示 + 「重新检测」，此时**明确告诉用户索引已暂停**，
 *   而不是让它看起来一切正常。
 */
export function IndexStorageCard({ onNotice }: IndexStorageCardProps): React.ReactElement {
  const [summary, setSummary] = React.useState<IndexStorageSummary | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [confirm, setConfirm] = React.useState<{
    action: Exclude<PendingAction, null>
    plan: IndexStorageMigrationPlan
    freeAfterBytes: number
  } | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  const refresh = React.useCallback(async (): Promise<void> => {
    try {
      setSummary(await window.api.getIndexStorageSummary())
    } catch (refreshError) {
      setError(refreshError instanceof Error ? refreshError.message : String(refreshError))
    }
  }, [])

  React.useEffect(() => {
    void refresh()
  }, [refresh])

  const run = async (task: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await task()
    } catch (taskError) {
      setError(taskError instanceof Error ? taskError.message : String(taskError))
    } finally {
      setBusy(false)
      void refresh()
    }
  }

  const handleChange = (): void =>
    void run(async () => {
      const picked = await window.api.chooseIndexStorageDirectory()
      if (!picked.ok || !picked.path) return
      const outcome = await window.api.prepareIndexStorageMigration(picked.path)
      if (outcome.ok === false) {
        setError(outcome.hint ? `${outcome.error}（${outcome.hint}）` : outcome.error)
        return
      }
      setConfirm({
        action: 'change',
        plan: outcome.plan,
        freeAfterBytes: outcome.freeAfterBytes
      })
    })

  const handleRestore = (): void =>
    void run(async () => {
      const outcome = await window.api.prepareIndexStorageRestoreDefault()
      if (outcome.ok === false) {
        setError(outcome.hint ? `${outcome.error}（${outcome.hint}）` : outcome.error)
        return
      }
      setConfirm({
        action: 'restore',
        plan: outcome.plan,
        freeAfterBytes: outcome.freeAfterBytes
      })
    })

  const handleCancelPlan = (): void =>
    void run(async () => {
      const result = await window.api.discardIndexStoragePlan()
      if (result.ok === false) {
        setError(result.error)
        return
      }
      setConfirm(null)
      onNotice('已取消，索引位置未改变')
    })

  const handleRestart = (): void =>
    void run(async () => {
      const result = await window.api.restartForIndexStorageMigration()
      if (result.ok === false) {
        const hint = result.hint ? `（${result.hint}）` : ''
        setError(`${result.error}${hint}`)
        return
      }
      onNotice('正在重启，应用会在启动时完成索引迁移')
    })

  const handleCleanup = (): void =>
    void run(async () => {
      const result = await window.api.cleanupIndexStorageSource()
      if (result.ok === false) {
        setError(result.error)
        return
      }
      onNotice('旧索引副本已清理，磁盘空间已释放')
    })

  const handleRebind = (): void =>
    void run(async () => {
      const result = await window.api.rebindIndexStorage()
      if (result.ok === false) {
        setError(result.error)
        return
      }
      onNotice('已重新绑定该目录，索引可以正常使用')
    })

  const handleOpen = (): void =>
    void run(async () => {
      const result = await window.api.openIndexStorageDirectory()
      if (result.ok === false) setError(result.error)
    })

  const usage = summary?.usage
  const unavailable = summary ? summary.availability !== 'available' : false
  const identityIssue =
    summary?.identity === 'unbound' || summary?.identity === 'instance-changed'
  /** 任何一种"位置不可用"都必须拦住索引操作，否则会出现"界面说不可用、任务照跑"。 */
  const blocked = unavailable || identityIssue
  const plan = summary?.migration ?? null
  const pendingPlan = plan && plan.phase === 'pending' ? plan : null
  const cleanupPlan = plan && plan.phase === 'cleanup-pending' && plan.cleanup ? plan : null
  const failedPlan = plan && plan.phase === 'failed' ? plan : null

  return (
    <section className="local-index-card" aria-label="索引存储位置">
      <header className="local-index-card-head">
        <div className="local-index-card-title">
          <h3>索引存储位置</h3>
          <p>聊天记录索引与图片文字索引的存放目录。可迁移到其他磁盘，迁移过程不会重新建立索引。</p>
        </div>
        <span
          className={`local-index-badge ${unavailable ? 'is-error' : summary?.locationKind === 'custom' ? 'is-ok' : 'is-idle'}`}
        >
          <i className="local-index-badge-dot" aria-hidden="true" />
          {unavailable
            ? '不可用'
            : summary?.identity === 'unbound'
              ? '待确认'
              : summary?.identity === 'instance-changed'
                ? '磁盘已更换'
                : summary?.locationKind === 'custom'
                  ? '自定义位置'
                  : '默认位置'}
        </span>
      </header>

      <div className="index-storage-path">
        <span className="index-storage-path-label">当前目录</span>
        <code className="index-storage-path-value" title={summary?.root}>
          {summary?.root ?? '读取中…'}
        </code>
      </div>

      {blocked && (
        <p className="local-index-note is-error">
          {summary?.identity === 'unbound'
            ? '这个目录里的索引还没有和当前安装绑定。应用不会直接把别人的索引当成你的，确认无误后点「重新绑定此目录」。'
            : summary?.identity === 'instance-changed'
              ? '这个位置上现在是一份不属于当前安装的索引（可能是同一盘符换了磁盘）。应用不会自动采用它。'
              : `${summary?.availabilityDetail || '索引存储位置不可用'}。请重新连接磁盘后点「重新检测」。`}
          {' '}索引任务已暂停，聊天档案与其他功能不受影响，索引也不会被写回系统盘。
        </p>
      )}

      <div className="local-index-stats">
        <div className="local-index-stat">
          <strong className="local-index-stat-value">
            {formatBytes(usage?.knowledgeBytes ?? 0)}
          </strong>
          <span className="local-index-stat-label">聊天记录索引 · 全部账号</span>
        </div>
        <div className="local-index-stat">
          <strong className="local-index-stat-value">
            {formatBytes(usage?.imageTextBytes ?? 0)}
          </strong>
          <span className="local-index-stat-label">图片文字索引 · 全部账号</span>
        </div>
        <div className="local-index-stat">
          <strong className="local-index-stat-value">{formatBytes(usage?.totalBytes ?? 0)}</strong>
          <span className="local-index-stat-label">
            索引总占用
            {(usage?.accountCount ?? 0) > 1 ? `（${usage?.accountCount} 个账号合计）` : '（全部账号）'}
          </span>
        </div>
        <div className="local-index-stat">
          <strong className="local-index-stat-value">
            {summary?.disk ? formatBytes(summary.disk.freeBytes) : '—'}
          </strong>
          <span className="local-index-stat-label">所在磁盘剩余</span>
        </div>
      </div>

      {summary?.currentAccountUsage && (
        <p className="local-index-note">
          当前登录账号单独占用：{formatBytes(summary.currentAccountUsage.totalBytes)}
          （聊天记录 {formatBytes(summary.currentAccountUsage.knowledgeBytes)}，图片文字{' '}
          {formatBytes(summary.currentAccountUsage.imageTextBytes)}）。
        </p>
      )}

      {pendingPlan && (
        <div className="index-storage-migration">
          <p className="local-index-note">
            已规划迁移到 <code>{pendingPlan.targetRoot}</code>，需要重启应用后执行。重启前不会改动任何数据。
          </p>
          <div className="local-index-inline">
            <Button variant="default" size="sm" disabled={busy} onClick={handleRestart}>
              立即重启并迁移
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={handleCancelPlan}>
              取消计划
            </Button>
          </div>
        </div>
      )}

      {plan && (plan.phase === 'copying' || plan.phase === 'verifying' || plan.phase === 'committing') && (
        <div className="local-index-progress">
          <div className="local-index-progress-head">
            <span>{PHASE_LABEL[plan.phase]}</span>
            <span className="local-index-progress-count">
              {formatBytes(plan.copiedBytes)} / {formatBytes(plan.totalBytes)}
            </span>
          </div>
          <Progress
            value={
              plan.totalBytes > 0
                ? Math.min(100, Math.round((plan.copiedBytes / plan.totalBytes) * 100))
                : 0
            }
          />
        </div>
      )}

      {cleanupPlan && (
        <div className="index-storage-migration">
          <p className="local-index-note">
            索引已迁移到 <code>{cleanupPlan.targetRoot}</code> 并通过完整性校验。
            旧副本仍占用 {formatBytes(summary?.cleanupAvailableBytes ?? 0)}，确认无误后可清理释放空间。
          </p>
          <div className="local-index-inline">
            <Button variant="outline" size="sm" disabled={busy} onClick={handleCleanup}>
              清理旧索引副本
            </Button>
          </div>
        </div>
      )}

      {failedPlan && (
        <p className="local-index-note is-error">
          上次迁移未完成：{failedPlan.error ?? '未知原因'}。原索引仍在 {failedPlan.sourceRoot}，数据未被删除。
        </p>
      )}

      {error && <p className="local-index-note is-error">{error}</p>}

      <div className="local-index-footer">
        <p className="local-index-note">
          迁移时索引会先完整复制到新位置并逐个检查，确认没有丢失才切换。原来的索引要等你点「清理旧索引副本」才会删除。
        </p>
        <div className="local-index-inline">
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void refresh()}>
            重新检测
          </Button>
          {(summary?.identity === 'unbound' || summary?.identity === 'instance-changed') && (
            <Button variant="outline" size="sm" disabled={busy} onClick={handleRebind}>
              重新绑定此目录
            </Button>
          )}
          <Button variant="outline" size="sm" disabled={busy} onClick={handleOpen}>
            打开存储目录
          </Button>
          {summary?.locationKind === 'custom' && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={handleRestore}>
              恢复默认位置
            </Button>
          )}
          <Button variant="default" size="sm" disabled={busy || blocked} onClick={handleChange}>
            更改存储位置
          </Button>
        </div>
      </div>

      <Dialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirm?.action === 'restore' ? '恢复到默认位置' : '更改索引存储位置'}</DialogTitle>
            <DialogDescription>
              索引会先复制到新位置并检查一遍，确认完整后才切换过去。
              原来的索引不会被自动删除，所以新磁盘要放得下两份索引。
            </DialogDescription>
          </DialogHeader>
          {confirm && (
            <div className="index-storage-confirm">
              <div>
                <span>目标目录</span>
                <code>{confirm.plan.targetRoot}</code>
              </div>
              <div>
                <span>需要复制</span>
                <strong>{formatBytes(confirm.plan.totalBytes)}</strong>
              </div>
              <div>
                <span>迁移后剩余</span>
                <strong>{formatBytes(confirm.freeAfterBytes)}</strong>
              </div>
              <div>
                <span>账号数量</span>
                <strong>
                  聊天 {confirm.plan.knowledgeAccounts.length} 个 / 图片{' '}
                  {confirm.plan.imageTextAccounts.length} 个
                </strong>
              </div>
            </div>
          )}
          <p className="local-index-note">
            迁移需要重启一次应用，重启后会自动完成迁移并回到原来的界面。请先保存当前工作。
          </p>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              暂不迁移
            </Button>
            <Button
              variant="default"
              onClick={() => {
                setConfirm(null)
                handleRestart()
              }}
            >
              确认并重启
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
