import * as React from 'react'
import { Button, Spinner, useToast } from '../../components/ui'
import type { InstalledExtension } from '../../../../shared/extensions/types'
import type {
  ExtensionRouteParticipant,
  ExtensionRouteRecord,
  ExtensionRouteStatus,
  ExtensionRoutingEntry,
  ExtensionRoutingMode,
  ExtensionRoutingSnapshot
} from '../../../../shared/extensions/routing'

const MODE_ORDER: ExtensionRoutingMode[] = ['exclusive', 'observer', 'fallback']

const MODE_LABELS: Record<ExtensionRoutingMode, string> = {
  exclusive: '独占认领',
  observer: '观察者',
  fallback: '兜底'
}

const MODE_HINTS: Record<ExtensionRoutingMode, string> = {
  exclusive: '按优先级依次询问，第一个认领的扩展独占处理本次消息，其余扩展不再执行。',
  observer: '与认领并行执行，只观察不接管；适合统计、监控类扩展。',
  fallback: '独占链全部未认领时才轮到兜底扩展，顺序同样按优先级。'
}

const STATUS_LABELS: Record<ExtensionRouteStatus, string> = {
  skipped: '未匹配',
  claimed: '已认领',
  completed: '已完成',
  failed: '失败',
  timed_out: '匹配超时',
  rejected: '拒绝认领'
}

function statusTone(status: ExtensionRouteStatus): string {
  if (status === 'claimed' || status === 'completed') return 'ok'
  if (status === 'failed' || status === 'timed_out') return 'danger'
  if (status === 'rejected') return 'warn'
  return 'neutral'
}

function formatTime(value: number): string {
  if (!value) return '—'
  return new Date(value).toLocaleTimeString('zh-CN', { hour12: false })
}

function sortByPriority(entries: ExtensionRoutingEntry[]): ExtensionRoutingEntry[] {
  return [...entries].sort((left, right) => left.priority - right.priority)
}

export interface ExtensionRoutingPanelProps {
  /** 已安装扩展，用来把 extensionId 映射成展示名。 */
  extensions: InstalledExtension[]
}

/**
 * 扩展优先级与独占路由的管理面板。
 *
 * 排序结果一次性整体提交（`reorderExtensionRouting`）：宿主按整表替换，
 * 只提交被移动的那一条会让其余条目回落到默认值。
 */
export function ExtensionRoutingPanel({
  extensions
}: ExtensionRoutingPanelProps): React.JSX.Element {
  const { toast } = useToast()
  const [snapshot, setSnapshot] = React.useState<ExtensionRoutingSnapshot | null>(null)
  const [records, setRecords] = React.useState<ExtensionRouteRecord[]>([])
  const [loading, setLoading] = React.useState(true)
  const [busy, setBusy] = React.useState(false)
  const [simText, setSimText] = React.useState('@小助手 来点美女视频')
  const [simMentions, setSimMentions] = React.useState(true)
  const [simIgnoreScope, setSimIgnoreScope] = React.useState(true)
  const [simConversation, setSimConversation] = React.useState('')
  const [simResult, setSimResult] = React.useState<ExtensionRouteRecord | null>(null)
  const [simulating, setSimulating] = React.useState(false)

  const nameOf = React.useCallback(
    (extensionId: string): string => {
      const found = extensions.find((item) => item.id === extensionId)
      return found?.name || extensionId
    },
    [extensions]
  )

  const load = React.useCallback(async (): Promise<void> => {
    const [nextSnapshot, nextRecords] = await Promise.all([
      window.api.getExtensionRoutingSnapshot(),
      window.api.listExtensionRoutingRecords(30).catch(() => [])
    ])
    setSnapshot(nextSnapshot)
    setRecords(nextRecords)
    setLoading(false)
  }, [])

  React.useEffect(() => {
    void load().catch(() => setLoading(false))
  }, [load])

  const applySnapshot = React.useCallback((next: ExtensionRoutingSnapshot | null): void => {
    if (next) setSnapshot(next)
  }, [])

  const toggleEnabled = async (enabled: boolean): Promise<void> => {
    setBusy(true)
    try {
      applySnapshot(await window.api.setExtensionRoutingEnabled(enabled))
      toast({
        title: enabled ? '已启用独占消息路由' : '已切回传统广播模式',
        variant: 'success'
      })
    } catch (error) {
      toast({
        title: error instanceof Error ? error.message : '切换失败',
        variant: 'destructive'
      })
    } finally {
      setBusy(false)
    }
  }

  const changeMode = async (extensionId: string, mode: ExtensionRoutingMode): Promise<void> => {
    setBusy(true)
    try {
      applySnapshot(await window.api.updateExtensionRoutingEntry({ extensionId, mode }))
    } catch (error) {
      toast({
        title: error instanceof Error ? error.message : '修改失败',
        variant: 'destructive'
      })
    } finally {
      setBusy(false)
    }
  }

  const changePriority = async (extensionId: string, priority: number): Promise<void> => {
    setBusy(true)
    try {
      applySnapshot(await window.api.updateExtensionRoutingEntry({ extensionId, priority }))
    } catch (error) {
      toast({
        title: error instanceof Error ? error.message : '修改失败',
        variant: 'destructive'
      })
    } finally {
      setBusy(false)
    }
  }

  /**
   * 同模式内上下移动：交换两条的 priority 数值再整体提交，
   * 不重排数字本身，避免把用户手填的 10/20/30 改成 1/2/3。
   */
  const move = async (mode: ExtensionRoutingMode, index: number, delta: number): Promise<void> => {
    if (!snapshot) return
    const group = sortByPriority(snapshot.config.entries.filter((entry) => entry.mode === mode))
    const target = index + delta
    if (target < 0 || target >= group.length) return
    const current = group[index]
    const other = group[target]
    const rewritten: ExtensionRoutingEntry[] = snapshot.config.entries.map((entry) => {
      if (entry.extensionId === current.extensionId) return { ...entry, priority: other.priority }
      if (entry.extensionId === other.extensionId) return { ...entry, priority: current.priority }
      return entry
    })
    setBusy(true)
    try {
      applySnapshot(
        await window.api.reorderExtensionRouting(
          rewritten.map((entry) => ({
            extensionId: entry.extensionId,
            mode: entry.mode,
            priority: entry.priority
          }))
        )
      )
    } catch (error) {
      toast({
        title: error instanceof Error ? error.message : '排序失败',
        variant: 'destructive'
      })
    } finally {
      setBusy(false)
    }
  }

  const reset = async (): Promise<void> => {
    setBusy(true)
    try {
      applySnapshot(await window.api.resetExtensionRouting())
      toast({ title: '已恢复官方默认顺序', variant: 'success' })
    } catch (error) {
      toast({
        title: error instanceof Error ? error.message : '恢复失败',
        variant: 'destructive'
      })
    } finally {
      setBusy(false)
    }
  }

  const runSimulate = async (): Promise<void> => {
    setSimulating(true)
    try {
      const result = await window.api.simulateExtensionRouting({
        conversationId: simConversation.trim(),
        text: simText,
        mentionsMe: simMentions,
        ignoreScope: simIgnoreScope
      })
      setSimResult(result)
    } catch (error) {
      toast({
        title: error instanceof Error ? error.message : '模拟失败',
        variant: 'destructive'
      })
    } finally {
      setSimulating(false)
    }
  }

  const clearRecords = async (): Promise<void> => {
    setBusy(true)
    try {
      await window.api.clearExtensionRoutingRecords()
      setRecords([])
    } catch (error) {
      toast({
        title: error instanceof Error ? error.message : '清空失败',
        variant: 'destructive'
      })
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return (
      <section className="extension-routing-panel">
        <div className="extension-template-empty">
          <Spinner />
          <p>正在读取路由配置…</p>
        </div>
      </section>
    )
  }

  const config = snapshot?.config
  const entries = config?.entries ?? []
  const routingEnabled = config?.enabled !== false
  const availability = new Map(
    (snapshot?.availability ?? []).map((item) => [item.extensionId, item])
  )

  return (
    <section className="extension-routing-panel" aria-label="扩展优先级与消息路由">
      <header className="extension-detail-header">
        <div>
          <h3>扩展优先级与独占消息路由</h3>
          <p className="extension-detail-description">
            同一条消息只会被一个「独占认领」扩展处理，数值越小越先被询问；观察者并行执行，
            兜底仅在独占链无人认领时生效。
          </p>
        </div>
        <div className="extension-detail-actions">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void reset()}>
            恢复默认
          </Button>
        </div>
      </header>

      <div className="extension-routing-switch">
        <div>
          <strong>独占消息路由</strong>
          <p>
            关闭后全部扩展回到传统广播模式：每条消息推送给所有订阅者，由扩展自行判断是否处理，
            可能出现多个扩展同时响应。仅建议在老扩展适配新协议前临时关闭。
          </p>
        </div>
        <Button
          size="sm"
          variant={routingEnabled ? 'default' : 'outline'}
          disabled={busy}
          onClick={() => void toggleEnabled(!routingEnabled)}
        >
          {routingEnabled ? '已启用' : '已关闭'}
        </Button>
      </div>

      {MODE_ORDER.map((mode) => {
        const group = sortByPriority(entries.filter((entry) => entry.mode === mode))
        return (
          <div className="extension-routing-group" key={mode}>
            <div className="extension-routing-group-head">
              <h4>{MODE_LABELS[mode]}</h4>
              <span className="extension-muted">{group.length} 个扩展</span>
            </div>
            <p className="extension-hint">{MODE_HINTS[mode]}</p>
            {group.length === 0 ? (
              <div className="extension-routing-empty">暂无扩展使用该模式</div>
            ) : (
              <ul className="extension-routing-list">
                {group.map((entry, index) => {
                  const info = availability.get(entry.extensionId)
                  const available = info ? info.available : true
                  const supportsRouting = info ? info.supportsRouting : false
                  return (
                    <li
                      className={`extension-routing-item${available ? '' : ' is-unavailable'}`}
                      key={entry.extensionId}
                    >
                      <div className="extension-routing-order">
                        <button
                          type="button"
                          className="extension-routing-move"
                          aria-label={`上移 ${nameOf(entry.extensionId)}`}
                          title="上移"
                          disabled={busy || index === 0}
                          onClick={() => void move(mode, index, -1)}
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          className="extension-routing-move"
                          aria-label={`下移 ${nameOf(entry.extensionId)}`}
                          title="下移"
                          disabled={busy || index === group.length - 1}
                          onClick={() => void move(mode, index, 1)}
                        >
                          ▼
                        </button>
                      </div>
                      <div className="extension-routing-main">
                        <div className="extension-routing-name-row">
                          <strong>{nameOf(entry.extensionId)}</strong>
                          <span className="extension-muted">{entry.extensionId}</span>
                          {!available && (
                            <span className="extension-badge tone-warn">
                              {info?.reason || '当前不可用'}
                            </span>
                          )}
                          {available && !supportsRouting && (
                            <span className="extension-badge tone-neutral">传统广播</span>
                          )}
                        </div>
                        <div className="extension-routing-controls">
                          <label className="extension-routing-field">
                            <span>模式</span>
                            <select
                              value={entry.mode}
                              disabled={busy}
                              onChange={(event) =>
                                void changeMode(
                                  entry.extensionId,
                                  event.target.value as ExtensionRoutingMode
                                )
                              }
                            >
                              {MODE_ORDER.map((option) => (
                                <option key={option} value={option}>
                                  {MODE_LABELS[option]}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="extension-routing-field">
                            <span>优先级</span>
                            <input
                              type="number"
                              min={1}
                              max={999}
                              value={entry.priority}
                              disabled={busy}
                              onChange={(event) => {
                                const next = Number(event.target.value)
                                if (!Number.isFinite(next)) return
                                void changePriority(entry.extensionId, next)
                              }}
                            />
                          </label>
                          {info?.recommendedMode && info.recommendedMode !== entry.mode && (
                            <span className="extension-muted">
                              扩展推荐：{MODE_LABELS[info.recommendedMode]}
                            </span>
                          )}
                        </div>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        )
      })}

      <div className="extension-routing-group">
        <div className="extension-routing-group-head">
          <h4>测试消息路由</h4>
          <span className="extension-muted">只跑匹配阶段，不执行、不发送</span>
        </div>
        <div className="extension-routing-simulate">
          <label className="extension-routing-field is-wide">
            <span>消息内容</span>
            <input
              type="text"
              value={simText}
              onChange={(event) => setSimText(event.target.value)}
              placeholder="例如：@小助手 来点美女视频"
            />
          </label>
          <label className="extension-routing-field is-wide">
            <span>会话 ID（选填，不校验范围时仅测内容与优先级）</span>
            <input
              type="text"
              value={simConversation}
              onChange={(event) => setSimConversation(event.target.value)}
              placeholder="12345678@chatroom"
            />
          </label>
          <label className="extension-routing-check">
            <input
              type="checkbox"
              checked={simMentions}
              onChange={(event) => setSimMentions(event.target.checked)}
            />
            <span>视为 @ 我</span>
          </label>
          <label className="extension-routing-check">
            <input
              type="checkbox"
              checked={simIgnoreScope}
              onChange={(event) => setSimIgnoreScope(event.target.checked)}
            />
            <span>忽略监听群范围</span>
          </label>
          <Button
            size="sm"
            variant="default"
            disabled={simulating || !simText.trim()}
            onClick={() => void runSimulate()}
          >
            {simulating ? '模拟中…' : '模拟路由'}
          </Button>
        </div>
        {simResult && (
          <div className="extension-routing-result">
            <div className="extension-routing-result-head">
              <strong>
                {simResult.claimedBy
                  ? `将由 ${nameOf(simResult.claimedBy)} 处理`
                  : '没有扩展认领这条消息'}
              </strong>
              {simResult.usedFallback && (
                <span className="extension-badge tone-warn">走了兜底</span>
              )}
              <span className="extension-muted">耗时 {simResult.elapsedMs}ms</span>
            </div>
            <ul className="extension-routing-participants">
              {simResult.participants.map((participant) => (
                <ParticipantRow
                  key={`${participant.extensionId}-${participant.mode}`}
                  participant={participant}
                  name={nameOf(participant.extensionId)}
                />
              ))}
              {simResult.excluded.map((item) => (
                <li key={`excluded-${item.extensionId}`} className="extension-routing-participant">
                  <span className="extension-badge tone-neutral">未参与</span>
                  <strong>{nameOf(item.extensionId)}</strong>
                  <span className="extension-muted">{item.reason}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <div className="extension-routing-group">
        <div className="extension-routing-group-head">
          <h4>最近路由记录</h4>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || records.length === 0}
            onClick={() => void clearRecords()}
          >
            清空
          </Button>
        </div>
        {records.length === 0 ? (
          <div className="extension-routing-empty">
            暂无记录。收到新消息后，这里会显示每次认领的判定过程。
          </div>
        ) : (
          <ul className="extension-routing-records">
            {records.map((record) => (
              <li key={record.id}>
                <div className="extension-routing-record-head">
                  <span className={`extension-badge tone-${statusTone(record.status)}`}>
                    {STATUS_LABELS[record.status]}
                  </span>
                  <strong>{record.claimedBy ? nameOf(record.claimedBy) : '无人认领'}</strong>
                  <span className="extension-muted">{formatTime(record.at)}</span>
                  <span className="extension-muted">{record.elapsedMs}ms</span>
                  {record.mentionsMe && <span className="extension-badge tone-neutral">@我</span>}
                </div>
                <p className="extension-routing-record-preview">{record.preview || '（空消息）'}</p>
                <div className="extension-routing-record-meta">
                  {record.participants.map((participant) => (
                    <span
                      key={`${record.id}-${participant.extensionId}`}
                      className="extension-routing-chip"
                    >
                      {nameOf(participant.extensionId)} · {STATUS_LABELS[participant.status]}
                      {participant.reason ? ` · ${participant.reason}` : ''}
                    </span>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}

function ParticipantRow({
  participant,
  name
}: {
  participant: ExtensionRouteParticipant
  name: string
}): React.JSX.Element {
  return (
    <li className="extension-routing-participant">
      <span className={`extension-badge tone-${statusTone(participant.status)}`}>
        {STATUS_LABELS[participant.status]}
      </span>
      <strong>{name}</strong>
      <span className="extension-muted">{MODE_LABELS[participant.mode]}</span>
      <span className="extension-muted">优先级 {participant.priority}</span>
      <span className="extension-muted">{participant.elapsedMs}ms</span>
      {participant.reason && <span className="extension-muted">{participant.reason}</span>}
    </li>
  )
}
