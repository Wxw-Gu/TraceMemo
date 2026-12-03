'use strict'

/** 自定义模板引擎：只做 {{变量}} 替换，不提供逻辑与原始 HTML 注入；变量值全部预先转义。 */

const { SECTION_VARIABLES, buildSections, renderGroup } = require('./sections')
const { BASE_CSS } = require('./base-css')
const { escapeHtml, coverageSummary } = require('./shared')

const VARIABLE_PATTERN = /\{\{\s*([A-Za-z0-9_.]+)\s*\}\}/g

const FORBIDDEN = [
  { pattern: /<\s*script\b/i, reason: '不允许 <script> 标签' },
  { pattern: /<\s*iframe\b/i, reason: '不允许 <iframe> 标签' },
  { pattern: /<\s*object\b/i, reason: '不允许 <object> 标签' },
  { pattern: /<\s*embed\b/i, reason: '不允许 <embed> 标签' },
  { pattern: /\son[a-z]+\s*=/i, reason: '不允许内联事件属性（如 onclick）' },
  { pattern: /javascript\s*:/i, reason: '不允许 javascript: 协议' },
  { pattern: /\b(srcset|xlink:href)\s*=/i, reason: '不允许 srcset / xlink:href' },
  { pattern: /\b(src|href)\s*=\s*["']?\s*(https?:)?\/\//i, reason: '不允许外链资源' },
  { pattern: /@import/i, reason: '不允许 @import' },
  { pattern: /url\s*\(/i, reason: '不允许 url() 引用' },
  { pattern: /http-equiv\s*=\s*["']?refresh/i, reason: '不允许 meta refresh' },
  { pattern: /<\s*(html|head|body|meta|link)\b/i, reason: '只写正文片段，不要 <html>/<head>/<body>/<meta>/<link>' }
]

const VARIABLE_DOCS = Object.freeze([
  { name: 'title', desc: '主标题（已转义）' },
  { name: 'subtitle', desc: '副标题' },
  { name: 'headline', desc: 'AI 头条标题；无 AI 时为程序生成' },
  { name: 'groupName', desc: '群名称（关闭显示群名时为空）' },
  { name: 'dateLabel', desc: '生成日期' },
  { name: 'rangeLabel', desc: '统计时间范围' },
  { name: 'generatedAtLabel', desc: '生成时间' },
  { name: 'footerNote', desc: '底部备注' },
  { name: 'totalMessages', desc: '消息总数（程序统计）' },
  { name: 'activeMembers', desc: '活跃成员数（程序统计）' },
  { name: 'textMessages', desc: '文字消息数（程序统计）' },
  { name: 'coverageSummary', desc: '数据处理情况一行摘要' },
  { name: 'partLabel', desc: '超长分段标记（如「第 1/2 部分」），单页时为空' },
  { name: 'overviewHtml', desc: '数据卡片（消息数 / 活跃成员 / 时段）' },
  { name: 'messageTypesHtml', desc: '消息类型分布' },
  { name: 'activeMembersHtml', desc: '活跃成员排行榜（区块）' },
  { name: 'hotTopicsHtml', desc: '今日热点话题（区块）' },
  { name: 'noticesHtml', desc: '重要通知和公告（区块）' },
  { name: 'linksHtml', desc: '有价值的链接（区块）' },
  { name: 'todosHtml', desc: '待办事项（区块）' },
  { name: 'mediaSummaryHtml', desc: '图片及语音内容摘要（区块）' },
  { name: 'aiSummaryHtml', desc: 'AI 总结与结论（区块）' },
  { name: 'coverageHtml', desc: '数据处理情况明细（区块）' },
  { name: 'sectionsHtml', desc: '按内置顺序拼接的全部内容区块（适合一整段输出）' }
])

const DEFAULT_CUSTOM_HTML = `<main class="md-wrap">
  <header class="md-header">
    <div class="md-kicker">群聊晨报</div>
    <h1 class="md-title">{{title}}</h1>
    <p class="md-subtitle">{{headline}}</p>
    <div class="md-meta"><span>{{groupName}}</span><span>{{dateLabel}}</span><span>{{rangeLabel}}</span></div>
  </header>
  {{overviewHtml}}
  {{hotTopicsHtml}}
  {{noticesHtml}}
  {{todosHtml}}
  {{linksHtml}}
  {{activeMembersHtml}}
  {{messageTypesHtml}}
  {{mediaSummaryHtml}}
  {{aiSummaryHtml}}
  <footer class="md-footer"><span>{{footerNote}}</span><span>{{generatedAtLabel}}</span></footer>
</main>`

const DEFAULT_CUSTOM_CSS = `
body { background: #f6f7f9; color: #1f2937; --md-text: #1f2937; --md-muted: #6b7280; --md-border: #e5e7eb; --md-card: #ffffff; --md-soft: #f3f4f6; --md-chip: #e5e7eb; --md-warn: #b45309; }
.md-header { padding: 1.25rem; background: #fff; border-bottom: 0.25rem solid var(--md-primary); }
.md-kicker { font-size: 0.7rem; letter-spacing: 0.14em; color: var(--md-primary); font-weight: 700; }
.md-title { margin: 0.35rem 0 0.25rem; font-size: 1.6rem; }
.md-subtitle { margin: 0; font-size: 0.9rem; color: var(--md-muted); }
.md-meta { margin-top: 0.6rem; font-size: 0.78rem; color: var(--md-muted); display: flex; gap: 0.5rem; flex-wrap: wrap; }
.md-meta span { padding: 0.1rem 0.55rem; border-radius: 999px; background: #f3f4f6; border: 1px solid #e5e7eb; }
.md-part-badge { display: inline-block; margin-left: 0.5rem; padding: 0 0.5rem; border-radius: 999px; background: var(--md-primary); color: #fff; font-size: 0.65rem; }
`

/** 静态安全校验与宿主规则对齐，提前给出可读错误；宿主渲染时仍会再校验一次。 */
function validateStaticHtml(html, css) {
  const text = `${html || ''}\n${css || ''}`
  for (const rule of FORBIDDEN) {
    if (rule.pattern.test(text)) return { ok: false, reason: rule.reason }
  }
  return { ok: true }
}

function findVariables(html) {
  const names = []
  const seen = new Set()
  for (const match of String(html || '').matchAll(VARIABLE_PATTERN)) {
    if (!seen.has(match[1])) {
      seen.add(match[1])
      names.push(match[1])
    }
  }
  return names
}

function buildVariables(data) {
  const built = buildSections(data)
  const groups = built.groups
  const order = ['overview', 'messageTypes', 'activeMembers', 'hotTopics', 'notices', 'links', 'todos', 'mediaSummary', 'aiSummary', 'coverage']
  const sectionHtml = {}
  for (const id of order) sectionHtml[`${id}Html`] = renderGroup(groups, id)
  const scalars = {
    title: escapeHtml(data.title || ''),
    subtitle: escapeHtml(data.subtitle || ''),
    headline: escapeHtml(built.headline),
    groupName: data.showGroupName ? escapeHtml(data.groupName || '') : '',
    dateLabel: escapeHtml(data.dateLabel || ''),
    rangeLabel: escapeHtml(data.rangeLabel || ''),
    generatedAtLabel: escapeHtml(data.generatedAtLabel || ''),
    footerNote: escapeHtml(data.footerNote || ''),
    totalMessages: escapeHtml(String(data.stats.total)),
    activeMembers: escapeHtml(String(data.stats.activeMembers)),
    textMessages: escapeHtml(String(data.stats.textMessages)),
    coverageSummary: escapeHtml(coverageSummary(data.coverage))
  }
  return { ...scalars, ...sectionHtml, sectionsHtml: order.map((id) => sectionHtml[`${id}Html`]).join('\n') }
}

/** 替换变量；sectionVariables 中未激活的区块变量置空，用于超长内容分段。 */
function applyTemplate(html, variables, activeSections = null, warnings = []) {
  return String(html || '').replace(VARIABLE_PATTERN, (whole, name) => {
    const isSection = SECTION_VARIABLES.includes(name)
    if (isSection && activeSections && !activeSections.has(name)) return ''
    if (Object.prototype.hasOwnProperty.call(variables, name)) return variables[name]
    if (!warnings.includes(name)) warnings.push(name)
    return ''
  })
}

function customTemplateError(data, message) {
  const built = buildSections(data)
  return {
    kind: 'custom',
    css: `${BASE_CSS}\n${DEFAULT_CUSTOM_CSS}`,
    sections: [],
    html: `<main class="md-wrap"><header class="md-header"><h1 class="md-title">${escapeHtml(built.headline)}</h1><p class="md-subtitle">${escapeHtml(data.rangeLabel || '')}</p></header><section class="md-section"><p class="md-empty">自定义模板不可用：${escapeHtml(message)}，已回退为默认模板。</p></section></main>`,
    variables: buildVariables(data),
    sectionVariables: [],
    warnings: [`自定义模板不可用：${message}`],
    fallback: true
  }
}

/**
 * 组装自定义模板。模板非法时回退默认模板并在 warnings 说明，不让一次渲染失败中断晨报。
 * sectionVariables 按模板中出现顺序记录，供渲染器分段。
 */
function composeCustom(data, templateConfig) {
  const html = String((templateConfig && templateConfig.customHtml) || '').trim() || DEFAULT_CUSTOM_HTML
  const css = `${BASE_CSS}\n${String((templateConfig && templateConfig.customCss) || '').trim() || DEFAULT_CUSTOM_CSS}`
  const check = validateStaticHtml(html, css)
  if (!check.ok) return customTemplateError(data, check.reason)
  const variables = buildVariables(data)
  const names = findVariables(html)
  const warnings = []
  const sectionVariables = names.filter((name) => SECTION_VARIABLES.includes(name) && name !== 'sectionsHtml')
  if (sectionVariables.length === 0 && !names.includes('sectionsHtml')) {
    return customTemplateError(data, '模板中没有使用任何内容区块变量（如 {{hotTopicsHtml}}）')
  }
  const probe = applyTemplate(html, variables, new Set(sectionVariables), warnings)
  if (/<\s*script\b|\son[a-z]+\s*=/i.test(probe)) return customTemplateError(data, '替换后出现不允许的脚本内容')
  return { kind: 'custom', css, html, variables, sectionVariables, warnings, fallback: false }
}

module.exports = {
  VARIABLE_DOCS,
  DEFAULT_CUSTOM_HTML,
  DEFAULT_CUSTOM_CSS,
  validateStaticHtml,
  findVariables,
  buildVariables,
  applyTemplate,
  composeCustom
}
