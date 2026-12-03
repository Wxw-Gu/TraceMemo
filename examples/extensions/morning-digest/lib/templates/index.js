'use strict'

/** 模板入口：把晨报数据与模板配置组装成统一的「分段可渲染」计划，渲染器只依赖这个接口。 */

const business = require('./business')
const news = require('./news')
const tech = require('./tech')
const { BASE_CSS } = require('./base-css')
const { buildSections } = require('./sections')
const { composeCustom, applyTemplate } = require('./custom')
const { paletteCssVars, sectionToHtml, listSections } = require('./shared')
const { VARIABLE_DOCS, DEFAULT_CUSTOM_HTML, DEFAULT_CUSTOM_CSS } = require('./custom')

const BUILTIN_TEMPLATES = Object.freeze([business, news, tech])
const BASE_FONT_PX = 16
const MIN_LIST_CHUNK = 1

/**
 * 内置与自定义模板共同实现的 plan 契约：css 是整份文档样式，renderPart(from, to, label)
 * 渲染该区间区块为完整 HTML，isList/rechunk 决定列表区块能否在单独溢出时再切小。
 */
function composeBuiltin(data, templateConfig) {
  const template = pickTemplate(templateConfig.id)
  const built = buildSections(data)
  const sections = []
  for (const groupId of template.order) {
    for (const section of built.groups[groupId] || []) sections.push(section)
  }
  const fontScale = Number(templateConfig.fontScale) || 1
  const css = [
    BASE_CSS,
    `html { font-size: ${Math.round(BASE_FONT_PX * fontScale)}px; }`,
    `body { ${paletteCssVars(templateConfig.palette)} }`,
    template.css
  ].join('\n')
  return {
    kind: 'builtin',
    templateId: template.id,
    css,
    headline: built.headline,
    warnings: [],
    fallback: false,
    sectionCount: sections.length,
    renderPart(from, to, partLabel) {
      const ctx = { headline: built.headline, partLabel }
      const body = sections
        .slice(from, to)
        .map((section) => sectionToHtml(section))
        .join('\n')
      return `<main class="md-wrap">${template.header(data, ctx)}\n${body}\n${template.footer(data, ctx)}</main>`
    },
    isList(index) {
      return Boolean(sections[index] && sections[index].kind === 'list')
    },
    sectionName(index) {
      return sections[index] ? sections[index].id : String(index)
    },
    /** 把列表区块切小，返回新增的区块数；不能再切时返回 0。 */
    rechunk(index) {
      const section = sections[index]
      if (!section || section.kind !== 'list' || section.chunk <= MIN_LIST_CHUNK) return 0
      const chunk = Math.max(MIN_LIST_CHUNK, Math.floor(section.chunk / 2))
      const baseId = section.id.split('#')[0]
      const baseTitle = section.title.replace(/（\d+–\d+）$/, '')
      const smaller = listSections(baseId, baseTitle, section.items, { chunk, itemClass: section.itemClass })
      sections.splice(index, 1, ...smaller)
      return smaller.length - 1
    }
  }
}

function composeCustomPlan(data, templateConfig) {
  const custom = composeCustom(data, templateConfig)
  if (custom.fallback) {
    const fallback = composeBuiltin(data, { ...templateConfig, id: 'business' })
    fallback.warnings = custom.warnings
    fallback.fallback = true
    return fallback
  }
  const fontScale = Number(templateConfig.fontScale) || 1
  const css = [
    custom.css,
    `html { font-size: ${Math.round(BASE_FONT_PX * fontScale)}px; }`,
    `body { ${paletteCssVars(templateConfig.palette)} }`
  ].join('\n')
  const count = custom.sectionVariables.length
  return {
    kind: 'custom',
    templateId: 'custom',
    css,
    headline: custom.variables.headline,
    warnings: custom.warnings,
    fallback: false,
    sectionCount: Math.max(1, count),
    renderPart(from, to, partLabel) {
      const active = new Set(custom.sectionVariables.slice(from, to))
      const variables = { ...custom.variables, partLabel: partLabel || '' }
      return applyTemplate(custom.html, variables, count > 0 ? active : null, [])
    },
    isList() {
      return false
    },
    sectionName(index) {
      return custom.sectionVariables[index] || String(index)
    },
    rechunk() {
      return 0
    }
  }
}

function pickTemplate(id) {
  return BUILTIN_TEMPLATES.find((item) => item.id === id) || business
}

function composeDigest(templateConfig, data) {
  return templateConfig.id === 'custom'
    ? composeCustomPlan(data, templateConfig)
    : composeBuiltin(data, templateConfig)
}

module.exports = {
  BUILTIN_TEMPLATES,
  VARIABLE_DOCS,
  DEFAULT_CUSTOM_HTML,
  DEFAULT_CUSTOM_CSS,
  composeDigest
}
