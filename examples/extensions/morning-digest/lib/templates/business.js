'use strict'

/** A · 简约商务：白底、数据卡片、适合工作群。 */

const { escapeHtml } = require('./shared')

module.exports = {
  id: 'business',
  name: '简约商务',
  description: '白底与浅灰数据卡片，信息密度适中，适合工作群。',
  order: ['overview', 'hotTopics', 'notices', 'todos', 'links', 'activeMembers', 'messageTypes', 'mediaSummary', 'aiSummary', 'coverage'],
  css: `
body { background: #f3f6f8; color: #18212f; --md-text: #18212f; --md-muted: #64748b; --md-border: #e2e8f0; --md-card: #ffffff; --md-soft: #f1f5f9; --md-chip: #e8eef5; --md-warn: #b45309; }
.md-wrap { max-width: 100%; }
.md-header { padding: 1.5rem 1.25rem 1.25rem; background: #ffffff; border-bottom: 0.25rem solid var(--md-primary); }
.md-kicker { font-size: 0.7rem; letter-spacing: 0.14em; color: var(--md-primary); font-weight: 700; text-transform: uppercase; }
.md-title { margin: 0.35rem 0 0.25rem; font-size: 1.6rem; line-height: 1.25; }
.md-subtitle { margin: 0; font-size: 0.9rem; color: var(--md-muted); }
.md-meta { margin-top: 0.6rem; font-size: 0.78rem; color: var(--md-muted); display: flex; flex-wrap: wrap; gap: 0.5rem; }
.md-meta span { padding: 0.1rem 0.55rem; border-radius: 999px; background: #f1f5f9; border: 1px solid #e2e8f0; }
`,
  header(data, ctx) {
    return `<header class="md-header">
  <div class="md-kicker">TraceMemo · 群聊晨报</div>
  <h1 class="md-title">${escapeHtml(data.title || ctx.headline)}</h1>
  <p class="md-subtitle">${escapeHtml(data.subtitle || (data.title ? ctx.headline : ''))}</p>
  <div class="md-meta">
    ${data.showGroupName && data.groupName ? `<span>${escapeHtml(data.groupName)}</span>` : ''}
    <span>${escapeHtml(data.dateLabel)}</span>
    <span>${escapeHtml(data.rangeLabel)}</span>
    ${ctx.partLabel ? `<span class="md-part-badge">${escapeHtml(ctx.partLabel)}</span>` : ''}
  </div>
</header>`
  },
  footer(data, ctx) {
    return `<footer class="md-footer"><span>${escapeHtml(data.footerNote || '由 TraceMemo 扩展「自定义 AI 晨报」生成')}</span><span>${escapeHtml(data.generatedAtLabel)}</span></footer>`
  }
}
