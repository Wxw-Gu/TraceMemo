'use strict'

/** 把一份晨报数据按内容模块组装成有序 section 组，供三套内置模板与自定义模板共用。 */

const {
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
  coverageItems
} = require('./shared')

const SECTION_VARIABLES = Object.freeze([
  'overviewHtml',
  'messageTypesHtml',
  'activeMembersHtml',
  'hotTopicsHtml',
  'noticesHtml',
  'linksHtml',
  'todosHtml',
  'mediaSummaryHtml',
  'aiSummaryHtml',
  'coverageHtml'
])

const MAX_MEDIA_EXCERPTS = 8

function kpiCard(label, value, extra) {
  return `<div class="md-kpi"><div class="md-kpi-value">${escapeHtml(value)}</div><div class="md-kpi-label">${escapeHtml(label)}${extra ? `<span class="md-kpi-extra">${escapeHtml(extra)}</span>` : ''}</div></div>`
}

function peakHourLabel(stats) {
  return stats.peakHour === null || stats.peakHour === undefined ? '—' : `${String(stats.peakHour).padStart(2, '0')}:00`
}

function buildOverview(stats) {
  return [
    blockSection(
      'overview',
      `<div class="md-kpis">${kpiCard('消息总数', formatNumber(stats.total), `文字 ${formatNumber(stats.textMessages)}`)}${kpiCard('活跃成员', formatNumber(stats.activeMembers), `本人 ${formatNumber(stats.selfMessages)} 条`)}${kpiCard('最活跃时段', peakHourLabel(stats))}</div>`
    )
  ]
}

function buildMessageTypes(stats) {
  return [blockSection('messageTypes', `<div class="md-types">${typeDistributionHtml(stats.byType).join('')}</div>`)]
}

function buildActiveMembers(stats, showMemberNames) {
  return listSections('activeMembers', '活跃成员排行榜', rankingItems(stats.ranking, showMemberNames), {
    chunk: 10,
    itemClass: 'md-rank'
  })
}

function heuristicNotices(stats) {
  return (stats.noticeCandidates || []).map((item) => ({
    title: item.text.slice(0, 80),
    detail: '',
    time: item.time
  }))
}

function heuristicLinks(stats) {
  return (stats.links || []).slice(0, 8).map((item) => ({
    url: item.url,
    title: '',
    reason: item.title && item.title !== item.url ? item.title.slice(0, 80) : ''
  }))
}

function buildNotices(data, aiAvailable) {
  const notices = aiAvailable && data.analysis ? data.analysis.notices : heuristicNotices(data.stats)
  const items = noticeItems(notices)
  const suffix = aiAvailable ? '' : '（规则识别）'
  return listSections('notices', `重要通知和公告${suffix}`, items)
}

function buildLinks(data, aiAvailable) {
  const links = aiAvailable && data.analysis ? data.analysis.links : heuristicLinks(data.stats)
  return listSections('links', '有价值的信息与链接', linkItems(links, data.showMemberNames))
}

function buildTodos(data) {
  if (!data.analysis) return []
  return listSections('todos', '待办事项', todoItems(data.analysis.todos, data.showMemberNames))
}

function mediaExcerptItems(annotations) {
  const items = []
  for (const entry of annotations.values()) {
    if (entry.status === 'ok' && entry.text) items.push(`<div class="md-excerpt">${escapeHtml(entry.text.slice(0, 240))}</div>`)
  }
  return items.slice(-MAX_MEDIA_EXCERPTS).reverse()
}

function buildMediaSummary(data) {
  const parts = []
  const text = data.analysis && data.analysis.mediaSummary ? data.analysis.mediaSummary : ''
  const excerpts = mediaExcerptItems(data.annotations)
  if (!text && excerpts.length === 0) {
    const stats = data.mediaStats
    if (stats.images.total === 0 && stats.voices.total === 0) return []
    return [
      blockSection(
        'mediaSummary',
        `<section class="md-section"><h2 class="md-h2">图片及语音内容摘要</h2><p class="md-empty">媒体尚未解析成功（图片 ${stats.images.failed} 失败，语音 ${stats.voices.pending} 待完成）。</p></section>`
      )
    ]
  }
  if (text) parts.push(blockSection('mediaSummary:text', `<section class="md-section"><h2 class="md-h2">图片及语音内容摘要</h2><p class="md-p">${escapeHtml(text)}</p></section>`))
  parts.push(...listSections('mediaSummary:excerpts', excerpts.length > 0 ? '媒体文字摘录' : '', excerpts, { chunk: 8 }))
  return parts
}

function buildAiSummary(data, aiAvailable) {
  if (!data.analysis) {
    return aiAvailable
      ? []
      : [
          blockSection(
            'aiSummary',
            `<section class="md-section"><h2 class="md-h2">AI 总结与结论</h2><p class="md-empty">${escapeHtml(data.analysisNote || 'AI 分析不可用，本节由程序统计生成。')}</p></section>`
          )
        ]
  }
  const paragraphs = []
  if (data.analysis.summary) paragraphs.push(`<p class="md-p">${escapeHtml(data.analysis.summary)}</p>`)
  if (data.analysis.conclusion) paragraphs.push(`<p class="md-p md-conclusion">${escapeHtml(data.analysis.conclusion)}</p>`)
  if (paragraphs.length === 0) return []
  return [blockSection('aiSummary', `<section class="md-section md-ai"><h2 class="md-h2">AI 总结与结论</h2>${paragraphs.join('')}</section>`)]
}

function buildCoverage(data) {
  return [
    blockSection(
      'coverage',
      `<section class="md-section md-coverage"><h2 class="md-h2">数据处理情况</h2><div class="md-covs">${coverageItems(data.coverage).join('')}</div>${data.coverage.truncated ? `<p class="md-warn-text">${escapeHtml(data.coverage.truncatedReason)}</p>` : ''}</section>`
    )
  ]
}

function headlineOf(data) {
  if (data.analysis && data.analysis.headline) return data.analysis.headline
  if (data.stats.total === 0) return '统计时段内暂无消息'
  return `${data.groupName || '本群'} · ${formatNumber(data.stats.total)} 条消息速览`
}

/** 组装所有模块 section；modules 开关决定哪些组进入输出，coverage 始终输出。 */
function buildSections(data) {
  const modules = data.modules || {}
  const aiAvailable = Boolean(data.analysis)
  const groups = {
    overview: modules.overview === false ? [] : buildOverview(data.stats),
    messageTypes: modules.messageTypes === false ? [] : buildMessageTypes(data.stats),
    activeMembers:
      modules.activeMembers === false ? [] : buildActiveMembers(data.stats, data.showMemberNames),
    hotTopics:
      modules.hotTopics === false || !data.analysis ? [] : listSections('hotTopics', '今日热点话题', topicItems(data.analysis.hotTopics)),
    notices: modules.notices === false ? [] : buildNotices(data, aiAvailable),
    links: modules.links === false ? [] : buildLinks(data, aiAvailable),
    todos: modules.todos === false ? [] : buildTodos(data),
    mediaSummary: modules.mediaSummary === false ? [] : buildMediaSummary(data),
    aiSummary: modules.aiSummary === false ? [] : buildAiSummary(data, aiAvailable),
    coverage: buildCoverage(data)
  }
  return { groups, headline: headlineOf(data), aiAvailable }
}

function renderGroup(groups, id) {
  return (groups[id] || []).map((section) => sectionToHtml(section)).join('\n')
}

module.exports = {
  SECTION_VARIABLES,
  buildSections,
  renderGroup
}
