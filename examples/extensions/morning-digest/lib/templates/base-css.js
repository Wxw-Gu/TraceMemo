'use strict'

/** 内置模板共享的基础样式：结构类名固定，配色与版式由各模板覆盖。 */

const BASE_CSS = `
html { font-size: 16px; -webkit-text-size-adjust: 100%; }
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}
.md-wrap { padding: 1.5rem 1.25rem 1.75rem; }
.md-section { margin-top: 1.25rem; }
.md-h2 { margin: 0 0 0.6rem; font-size: 1rem; font-weight: 700; letter-spacing: 0.02em; }
.md-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.5rem; }
.md-li { display: flex; gap: 0.6rem; align-items: flex-start; }
.md-p { margin: 0.3rem 0; font-size: 0.9rem; }
.md-empty { margin: 0.2rem 0; font-size: 0.85rem; opacity: 0.7; }
.md-kpis { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.6rem; }
.md-kpi { padding: 0.75rem 0.6rem; border-radius: 0.6rem; background: var(--md-card); border: 1px solid var(--md-border); }
.md-kpi-value { font-size: 1.35rem; font-weight: 700; color: var(--md-primary); line-height: 1.2; }
.md-kpi-label { font-size: 0.75rem; color: var(--md-muted); margin-top: 0.2rem; }
.md-kpi-extra { display: block; font-size: 0.7rem; opacity: 0.85; }
.md-types { display: flex; flex-direction: column; gap: 0.4rem; }
.md-type-row { display: grid; grid-template-columns: 3.5rem 1fr 6rem; align-items: center; gap: 0.5rem; font-size: 0.8rem; }
.md-type-name { color: var(--md-muted); }
.md-type-bar { height: 0.5rem; border-radius: 999px; background: var(--md-border); overflow: hidden; }
.md-type-fill { display: block; height: 100%; background: var(--md-primary); border-radius: 999px; }
.md-type-count { text-align: right; color: var(--md-muted); font-variant-numeric: tabular-nums; }
.md-rank { align-items: center; font-size: 0.85rem; }
.md-rank-index { width: 1.4rem; height: 1.4rem; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; background: var(--md-card); border: 1px solid var(--md-border); font-size: 0.75rem; flex-shrink: 0; }
.md-rank-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.md-rank-count { color: var(--md-muted); font-variant-numeric: tabular-nums; }
.md-topic, .md-notice, .md-link, .md-todo { flex: 1; padding: 0.6rem 0.75rem; border-radius: 0.6rem; background: var(--md-card); border: 1px solid var(--md-border); }
.md-topic-title, .md-notice-title, .md-todo-task { font-weight: 600; font-size: 0.9rem; }
.md-topic-detail, .md-notice-meta, .md-link-meta, .md-todo-meta { font-size: 0.8rem; color: var(--md-muted); margin-top: 0.15rem; }
.md-topic-participants { display: inline-block; margin-top: 0.3rem; font-size: 0.72rem; padding: 0.05rem 0.45rem; border-radius: 999px; background: var(--md-chip); }
.md-link-url { font-size: 0.8rem; word-break: break-all; color: var(--md-primary); }
.md-todo-index { width: 1.4rem; height: 1.4rem; border-radius: 0.35rem; background: var(--md-primary); color: #fff; display: inline-flex; align-items: center; justify-content: center; font-size: 0.75rem; flex-shrink: 0; }
.md-excerpt { padding: 0.5rem 0.7rem; border-left: 3px solid var(--md-primary); background: var(--md-card); font-size: 0.82rem; }
.md-ai { padding: 0.9rem 1rem; border-radius: 0.75rem; background: var(--md-soft); border: 1px solid var(--md-border); }
.md-conclusion { font-weight: 600; }
.md-coverage { padding-top: 0.9rem; border-top: 1px dashed var(--md-border); }
.md-covs { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 0.4rem; }
.md-cov { display: flex; flex-direction: column; align-items: center; padding: 0.4rem; border-radius: 0.5rem; background: var(--md-card); border: 1px solid var(--md-border); font-size: 0.72rem; color: var(--md-muted); }
.md-cov b { font-size: 0.95rem; color: var(--md-text); }
.md-cov b.md-warn { color: var(--md-warn); }
.md-warn-text { margin: 0.5rem 0 0; font-size: 0.78rem; color: var(--md-warn); }
.md-cov-summary { margin: 0.6rem 0 0; font-size: 0.72rem; color: var(--md-muted); line-height: 1.5; }
.md-footer { margin-top: 1.25rem; padding-top: 0.75rem; border-top: 1px solid var(--md-border); font-size: 0.72rem; color: var(--md-muted); display: flex; justify-content: space-between; gap: 0.75rem; }
.md-part-badge { display: inline-block; margin-left: 0.5rem; padding: 0 0.5rem; border-radius: 999px; background: var(--md-primary); color: #fff; font-size: 0.65rem; vertical-align: middle; }
`

module.exports = { BASE_CSS }
