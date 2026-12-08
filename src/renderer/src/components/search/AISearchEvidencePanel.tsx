import * as React from 'react'
import { Button, EmptyState } from '../ui'
import { derivedSnippetPrefix, evidenceSourceBadges } from './evidenceSourceLabels'
import type { EvidenceItem } from './searchTypes'
import { formatMessageTime, messageIdentity, messageText, senderName } from './searchUtils'

export interface AISearchEvidencePanelProps {
  className?: string
  evidence: EvidenceItem[]
  collectionCount: number
  selectedEvidence: number
  evidenceFlash: { index: number; nonce: number }
  senderNames: Record<string, string>
  hasMoreEvidence: boolean
  onFocusEvidence: (index: number) => void
  onJumpToEvidence: (index: number) => void
  onLoadMoreEvidence: () => void
  onClose?: () => void
  setEvidenceCardRef: (index: number, node: HTMLElement | null) => void
}

export function AISearchEvidencePanel({
  className,
  evidence,
  collectionCount,
  selectedEvidence,
  evidenceFlash,
  senderNames,
  hasMoreEvidence,
  onFocusEvidence,
  onJumpToEvidence,
  onLoadMoreEvidence,
  onClose,
  setEvidenceCardRef
}: AISearchEvidencePanelProps): React.ReactElement {
  return (
    <aside
      id="ai-search-evidence-panel"
      className={`ai-search-evidence-panel min-h-0 min-w-0 overflow-y-auto border-l border-border bg-surface-muted px-3.5 py-4 [@media(max-height:820px)]:pt-3 ${className || ''}`}
    >
      <div className="ai-search-evidence-heading mb-3.5 flex items-start justify-between gap-2.5">
        <div className="flex flex-col gap-0.5">
          <span className="text-[10px] leading-[15px] text-muted-foreground">可追溯数据</span>
          <strong className="text-sm font-bold leading-5 text-foreground">证据与来源</strong>
        </div>
        <span className="flex items-center gap-1.5">
          {collectionCount > 0 && (
            <span className="whitespace-nowrap rounded-md bg-accent px-1.5 py-0.5 text-[10px] font-bold leading-4 text-accent-foreground">
              {evidence.length}/{collectionCount} 条样本
            </span>
          )}
          {onClose && (
            <Button
              variant="ghost"
              size="icon"
              className="ai-search-evidence-close h-7 w-7"
              aria-label="收起证据面板"
              title="收起证据面板"
              onClick={onClose}
            >
              <span aria-hidden>×</span>
            </Button>
          )}
        </span>
      </div>
      {evidence.length ? (
        evidence.map((item, index) => {
          const selected = selectedEvidence === index
          const flashing = evidenceFlash.index === index
          const evidenceLabel = item.evidenceId || `E${index + 1}`
          const evidenceSender = senderName(item.message, item.contact, senderNames)
          const badges = evidenceSourceBadges(item)
          return (
            <article
              key={`${messageIdentity(item.message)}-${index}-${flashing ? evidenceFlash.nonce : 0}`}
              ref={(node) => setEvidenceCardRef(index, node)}
              className={`group relative mb-2 block w-full rounded-md border bg-surface-elevated p-3 text-left text-foreground shadow-surface transition-colors duration-fast ease-tm-standard has-[:hover]:border-primary ${selected ? 'border-primary bg-accent' : 'border-border'} ${flashing ? 'focus-flash ai-search-evidence-focus-flash' : ''}`}
              style={{ animationDelay: `${Math.min(index, 7) * 45}ms` }}
            >
              <button
                type="button"
                className="absolute inset-0 z-0 cursor-pointer rounded-md border-0 bg-transparent p-0 hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                aria-label={`选择证据 ${evidenceLabel}，${evidenceSender}`}
                onClick={() => onFocusEvidence(index)}
              >
                <span className="sr-only">选择这条证据</span>
              </button>
              <div className="pointer-events-none relative z-[1]">
                <span className="flex justify-between gap-2">
                  <strong className="overflow-hidden text-ellipsis whitespace-nowrap text-[11px] font-bold">
                    {evidenceLabel} · {evidenceSender}
                  </strong>
                  <time className="shrink-0 text-[9px] text-muted-foreground">
                    {formatMessageTime(item.message)}
                  </time>
                </span>
                <span className="mt-0.5 block text-[10px] leading-[15px] text-primary">
                  {item.contact.m_nsNickName}
                </span>
                {/*
                  来源标签：消息类型 + 派生来源。
                  两者正交，最多两个；不做 tooltip，避免把右栏撑成说明文档。
                */}
                {badges.length > 0 && (
                  <span className="mt-1 flex flex-wrap items-center gap-1">
                    {badges.map((badge) => (
                      <span
                        key={badge.key}
                        data-testid={`evidence-badge-${badge.key}`}
                        className="rounded-sm bg-accent px-1.5 py-0.5 text-[10px] font-semibold leading-[14px] text-primary"
                      >
                        {badge.label}
                      </span>
                    ))}
                  </span>
                )}
                <span className="mt-[7px] block overflow-hidden text-[11px] leading-[17px] text-muted-foreground [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:3]">
                  {/* 派生命中内容必须自报来源，不能被读成群友真发过这段文字。 */}
                  {derivedSnippetPrefix(item.derivedSource) && (
                    <span className="font-semibold text-primary">
                      {derivedSnippetPrefix(item.derivedSource)}
                    </span>
                  )}
                  {messageText(item.message)}
                </span>
                {/* 命中解释：明确告诉用户"命中的是图里的这段文字"，
                    避免被读成群友真的发过一条这样的文字消息。 */}
                {item.derivedSource === 'image_ocr' && item.imageOcrText && (
                  <span
                    className="mt-1 block overflow-hidden text-[11px] leading-[17px] text-foreground [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:3]"
                    data-testid="evidence-image-ocr-snippet"
                  >
                    “{item.imageOcrText}”
                  </span>
                )}
                <Button
                  variant="link"
                  size="sm"
                  className="pointer-events-auto relative z-[2] mt-1.5 h-auto p-0 text-[10px] font-bold"
                  onClick={() => onJumpToEvidence(index)}
                >
                  跳转到原聊天 ↗
                </Button>
              </div>
            </article>
          )
        })
      ) : (
        <EmptyState
          className="min-h-[260px] border-0 bg-transparent px-6 py-8"
          icon={<span className="text-[34px] leading-none opacity-60">⌕</span>}
          title="等待检索结果"
          description="分析完成后，这里会显示支持结论的原始消息。"
        />
      )}
      {hasMoreEvidence && (
        <Button
          variant="outline"
          size="sm"
          className="mb-3 mt-1 w-full text-[11px] font-bold text-primary"
          onClick={onLoadMoreEvidence}
        >
          加载更多证据
        </Button>
      )}
    </aside>
  )
}
