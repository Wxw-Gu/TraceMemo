'use strict'

/** B · 新闻早报：报头 + 头条 + 分区，热点优先。 */

const { escapeHtml } = require('./shared')

module.exports = {
  id: 'news',
  name: '新闻早报',
  description: '报纸风格：报头日期、头条标题、热点与重要新闻分区。',
  order: ['hotTopics', 'notices', 'links', 'todos', 'overview', 'activeMembers', 'messageTypes', 'mediaSummary', 'aiSummary', 'coverage'],
  css: `
body { background: #fbf8f1; color: #1c1a17; --md-text: #1c1a17; --md-muted: #6b6257; --md-border: #e3dccd; --md-card: #fffdf8; --md-soft: #f6f0e3; --md-chip: #efe6d4; --md-warn: #9a3412; font-family: "Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", "STSong", serif; }
.md-header { padding: 1.25rem 1.25rem 0.9rem; border-bottom: 0.4rem double #1c1a17; }
.md-masthead { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid #1c1a17; padding-bottom: 0.35rem; }
.md-masthead-title { font-size: 1.5rem; font-weight: 900; letter-spacing: 0.2em; }
.md-masthead-date { font-size: 0.75rem; color: var(--md-muted); }
.md-headline { margin: 0.9rem 0 0; font-size: 1.55rem; font-weight: 900; line-height: 1.3; text-align: center; }
.md-standfirst { margin: 0.4rem 0 0; font-size: 0.85rem; color: var(--md-muted); text-align: center; }
.md-meta { margin-top: 0.7rem; font-size: 0.75rem; color: var(--md-muted); display: flex; flex-wrap: wrap; gap: 0.4rem 0.9rem; justify-content: center; }
.md-h2 { font-size: 1.05rem; border-bottom: 2px solid var(--md-primary); padding-bottom: 0.2rem; }
.md-section { padding-top: 0.25rem; }
.md-kpi { border-radius: 0; }
.md-topic, .md-notice, .md-link, .md-todo { border-radius: 0; border-width: 0 0 1px 0; background: transparent; padding: 0.5rem 0.25rem; }
.md-part-badge { border-radius: 0; }
`,
  header(data, ctx) {
    return `<header class="md-header">
  <div class="md-masthead">
    <span class="md-masthead-title">${escapeHtml(data.title || '群聊早报')}</span>
    <span class="md-masthead-date">${escapeHtml(data.dateLabel)}${ctx.partLabel ? ` · ${escapeHtml(ctx.partLabel)}` : ''}</span>
  </div>
  <h1 class="md-headline">${escapeHtml(ctx.headline)}</h1>
  ${data.subtitle ? `<p class="md-standfirst">${escapeHtml(data.subtitle)}</p>` : ''}
  <div class="md-meta">
    ${data.showGroupName && data.groupName ? `<span>${escapeHtml(data.groupName)}</span>` : ''}
    <span>统计时段 ${escapeHtml(data.rangeLabel)}</span>
  </div>
</header>`
  },
  footer(data) {
    return `<footer class="md-footer"><span>${escapeHtml(data.footerNote || 'TraceMemo 扩展「自定义 AI 晨报」出品')}</span><span>${escapeHtml(data.generatedAtLabel)}</span></footer>`
  }
}
