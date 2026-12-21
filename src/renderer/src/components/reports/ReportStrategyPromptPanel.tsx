import React, { useState } from 'react'
import {
  REPORT_STRATEGIES,
  buildDefaultModulesForStrategy,
  getReportStrategy,
  type ReportGenerationConfig,
  type ReportPreset,
  type ReportStrategyId
} from '../../../../shared/report-v2'
import { Button, Input } from '../ui'

interface ReportStrategyPromptPanelProps {
  config: ReportGenerationConfig
  presets: ReportPreset[]
  currentGroupId?: string
  currentGroupName?: string
  boundPresetId?: string
  disabled?: boolean
  onConfigChange: (patch: Partial<ReportGenerationConfig>) => void
  onSavePreset: (name: string) => Promise<void>
  onApplyPreset: (preset: ReportPreset) => void
  onDeletePreset: (presetId: string) => Promise<void>
  onBindToCurrentGroup: () => Promise<void>
}

export function ReportStrategyPromptPanel({
  config,
  presets,
  currentGroupId,
  currentGroupName,
  boundPresetId,
  disabled = false,
  onConfigChange,
  onSavePreset,
  onApplyPreset,
  onDeletePreset,
  onBindToCurrentGroup
}: ReportStrategyPromptPanelProps): React.ReactElement {
  const [promptExpanded, setPromptExpanded] = useState(config.strategyId === 'custom')
  const [presetName, setPresetName] = useState('')
  const [statusNote, setStatusNote] = useState('')
  const activeStrategy = getReportStrategy(config.strategyId)
  const promptValue = config.customContentPrompt ?? activeStrategy.defaultContentPrompt
  const isPromptModified = promptValue.trim() !== activeStrategy.defaultContentPrompt.trim()

  const handleSelectStrategy = (strategyId: ReportStrategyId): void => {
    if (disabled) return
    const next = getReportStrategy(strategyId)
    onConfigChange({
      strategyId: next.id,
      customContentPrompt: next.defaultContentPrompt,
      themeId: next.recommendedThemeId,
      modules:
        config.moduleMode === 'auto' ? buildDefaultModulesForStrategy(next.id) : config.modules
    })
    if (strategyId === 'custom') setPromptExpanded(true)
  }

  const handleSavePresetClick = async (): Promise<void> => {
    const trimmed = presetName.trim()
    if (!trimmed) {
      setStatusNote('请输入预设名称')
      return
    }
    await onSavePreset(trimmed)
    setPresetName('')
    setStatusNote(`已保存预设「${trimmed}」`)
  }

  const handleBindGroupClick = async (): Promise<void> => {
    await onBindToCurrentGroup()
    setStatusNote(`已将当前策略配置绑定至「${currentGroupName || '当前群聊'}」`)
  }

  return (
    <section className="report-config-section space-y-3">
      <div className="report-section-heading">
        <h3>生成策略与系统提示词</h3>
        <span>内容策略与底层输出协议隔离，修改提示词不会破坏 JSON 或丢失品牌区</span>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
        {REPORT_STRATEGIES.map((strategy) => {
          const active = config.strategyId === strategy.id
          return (
            <button
              key={strategy.id}
              type="button"
              disabled={disabled}
              onClick={() => handleSelectStrategy(strategy.id)}
              className={`appearance-none cursor-pointer flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-all ${
                active
                  ? 'border-emerald-600 bg-emerald-50/80 shadow-sm dark:bg-emerald-950/30'
                  : 'border-slate-200 bg-white hover:border-emerald-400 hover:bg-slate-50/70 dark:border-zinc-700 dark:bg-zinc-900'
              }`}
            >
              <div className="flex w-full items-center justify-between gap-1">
                <span className="text-[13px] font-semibold text-foreground">{strategy.name}</span>
                {active && (
                  <span className="shrink-0 rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-medium text-white">
                    使用中
                  </span>
                )}
              </div>
              <span className="line-clamp-2 text-[11.5px] leading-snug text-muted-foreground">
                {strategy.tagline}
              </span>
            </button>
          )
        })}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-zinc-700 dark:bg-zinc-900/60">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => setPromptExpanded((v) => !v)}
            >
              {promptExpanded ? '收起系统提示词 ▲' : '查看 / 编辑自定义系统提示词 ▼'}
            </Button>
            {isPromptModified && (
              <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                已自定义
              </span>
            )}
          </div>
          {isPromptModified && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() =>
                onConfigChange({ customContentPrompt: activeStrategy.defaultContentPrompt })
              }
            >
              恢复官方默认
            </Button>
          )}
        </div>
        {promptExpanded && (
          <div className="mt-2.5 space-y-1.5">
            <textarea
              className="min-h-[92px] w-full resize-y rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2 text-xs leading-relaxed text-foreground focus:border-emerald-600 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-950"
              value={promptValue}
              disabled={disabled}
              placeholder="描述你希望 AI 重点关注的内容角度、筛选标准与表达风格..."
              onChange={(event) => onConfigChange({ customContentPrompt: event.target.value })}
            />
            <p className="text-[11px] text-muted-foreground">
              仅控制内容关注重点与写作风格；宿主会自动附加不可信聊天隔离、事实约束与受控模块 JSON
              协议。
            </p>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-900/60">
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex cursor-pointer items-center gap-1.5 text-foreground">
            <input
              type="checkbox"
              className="h-3.5 w-3.5 accent-emerald-600"
              checked={config.showRepoUrlInFooter !== false}
              disabled={disabled}
              onChange={(e) => onConfigChange({ showRepoUrlInFooter: e.target.checked })}
            />
            <span>底部显示 TraceMemo 项目地址</span>
          </label>
          <label className="flex cursor-pointer items-center gap-1.5 text-foreground">
            <input
              type="checkbox"
              className="h-3.5 w-3.5 accent-emerald-600"
              checked={config.mediaAnalysis?.enableVoiceTranscription !== false}
              disabled={disabled}
              onChange={(e) =>
                onConfigChange({
                  mediaAnalysis: {
                    enableVoiceTranscription: e.target.checked,
                    enableImageUnderstanding:
                      config.mediaAnalysis?.enableImageUnderstanding !== false
                  }
                })
              }
            />
            <span>自动语音转写（复用缓存）</span>
          </label>
          <label className="flex cursor-pointer items-center gap-1.5 text-foreground">
            <input
              type="checkbox"
              className="h-3.5 w-3.5 accent-emerald-600"
              checked={config.mediaAnalysis?.enableImageUnderstanding !== false}
              disabled={disabled}
              onChange={(e) =>
                onConfigChange({
                  mediaAnalysis: {
                    enableVoiceTranscription:
                      config.mediaAnalysis?.enableVoiceTranscription !== false,
                    enableImageUnderstanding: e.target.checked
                  }
                })
              }
            />
            <span>AI 图片理解（复用缓存）</span>
          </label>
        </div>
      </div>

      <div className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3 dark:border-zinc-700 dark:bg-zinc-900/60">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="h-8 max-w-[220px] text-xs"
            value={presetName}
            disabled={disabled}
            placeholder="输入名称保存为自定义预设"
            onChange={(e) => setPresetName(e.target.value)}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || !presetName.trim()}
            onClick={() => void handleSavePresetClick()}
          >
            保存预设
          </Button>
          {currentGroupId && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => void handleBindGroupClick()}
            >
              设为当前群默认配置
            </Button>
          )}
        </div>
        {presets.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <span className="text-xs font-medium text-muted-foreground">已存预设：</span>
            {presets.map((preset) => {
              const isSelected = config.presetId === preset.id || boundPresetId === preset.id
              return (
                <div
                  key={preset.id}
                  className={`inline-flex items-center gap-1 rounded-full border py-0.5 pl-2.5 pr-1 text-xs transition-colors ${
                    isSelected
                      ? 'border-emerald-600/60 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                      : 'border-slate-200 bg-slate-50 text-foreground hover:border-emerald-400 dark:border-zinc-700 dark:bg-zinc-800'
                  }`}
                >
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onApplyPreset(preset)}
                    className="appearance-none cursor-pointer border-0 bg-transparent px-0.5 py-0.5 text-xs font-medium text-inherit hover:text-emerald-700 disabled:opacity-50"
                  >
                    {preset.name}
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    title="删除预设"
                    aria-label={`删除预设 ${preset.name}`}
                    className="appearance-none cursor-pointer inline-flex h-5 w-5 items-center justify-center rounded-full border-0 bg-transparent text-xs text-muted-foreground transition-colors hover:bg-red-100 hover:text-red-600 disabled:opacity-40"
                    onClick={() => void onDeletePreset(preset.id)}
                  >
                    ×
                  </button>
                </div>
              )
            })}
          </div>
        )}
        {statusNote && (
          <p className="text-xs text-emerald-700 dark:text-emerald-400">{statusNote}</p>
        )}
      </div>
    </section>
  )
}
