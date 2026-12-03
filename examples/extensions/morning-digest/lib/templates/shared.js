'use strict'

/** 模板公共构件：所有动态内容经 escapeHtml 进入 HTML；区块描述以 section 列表表达以便分段渲染。 */

const { TYPE_LABELS } = require('../message-fetcher')

const LIST_CHUNK = 30

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatNumber(value) {
  const num = Number(value) || 0
  return num.toLocaleString('zh-CN')
}

function listSections(id, title, items, options = {}) {
  const safe = (items || []).filter((item) => typeof item === 'string' && item.trim())
  if (safe.length === 0) return []
  const chunk = options.chunk || LIST_CHUNK
  const sections = []
  for (let index = 0; index < safe.length; index += chunk) {
    const slice = safe.slice(index, index + chunk)
    const suffix = safe.length > chunk ? `（${index + 1}–${index + slice.length}）` : ''
    sections.push({
      id: `${id}#${index / chunk + 1}`,
      kind: 'list',
      title: `${title}${suffix}`,
      items: slice,
      chunk,
      ...(options.itemClass ? { itemClass: options.itemClass } : {})
    })
  }
  return sections
}

function blockSection(id, html) {
  return { id, kind: 'block', html }
}

function sectionToHtml(section, cssClassPrefix = 'md') {
  if (section.kind === 'block') return section.html
  const itemClass = `${cssClassPrefix}-li ${section.itemClass || ''}`.trim()
  const items = section.items.map((item) => `<li class="${itemClass}">${item}</li>`).join('')
  return `<section class="${cssClassPrefix}-section"><h2 class="${cssClassPrefix}-h2">${escapeHtml(section.title)}</h2><ul class="${cssClassPrefix}-list">${items}</ul></section>`
}

function typeDistributionHtml(byType) {
  const entries = Object.entries(byType || {}).sort((left, right) => right[1] - left[1])
  const total = entries.reduce((sum, entry) => sum + entry[1], 0) || 1
  return entries.map(([type, count]) => {
    const percent = ((count / total) * 100).toFixed(1)
    const width = Math.max(2, Math.round((count / total) * 100))
    return `<div class="md-type-row"><span class="md-type-name">${escapeHtml(TYPE_LABELS[type] || type)}</span><span class="md-type-bar"><span class="md-type-fill" style="width:${width}%"></span></span><span class="md-type-count">${formatNumber(count)} · ${percent}%</span></div>`
  })
}

function rankingItems(ranking, showMemberNames) {
  return (ranking || []).map((entry, index) => {
    const name = showMemberNames === false ? `成员 ${index + 1}` : entry.name
    const medal = index === 0 ? '①' : index === 1 ? '②' : index === 2 ? '③' : String(index + 1)
    return `<span class="md-rank-index">${medal}</span><span class="md-rank-name">${escapeHtml(name)}</span><span class="md-rank-count">${formatNumber(entry.count)} 条</span>`
  })
}

function topicItems(topics) {
  return (topics || []).map((topic) => {
    const participants = topic.participants ? `<span class="md-topic-participants">${escapeHtml(topic.participants)}</span>` : ''
    return `<div class="md-topic"><div class="md-topic-title">${escapeHtml(topic.title)}</div><div class="md-topic-detail">${escapeHtml(topic.detail)}</div>${participants}</div>`
  })
}

function noticeItems(notices) {
  return (notices || []).map((notice) => {
    const meta = [notice.time ? `时间：${escapeHtml(notice.time)}` : '', notice.detail ? escapeHtml(notice.detail) : '']
      .filter(Boolean)
      .join(' · ')
    return `<div class="md-notice"><div class="md-notice-title">${escapeHtml(notice.title)}</div>${meta ? `<div class="md-notice-meta">${meta}</div>` : ''}</div>`
  })
}

function linkItems(links, showMemberNames) {
  return (links || []).map((link, index) => {
    const who = link.isSelf ? '我' : showMemberNames === false ? `成员` : link.senderName
    const meta = [link.title ? escapeHtml(link.title) : '', who ? `来自 ${escapeHtml(who)}` : '', link.time ? escapeHtml(link.time) : '', link.reason ? escapeHtml(link.reason) : '']
      .filter(Boolean)
      .join(' · ')
    return `<div class="md-link"><div class="md-link-url">${escapeHtml(link.url)}</div>${meta ? `<div class="md-link-meta">${meta}</div>` : ''}</div>`
  })
}

function todoItems(todos, showMemberNames) {
  return (todos || []).map((todo, index) => {
    const meta = [
      todo.owner ? `负责人：${escapeHtml(todo.owner)}` : '',
      todo.deadline ? `截止：${escapeHtml(todo.deadline)}` : ''
    ].filter(Boolean).join(' · ')
    return `<div class="md-todo"><span class="md-todo-index">${index + 1}</span><div><div class="md-todo-task">${escapeHtml(todo.task)}</div>${meta ? `<div class="md-todo-meta">${meta}</div>` : ''}</div></div>`
  })
}

function coverageSummary(coverage) {
  const parts = [
    `原始消息 ${formatNumber(coverage.totalMessages)} 条`,
    `文字处理 ${formatNumber(coverage.textProcessed)} 条`,
    `媒体识别成功 ${formatNumber(coverage.mediaSucceeded)} / 失败 ${formatNumber(coverage.mediaFailed)}`,
    `转写待完成 ${formatNumber(coverage.voicePending)}`
  ]
  if (coverage.truncated) parts.push(`数据已截断：${coverage.truncatedReason}`)
  return parts.join(' · ')
}

function coverageItems(coverage) {
  return [
    `<div class="md-cov"><span>原始消息</span><b>${formatNumber(coverage.totalMessages)}</b></div>`,
    `<div class="md-cov"><span>成功处理</span><b>${formatNumber(coverage.processed)}</b></div>`,
    `<div class="md-cov"><span>媒体识别失败</span><b>${formatNumber(coverage.mediaFailed)}</b></div>`,
    `<div class="md-cov"><span>转写待完成</span><b>${formatNumber(coverage.voicePending)}</b></div>`,
    `<div class="md-cov"><span>数据截断</span><b class="${coverage.truncated ? 'md-warn' : ''}">${coverage.truncated ? '是' : '否'}</b></div>`
  ]
}

function paletteCssVars(palette) {
  return `--md-primary: ${palette.primary}; --md-accent: ${palette.accent};`
}

module.exports = {
  LIST_CHUNK,
  escapeHtml,
  formatNumber,
  listSections,
  blockSection,
  sectionToHtml,
  typeDistributionHtml,
  rankingItems,
  topicItems,
  noticeItems,
  linkItems,
  todoItems,
  coverageSummary,
  coverageItems,
  paletteCssVars
}
