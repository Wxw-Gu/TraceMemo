import React from 'react'
import {
  REPORT_V2_THEMES,
  type ReportProtocolVersion,
  type ReportV2ThemeId
} from '../../../../shared/report-v2'
import { SegmentedControl, SegmentedControlItem } from '../ui'
import { ReportTemplateSelector, type ReportTemplateSelectionId } from './ReportTemplateSelector'

interface ReportThemeSelectorV2Props {
  protocolVersion: ReportProtocolVersion
  themeId: ReportV2ThemeId
  legacyTemplateId: ReportTemplateSelectionId
  disabled?: boolean
  onProtocolVersionChange: (version: ReportProtocolVersion) => void
  onThemeIdChange: (themeId: ReportV2ThemeId) => void
  onLegacyTemplateIdChange: (templateId: ReportTemplateSelectionId) => void
}

const THEME_SWATCHES: Record<ReportV2ThemeId, { bg: string; bar: string; accent: string }> = {
  'v2-clean': { bg: '#edf5f0', bar: '#0f8a5f', accent: '#159469' },
  'v2-editorial': { bg: '#faf7f0', bar: '#1e1915', accent: '#8c3b2b' },
  'v2-dark': { bg: '#101622', bar: '#132a2e', accent: '#34d399' },
  'v2-wide-intel': { bg: '#eef2f6', bar: '#0f4c5c', accent: '#0f766e' }
}

export function ReportThemeSelectorV2({
  protocolVersion,
  themeId,
  legacyTemplateId,
  disabled = false,
  onProtocolVersionChange,
  onThemeIdChange,
  onLegacyTemplateIdChange
}: ReportThemeSelectorV2Props): React.ReactElement {
  return (
    <section className="report-config-section space-y-3">
      <div className="report-section-heading">
        <h3>视觉渲染主题</h3>
        <span>
          {protocolVersion === 2
            ? '四套官方 2.0 主题共享同一份结构化内容，生成后可免重算实时切换'
            : '经典 V1 模板与社区模板市场兼容模式'}
        </span>
      </div>

      <SegmentedControl
        aria-label="日报引擎版本"
        value={String(protocolVersion)}
        disabled={disabled}
        onValueChange={(val) => onProtocolVersionChange(val === '1' ? 1 : 2)}
      >
        <SegmentedControlItem value="2">日报 2.0 官方主题（推荐）</SegmentedControlItem>
        <SegmentedControlItem value="1">经典 V1 与社区模板市场</SegmentedControlItem>
      </SegmentedControl>

      {protocolVersion === 2 ? (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {REPORT_V2_THEMES.map((theme) => {
            const active = themeId === theme.id
            const swatch = THEME_SWATCHES[theme.id]
            return (
              <button
                key={theme.id}
                type="button"
                disabled={disabled}
                onClick={() => onThemeIdChange(theme.id)}
                className={`appearance-none cursor-pointer flex items-start gap-3 rounded-xl border p-3 text-left transition-all ${
                  active
                    ? 'border-emerald-600 bg-emerald-50/80 shadow-sm dark:bg-emerald-950/30'
                    : 'border-slate-200 bg-white hover:border-emerald-400 dark:border-zinc-700 dark:bg-zinc-900'
                }`}
              >
                <div
                  className="mt-0.5 flex h-12 w-12 shrink-0 flex-col overflow-hidden rounded-lg border border-black/10"
                  style={{ background: swatch.bg }}
                  aria-hidden="true"
                >
                  <div className="h-3 w-full" style={{ background: swatch.bar }} />
                  <div className="flex flex-1 flex-col justify-center gap-1 p-1.5">
                    <div
                      className="h-1.5 w-3/4 rounded-full"
                      style={{ background: swatch.accent }}
                    />
                    <div className="h-1 w-full rounded-full bg-current opacity-20" />
                    <div className="h-1 w-2/3 rounded-full bg-current opacity-20" />
                  </div>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1">
                    <strong className="text-sm font-semibold text-foreground">{theme.name}</strong>
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {theme.platform === 'desktop' ? '宽屏多栏' : '手机长图'}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                    {theme.label}
                  </div>
                  <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
                    {theme.tagline}
                  </p>
                </div>
              </button>
            )
          })}
        </div>
      ) : (
        <ReportTemplateSelector
          value={legacyTemplateId}
          onChange={onLegacyTemplateIdChange}
          disabled={disabled}
        />
      )}
    </section>
  )
}
