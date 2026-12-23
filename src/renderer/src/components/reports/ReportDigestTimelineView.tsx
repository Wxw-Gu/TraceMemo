import React, { useMemo, useState } from 'react'
import { projectRecordToDigestMeta } from '../../../../shared/report-v2'
import type { GeneratedReportRecord } from './types'
import { Button, Input } from '../ui'

const READ_STORAGE_KEY = 'tracememo_report_digest_read_ids'

const loadReadIds = (): Set<string> => {
  try {
    const raw = localStorage.getItem(READ_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

const saveReadIds = (ids: Set<string>): void => {
  try {
    localStorage.setItem(READ_STORAGE_KEY, JSON.stringify(Array.from(ids).slice(-500)))
  } catch {
    // 忽略本地存储空间限制
  }
}

const dateGroupTitle = (value: string): string => {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '更早'
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  if (target === today) return '今日'
  if (target === today - 86_400_000) return '昨日'
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}月${date.getDate()}日`
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
}

const formatTimeHm = (value: string): string => {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
}

interface ReportDigestTimelineViewProps {
  reports: GeneratedReportRecord[]
  onOpenReport: (reportId: string) => void
  onCreateReport: () => void
  onOpenGallery: () => void
}

export function ReportDigestTimelineView({
  reports,
  onOpenReport,
  onCreateReport,
  onOpenGallery
}: ReportDigestTimelineViewProps): React.ReactElement {
  const [readIds, setReadIds] = useState<Set<string>>(() => loadReadIds())
  const [keyword, setKeyword] = useState('')
  const [groupFilter, setGroupFilter] = useState('all')
  const [onlyUnread, setOnlyUnread] = useState(false)

  const groups = useMemo(() => {
    const map = new Map<string, string>()
    reports.forEach((r) => map.set(r.contactId, r.contactName))
    return Array.from(map.entries())
  }, [reports])

  const unreadCount = useMemo(
    () => reports.filter((r) => !readIds.has(r.id)).length,
    [readIds, reports]
  )

  const timelineGroups = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    const enriched = reports
      .map((report) => ({
        report,
        digest: projectRecordToDigestMeta(report),
        unread: !readIds.has(report.id)
      }))
      .filter(({ report, digest, unread }) => {
        if (onlyUnread && !unread) return false
        if (groupFilter !== 'all' && report.contactId !== groupFilter) return false
        if (!q) return true
        const hay =
          `${report.contactName} ${digest.leadSummary} ${digest.headlines.map((h) => h.title).join(' ')}`.toLowerCase()
        return hay.includes(q)
      })
      .sort((a, b) => Date.parse(b.report.generatedAt) - Date.parse(a.report.generatedAt))

    const buckets = new Map<string, typeof enriched>()
    for (const item of enriched) {
      const label = dateGroupTitle(item.report.generatedAt)
      const list = buckets.get(label) || []
      list.push(item)
      buckets.set(label, list)
    }
    return Array.from(buckets.entries())
  }, [groupFilter, keyword, onlyUnread, readIds, reports])

  const markRead = (id: string, read: boolean): void => {
    setReadIds((prev) => {
      const next = new Set(prev)
      if (read) next.add(id)
      else next.delete(id)
      saveReadIds(next)
      return next
    })
  }

  const markAllRead = (): void => {
    const next = new Set(readIds)
    reports.forEach((r) => next.add(r.id))
    saveReadIds(next)
    setReadIds(next)
  }

  const handleOpen = (reportId: string): void => {
    markRead(reportId, true)
    onOpenReport(reportId)
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-6 py-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-bold text-foreground">简报时间轴</h1>
            <span className="rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
              共 {reports.length} 期{unreadCount > 0 ? ` · ${unreadCount} 未读` : ''}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            按日期纵览各群历史日报摘要、重点头条与关键图片，点击即可阅读完整排版或免重算切换主题
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={onOpenGallery}>
            历史长图库
          </Button>
          <Button size="sm" onClick={onCreateReport}>
            新建 AI 日报
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2 border-b border-border/70 bg-muted/20 px-6 py-2.5">
        <Input
          className="h-8 max-w-[240px] text-xs"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder="搜索群聊、摘要或头条关键词…"
        />
        <select
          aria-label="按群聊筛选"
          className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
          value={groupFilter}
          onChange={(e) => setGroupFilter(e.target.value)}
        >
          <option value="all">全部群聊 ({groups.length})</option>
          {groups.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <label className="flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 text-xs">
          <input
            type="checkbox"
            className="h-3.5 w-3.5 accent-emerald-600"
            checked={onlyUnread}
            onChange={(e) => setOnlyUnread(e.target.checked)}
          />
          <span>仅看未读</span>
        </label>
        {unreadCount > 0 && (
          <Button variant="ghost" size="sm" onClick={markAllRead}>
            全部标为已读
          </Button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        {timelineGroups.length === 0 ? (
          <div className="mx-auto mt-14 flex max-w-md flex-col items-center rounded-2xl border border-dashed border-border bg-muted/15 px-6 py-10 text-center">
            <h2 className="text-base font-semibold text-foreground">
              {reports.length === 0 ? '还没有生成过 AI 日报' : '当前筛选条件下暂无简报'}
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
              {reports.length === 0
                ? '点击下方按钮选择一个群聊，体验全新的 6 套策略、自定义提示词、动态模块与四套 2.0 主题。'
                : '可以清空关键词或取消「仅看未读」查看全部历史简报。'}
            </p>
            <div className="mt-4 flex gap-2">
              {reports.length > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setKeyword('')
                    setGroupFilter('all')
                    setOnlyUnread(false)
                  }}
                >
                  重置筛选
                </Button>
              )}
              <Button size="sm" onClick={onCreateReport}>
                立即生成日报
              </Button>
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-4xl space-y-6">
            {timelineGroups.map(([dateLabel, items]) => (
              <section key={dateLabel} className="relative pl-6">
                <div
                  className="absolute bottom-2 left-2 top-2 w-0.5 bg-border"
                  aria-hidden="true"
                />
                <div className="relative mb-3 flex items-center gap-2">
                  <span className="absolute -left-[22px] h-3 w-3 rounded-full border-2 border-background bg-emerald-600" />
                  <h2 className="text-sm font-bold text-foreground">{dateLabel}</h2>
                  <span className="text-xs text-muted-foreground">{items.length} 期简报</span>
                </div>

                <div className="space-y-3">
                  {items.map(({ report, digest, unread }) => {
                    const densityLabel =
                      report.generationConfig?.density === 'concise'
                        ? '简洁'
                        : report.generationConfig?.density === 'deep'
                          ? '深度'
                          : report.generationConfig?.density === 'standard'
                            ? '标准'
                            : ''
                    return (
                      <article
                        key={report.id}
                        className={`group rounded-xl border p-4 transition-all hover:border-emerald-500/50 hover:shadow-sm ${
                          unread
                            ? 'border-emerald-500/35 bg-emerald-500/[0.03]'
                            : 'border-border bg-card'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            {unread && (
                              <span className="h-2 w-2 rounded-full bg-emerald-600" title="未读" />
                            )}
                            <button
                              type="button"
                              onClick={() => handleOpen(report.id)}
                              className="appearance-none cursor-pointer border-0 bg-transparent p-0 text-left text-sm font-bold text-foreground hover:text-emerald-600"
                            >
                              {report.contactName}
                            </button>
                            <span className="text-xs text-muted-foreground">
                              {formatTimeHm(report.generatedAt)} · {report.dateRange}
                            </span>
                            {report.source === 'scheduled' && (
                              <span className="rounded bg-blue-500/10 px-1.5 py-0.5 text-[10px] font-medium text-blue-600">
                                定时日报
                              </span>
                            )}
                            {report.schemaVersion === 2 ? (
                              <span className="rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                                日报 2.0
                                {report.generationConfig?.strategyName
                                  ? ` · ${report.generationConfig.strategyName}`
                                  : ''}
                                {densityLabel ? ` · ${densityLabel}` : ''}
                              </span>
                            ) : (
                              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                经典 V1
                              </span>
                            )}
                          </div>
                          <span className="text-xs text-muted-foreground">
                            {report.messageCount} 条消息
                          </span>
                        </div>

                        <p className="mt-2 text-xs leading-relaxed text-foreground/90">
                          {digest.leadSummary}
                        </p>

                        {digest.headlines.length > 0 && (
                          <ul className="mt-2.5 space-y-1 border-l-2 border-emerald-500/30 pl-3">
                            {digest.headlines.slice(0, 3).map((headline) => (
                              <li
                                key={headline.id}
                                className="flex items-baseline gap-1.5 text-xs text-muted-foreground"
                              >
                                {headline.tag && (
                                  <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-foreground/80">
                                    {headline.tag}
                                  </span>
                                )}
                                <span className="truncate text-foreground/85">
                                  {headline.title}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}

                        {digest.previewImages.length > 0 && (
                          <div className="mt-3 flex flex-wrap gap-2">
                            {digest.previewImages
                              .slice(0, 3)
                              .map((img) =>
                                img.dataUrl ? (
                                  <img
                                    key={img.imageRef}
                                    src={img.dataUrl}
                                    alt={img.caption}
                                    className="h-16 w-24 rounded-lg border border-border object-cover"
                                  />
                                ) : null
                              )}
                          </div>
                        )}

                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 pt-1">
                          <div className="flex flex-wrap gap-1.5">
                            {digest.categories.slice(0, 5).map((cat) => (
                              <span
                                key={cat.type}
                                className="rounded-full bg-muted/70 px-2 py-0.5 text-[11px] text-muted-foreground"
                              >
                                {cat.label} {cat.count}
                              </span>
                            ))}
                          </div>
                          <div className="flex items-center gap-2">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => markRead(report.id, unread)}
                            >
                              {unread ? '标为已读' : '标为未读'}
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => handleOpen(report.id)}
                            >
                              阅读完整日报
                            </Button>
                          </div>
                        </div>
                      </article>
                    )
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
