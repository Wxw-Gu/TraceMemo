import React from 'react'
import {
  ALL_REPORT_BLOCK_ORDER,
  REPORT_BLOCK_REGISTRY,
  buildDefaultModulesForStrategy,
  getReportStrategy,
  type ReportBlockType,
  type ReportModuleArrangementMode,
  type ReportModuleSelectionItem,
  type ReportStrategyId
} from '../../../../shared/report-v2'
import { Button, Input, SegmentedControl, SegmentedControlItem } from '../ui'

interface ReportSectionSelectorProps {
  strategyId?: ReportStrategyId
  moduleMode?: ReportModuleArrangementMode
  modules?: ReportModuleSelectionItem[]
  disabled?: boolean
  onModuleModeChange?: (mode: ReportModuleArrangementMode) => void
  onModulesChange?: (modules: ReportModuleSelectionItem[]) => void
}

export function ReportSectionSelector({
  strategyId = 'general',
  moduleMode = 'auto',
  modules,
  disabled = false,
  onModuleModeChange,
  onModulesChange
}: ReportSectionSelectorProps): React.ReactElement {
  const strategy = getReportStrategy(strategyId)
  const orderedModules = React.useMemo(() => {
    const source = modules?.length ? modules : buildDefaultModulesForStrategy(strategy.id)
    return [...source].sort((a, b) => a.order - b.order)
  }, [modules, strategy.id])

  const enabledCount = orderedModules.filter((m) => m.enabled).length

  const toggleModule = (type: ReportBlockType): void => {
    if (disabled || !onModulesChange) return
    const next = orderedModules.map((item) =>
      item.type === type ? { ...item, enabled: !item.enabled } : item
    )
    if (!next.some((item) => item.enabled)) return
    onModulesChange(next.map((item, idx) => ({ ...item, order: idx })))
  }

  const moveModule = (index: number, delta: -1 | 1): void => {
    if (disabled || !onModulesChange) return
    const target = index + delta
    if (target < 0 || target >= orderedModules.length) return
    const next = [...orderedModules]
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved)
    onModulesChange(next.map((item, idx) => ({ ...item, order: idx })))
  }

  const updateCustomTitle = (type: ReportBlockType, customTitle: string): void => {
    if (disabled || !onModulesChange) return
    onModulesChange(
      orderedModules.map((item) =>
        item.type === type ? { ...item, customTitle: customTitle.slice(0, 32) } : item
      )
    )
  }

  const selectAll = (): void => {
    if (disabled || !onModulesChange) return
    onModulesChange(
      orderedModules.map((item, idx) => ({
        ...item,
        enabled: true,
        order: idx
      }))
    )
  }

  const resetDefaults = (): void => {
    if (disabled || !onModulesChange) return
    onModulesChange(buildDefaultModulesForStrategy(strategy.id))
  }

  return (
    <section className="report-config-section">
      <div className="report-section-heading">
        <h3>日报内容模块</h3>
        <span>
          {moduleMode === 'auto'
            ? `AI 智能编排 · 优先推荐 ${strategy.recommendedBlocks.length} 个模块，无内容自动隐藏`
            : `手动模式 · 已启用 ${enabledCount} / ${ALL_REPORT_BLOCK_ORDER.length} 个模块（直接生效于 AI 请求）`}
        </span>
      </div>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          aria-label="模块编排模式"
          value={moduleMode}
          disabled={disabled}
          onValueChange={(val) => {
            if (val === 'auto' || val === 'manual') onModuleModeChange?.(val)
          }}
        >
          <SegmentedControlItem value="auto">AI 智能编排</SegmentedControlItem>
          <SegmentedControlItem value="manual">手动选择与排序</SegmentedControlItem>
        </SegmentedControl>

        {moduleMode === 'manual' && (
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={selectAll}
            >
              全选
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={resetDefaults}
            >
              恢复策略默认
            </Button>
          </div>
        )}
      </div>

      {moduleMode === 'auto' ? (
        <div className="flex flex-wrap gap-1.5" aria-label="策略推荐模块">
          {strategy.recommendedBlocks.map((type) => {
            const meta = REPORT_BLOCK_REGISTRY[type]
            return (
              <span
                key={type}
                className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300"
                title={meta.description}
              >
                {meta.shortLabel}
              </span>
            )
          })}
          <span className="inline-flex items-center rounded-full border border-dashed border-border px-2.5 py-1 text-xs text-muted-foreground">
            + 按实际聊天动态增删章节
          </span>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" aria-label="手动模块列表">
          {orderedModules.map((item, idx) => {
            const meta = REPORT_BLOCK_REGISTRY[item.type]
            return (
              <div
                key={item.type}
                className={`flex flex-col gap-1.5 rounded-lg border p-2.5 transition-colors ${
                  item.enabled
                    ? 'border-emerald-500/40 bg-emerald-500/5'
                    : 'border-border/70 bg-muted/20 opacity-75'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-xs font-medium">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 accent-emerald-600"
                      checked={item.enabled}
                      disabled={disabled || (item.enabled && enabledCount <= 1)}
                      onChange={() => toggleModule(item.type)}
                    />
                    <span className="truncate">{meta.shortLabel}</span>
                    {meta.classic && (
                      <span className="rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                        经典
                      </span>
                    )}
                  </label>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      className="appearance-none cursor-pointer inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 bg-white text-[11px] text-foreground hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-35 dark:border-zinc-700 dark:bg-zinc-900"
                      title="上移模块"
                      disabled={disabled || idx === 0}
                      onClick={() => moveModule(idx, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="appearance-none cursor-pointer inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 bg-white text-[11px] text-foreground hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-35 dark:border-zinc-700 dark:bg-zinc-900"
                      title="下移模块"
                      disabled={disabled || idx === orderedModules.length - 1}
                      onClick={() => moveModule(idx, 1)}
                    >
                      ↓
                    </button>
                  </div>
                </div>
                <p className="text-[11px] leading-snug text-muted-foreground">{meta.description}</p>
                {item.enabled && (
                  <Input
                    className="h-7 text-xs"
                    value={item.customTitle ?? ''}
                    disabled={disabled}
                    placeholder={`自定义章节标题（默认：${meta.defaultTitle}）`}
                    onChange={(event) => updateCustomTitle(item.type, event.target.value)}
                  />
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
