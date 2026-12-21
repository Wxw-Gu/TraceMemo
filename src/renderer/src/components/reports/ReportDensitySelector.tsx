import React from 'react'
import { REPORT_DENSITY_SPECS, type ReportDensity } from '../../../../shared/report-v2'
import { SegmentedControl, SegmentedControlItem } from '../ui'

interface ReportDensitySelectorProps {
  value?: ReportDensity
  disabled?: boolean
  onChange?: (value: ReportDensity) => void
}

const DENSITY_ORDER: readonly ReportDensity[] = ['concise', 'standard', 'deep']

const DENSITY_SHORT_LABEL: Record<ReportDensity, { title: string; subtitle: string }> = {
  concise: { title: '简洁', subtitle: '30秒速览 · 最多3话题/1图' },
  standard: { title: '标准', subtitle: '均衡完整 · 最多5话题/3图' },
  deep: { title: '深度', subtitle: '完整复盘 · 最多8话题/6图' }
}

export function ReportDensitySelector({
  value = 'standard',
  disabled = false,
  onChange
}: ReportDensitySelectorProps): React.ReactElement {
  const isReadonlyFallback = !onChange
  const isDisabled = disabled || isReadonlyFallback
  const activeSpec = REPORT_DENSITY_SPECS[value] || REPORT_DENSITY_SPECS.standard

  return (
    <section className="report-config-section">
      <div className="report-section-heading">
        <h3>内容密度</h3>
        <span>
          {isReadonlyFallback
            ? '当前提示词使用标准密度'
            : `${activeSpec.label} · 输入预算 ${Math.round(activeSpec.maxInputTokens / 1000)}k Token · 最多 ${activeSpec.maxImages} 张热图`}
        </span>
      </div>
      <SegmentedControl
        className="report-density-options w-full"
        aria-label="内容密度"
        value={value}
        disabled={isDisabled}
        onValueChange={(nextValue) => {
          if (nextValue === 'concise' || nextValue === 'standard' || nextValue === 'deep') {
            onChange?.(nextValue)
          }
        }}
      >
        {DENSITY_ORDER.map((key) => (
          <SegmentedControlItem
            key={key}
            className="h-auto min-h-11 flex-col gap-0.5 whitespace-normal px-2 py-1.5 text-center"
            value={key}
          >
            <span>{DENSITY_SHORT_LABEL[key].title}</span>
            <small className="text-[11px] opacity-80">{DENSITY_SHORT_LABEL[key].subtitle}</small>
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </section>
  )
}
