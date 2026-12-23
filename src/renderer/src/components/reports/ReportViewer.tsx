import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { GeneratedReportRecord } from './types'
import { ReportEmptyState } from './ReportEmptyState'
import { ReportToolbar } from './ReportToolbar'
import { ReportZoomBar } from './ReportZoomBar'
import type { ReportTemplateSelectionId } from '../../../../shared/report-templates'
import {
  REPORT_V2_THEMES,
  adaptV1ReportToV2,
  renderReportDocumentV2Html,
  type ReportV2ThemeId
} from '../../../../shared/report-v2'
import type { Contact } from '../../../../shared/types'
import { WechatShareCardDialog } from './WechatShareCardDialog'
import { PersonalWechatSendDialog } from '../chat/PersonalWechatSendDialog'
import { supportsPersonalWechatSend } from '../../utils/runtime-environment'

interface ReportViewerProps {
  report: GeneratedReportRecord | null
  hasReports: boolean
  onBackToConfigure: () => void
  onRegenerate: () => void
  onCopyImage: (report: GeneratedReportRecord) => Promise<{ success: boolean; error?: string }>
  onReveal: (report: GeneratedReportRecord) => Promise<{ success: boolean; error?: string }>
  onSwitchTemplate: (
    report: GeneratedReportRecord,
    templateId: ReportTemplateSelectionId
  ) => Promise<{ success: boolean; error?: string }>
  onSwitchThemeV2?: (
    report: GeneratedReportRecord,
    themeId: ReportV2ThemeId
  ) => Promise<{ success: boolean; error?: string }>
  sendTarget?: Contact | null
  personalWechatSendSupported?: boolean
  onOpenPersonalWechatSettings?: () => void
}

const calculateFitZoom = (
  viewportWidth: number,
  viewportHeight: number,
  imageWidth: number,
  imageHeight: number
): number =>
  Math.min(
    1,
    Math.min(
      Math.max(1, viewportWidth - 44) / imageWidth,
      Math.max(1, viewportHeight - 44) / imageHeight
    )
  )

const normalizeFitZoom = (value: number): number =>
  Math.max(0.0001, Math.floor(value * 10_000) / 10_000)

export function ReportViewer({
  report,
  hasReports,
  onBackToConfigure,
  onRegenerate,
  onCopyImage,
  onReveal,
  onSwitchTemplate,
  onSwitchThemeV2,
  sendTarget = null,
  personalWechatSendSupported = supportsPersonalWechatSend,
  onOpenPersonalWechatSettings
}: ReportViewerProps): React.ReactElement {
  const [zoom, setZoom] = useState(1)
  const [fitZoom, setFitZoom] = useState(1)
  const [status, setStatus] = useState('')
  const [imageError, setImageError] = useState('')
  const [isSwitchingTemplate, setIsSwitchingTemplate] = useState(false)
  const [shareDialogOpen, setShareDialogOpen] = useState(false)
  const [sendDialogOpen, setSendDialogOpen] = useState(false)
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null)
  const [viewMode, setViewMode] = useState<'image' | 'v2'>('image')
  const [activeV2ThemeId, setActiveV2ThemeId] = useState<ReportV2ThemeId>('v2-clean')
  const viewportRef = useRef<HTMLDivElement>(null)

  const resolvedDocV2 = useMemo(() => {
    if (!report) return null
    if (report.documentV2) return report.documentV2
    if (report.reportSnapshot && report.reportMetadata) {
      return adaptV1ReportToV2(report.reportSnapshot, report.reportMetadata, {
        id: report.id,
        themeId: activeV2ThemeId
      })
    }
    return null
  }, [activeV2ThemeId, report])

  const renderedV2Html = useMemo(() => {
    if (!resolvedDocV2) return ''
    return renderReportDocumentV2Html(resolvedDocV2, { themeId: activeV2ThemeId })
  }, [activeV2ThemeId, resolvedDocV2])

  useEffect(() => {
    setSendDialogOpen(false)
    const frame = window.requestAnimationFrame(() => {
      setStatus('')
      setImageError('')
      setIsSwitchingTemplate(false)
      setShareDialogOpen(false)
      setZoom(1)
      setFitZoom(1)
      setNaturalSize(null)
      if (report?.schemaVersion === 2 && report.documentV2) {
        setViewMode('v2')
        setActiveV2ThemeId(report.documentV2.meta.generationConfig.themeId)
      } else {
        setViewMode('image')
        setActiveV2ThemeId(report?.generationConfig?.themeId || 'v2-clean')
      }
    })
    return () => window.cancelAnimationFrame(frame)
  }, [report?.id])

  const title = useMemo(() => (report ? `${report.contactName} 群聊日报` : 'AI 日报'), [report])
  const sendToGroupHint = !personalWechatSendSupported
    ? '仅支持 macOS 和 Windows'
    : !sendTarget
      ? '未找到这份日报对应的群聊'
      : !report?.pngPath
        ? '当前报告缺少可发送的 PNG 文件'
        : '打开确认窗口，将日报图片发送到当前群聊'
  const canSendToGroup = Boolean(personalWechatSendSupported && sendTarget && report?.pngPath)

  const measureFitZoom = (): number | null => {
    const viewport = viewportRef.current
    if (!viewport || !naturalSize?.width || !naturalSize.height) return null
    return calculateFitZoom(
      viewport.clientWidth,
      viewport.clientHeight,
      naturalSize.width,
      naturalSize.height
    )
  }

  const fitPage = (): void => {
    const nextFitZoom = measureFitZoom()
    if (!nextFitZoom) return
    setFitZoom(normalizeFitZoom(nextFitZoom))
    setZoom(1)
  }

  const showActualSize = (): void => {
    if (!fitZoom) return
    setZoom(Math.min(64, Math.max(0.25, Number((1 / fitZoom).toFixed(4)))))
  }

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport || !naturalSize?.width || !naturalSize.height) return
    const updateFitZoom = (): void => {
      const nextFitZoom = calculateFitZoom(
        viewport.clientWidth,
        viewport.clientHeight,
        naturalSize.width,
        naturalSize.height
      )
      setFitZoom(normalizeFitZoom(nextFitZoom))
    }
    updateFitZoom()
    const observer = new ResizeObserver(updateFitZoom)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [naturalSize?.height, naturalSize?.width])

  const handleCopy = async (): Promise<void> => {
    if (!report) return
    const result = await onCopyImage(report)
    setStatus(result.success ? '图片已复制' : result.error || '复制图片失败')
  }

  const handleReveal = async (): Promise<void> => {
    if (!report) return
    const result = await onReveal(report)
    setStatus(result.success ? '已打开报告所在文件夹' : result.error || '打开文件夹失败')
  }

  const handleSwitchTemplate = async (templateId: ReportTemplateSelectionId): Promise<void> => {
    if (!report || isSwitchingTemplate) return
    if (report.templateId === templateId) {
      setStatus('当前已是所选模板')
      return
    }
    setIsSwitchingTemplate(true)
    setStatus('正在使用已有日报数据切换模板…')
    try {
      const result = await onSwitchTemplate(report, templateId)
      setStatus(result.success ? '模板已切换，无需重新生成内容' : result.error || '模板切换失败')
    } finally {
      setIsSwitchingTemplate(false)
    }
  }

  const handleSwitchThemeV2 = async (themeId: ReportV2ThemeId): Promise<void> => {
    if (!report) return
    setActiveV2ThemeId(themeId)
    setViewMode('v2')
    if (!onSwitchThemeV2) {
      setStatus('已即时切换主题预览，无需重新调用 AI')
      return
    }
    setIsSwitchingTemplate(true)
    setStatus('主题已即时生效，正在同步更新本地 HTML 与高清 PNG…')
    try {
      const result = await onSwitchThemeV2(report, themeId)
      setStatus(
        result.success
          ? '已切换主题并同步更新 PNG 长图（零 AI 调用）'
          : result.error || '同步 PNG 失败，互动预览仍可用'
      )
    } finally {
      setIsSwitchingTemplate(false)
    }
  }

  if (!report) {
    return (
      <main className="report-viewer">
        <ReportEmptyState
          icon="spark"
          title={hasReports ? '选择一份历史日报' : 'AI日报'}
          message={
            hasReports
              ? '从左侧历史报告中选择一份日报，查看本地保存的长图和文件信息。'
              : '还没有生成过日报。选择一个群聊，让 AI 自动整理讨论重点、热点话题和重要消息。'
          }
          actionLabel="开始生成日报"
          onAction={onBackToConfigure}
        />
      </main>
    )
  }

  return (
    <main className="report-viewer">
      <header className="report-viewer-header">
        <div>
          <h1>{title}</h1>
          <p>
            {report.dateRange} · 基于 {report.messageCount} 条消息生成 · AI 生成内容，请核对重要信息
          </p>
        </div>
        <ReportToolbar
          canCopyImage={Boolean(report.generatedImage)}
          canReveal={Boolean(report.pngPath || report.htmlPath)}
          canShare={Boolean(report.pngPath)}
          canSendToGroup={canSendToGroup}
          sendToGroupHint={sendToGroupHint}
          canSwitchTemplate={Boolean(
            (report.reportSnapshot && report.reportMetadata) ||
            report.reportRenderSnapshot ||
            (report.htmlStatus === 'ready' && report.htmlPath)
          )}
          currentTemplateId={report.templateId}
          isSwitchingTemplate={isSwitchingTemplate}
          onSwitchTemplate={(templateId) => void handleSwitchTemplate(templateId)}
          onRegenerate={onRegenerate}
          onCopyImage={() => void handleCopy()}
          onReveal={() => void handleReveal()}
          onShare={() => setShareDialogOpen(true)}
          onSendToGroup={() => setSendDialogOpen(true)}
        />
      </header>
      {resolvedDocV2 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/25 px-4 py-2 text-xs">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setViewMode('v2')}
              className={`appearance-none cursor-pointer rounded-md border px-2.5 py-1 font-medium transition-colors ${
                viewMode === 'v2'
                  ? 'border-emerald-600 bg-emerald-600 text-white'
                  : 'border-slate-200 bg-white text-foreground hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900'
              }`}
            >
              日报 2.0 排版阅读
            </button>
            <button
              type="button"
              onClick={() => setViewMode('image')}
              className={`appearance-none cursor-pointer rounded-md border px-2.5 py-1 font-medium transition-colors ${
                viewMode === 'image'
                  ? 'border-emerald-600 bg-emerald-600 text-white'
                  : 'border-slate-200 bg-white text-foreground hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900'
              }`}
            >
              高清 PNG 长图
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5" aria-label="日报 2.0 主题热切">
            <span className="text-[11px] text-muted-foreground">免重算切主题：</span>
            {REPORT_V2_THEMES.map((theme) => (
              <button
                key={theme.id}
                type="button"
                disabled={isSwitchingTemplate}
                onClick={() => void handleSwitchThemeV2(theme.id)}
                className={`appearance-none cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                  activeV2ThemeId === theme.id && viewMode === 'v2'
                    ? 'border-emerald-600 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                    : 'border-slate-200 bg-white text-muted-foreground hover:border-emerald-400 hover:text-foreground dark:border-zinc-700 dark:bg-zinc-900'
                }`}
              >
                {theme.name}
              </button>
            ))}
          </div>
        </div>
      )}
      {status && <div className="report-viewer-status">{status}</div>}
      <div className="report-viewer-stage" ref={viewportRef}>
        {viewMode === 'v2' && renderedV2Html ? (
          <div className="flex h-full w-full justify-center overflow-auto bg-muted/20 p-4">
            <iframe
              title={`${title} 2.0 预览`}
              sandbox=""
              srcDoc={renderedV2Html}
              className="min-h-[780px] rounded-xl border border-border bg-white shadow-sm"
              style={{
                width: activeV2ThemeId === 'v2-wide-intel' ? 'min(100%, 1140px)' : '480px',
                height: '100%'
              }}
            />
          </div>
        ) : report.generatedImage && !imageError ? (
          <div className="report-canvas">
            <img
              src={report.generatedImage}
              alt={title}
              style={{
                width: naturalSize
                  ? `${Math.max(1, Math.round(naturalSize.width * fitZoom * zoom))}px`
                  : undefined
              }}
              onLoad={(event) => {
                const image = event.currentTarget
                const nextSize = {
                  width: image.naturalWidth,
                  height: image.naturalHeight
                }
                setNaturalSize(nextSize)
                const viewport = viewportRef.current
                if (viewport) {
                  const fittedZoom = calculateFitZoom(
                    viewport.clientWidth,
                    viewport.clientHeight,
                    nextSize.width,
                    nextSize.height
                  )
                  setFitZoom(normalizeFitZoom(fittedZoom))
                  setZoom(1)
                }
              }}
              onError={() => {
                setImageError('日报图片加载失败')
              }}
            />
          </div>
        ) : (
          <ReportEmptyState
            title={imageError || '暂无 PNG 预览'}
            message={
              report.htmlPath
                ? 'HTML 已保存，可以打开文件夹查看报告文件。'
                : '当前记录没有可预览的报告文件。'
            }
            actionLabel="返回配置"
            onAction={onBackToConfigure}
          />
        )}
      </div>
      {viewMode === 'image' && (
        <ReportZoomBar
          zoom={zoom}
          onZoomChange={setZoom}
          onFitPage={fitPage}
          onActualSize={showActualSize}
        />
      )}
      {shareDialogOpen && report.pngPath && (
        <WechatShareCardDialog
          pngPath={report.pngPath}
          initialTitle={`${report.contactName}日报 · ${report.reportDate}`}
          initialDescription={`基于 ${report.messageCount} 条群聊消息生成的 AI 日报`}
          onClose={() => setShareDialogOpen(false)}
        />
      )}
      {sendDialogOpen && report.pngPath && sendTarget && (
        <PersonalWechatSendDialog
          contact={sendTarget}
          isGroupChat
          initialMode="image"
          initialImage={{
            path: report.pngPath,
            name: report.pngPath.split(/[\\/]/).pop() || '群聊日报.png'
          }}
          onClose={() => setSendDialogOpen(false)}
          onOpenPersonalWechatSettings={onOpenPersonalWechatSettings}
        />
      )}
    </main>
  )
}
