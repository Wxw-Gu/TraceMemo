'use strict'

/**
 * 触发词只做「整句完全相等」匹配：任何一条群消息都不能变成接口参数。
 * `reviewed` 是审核位：未审核分类只允许进入待确认队列，不能自动发送。
 */

const MAX_NAME_LENGTH = 20
const MAX_TRIGGERS = 10
const MAX_TRIGGER_LENGTH = 20
const MAX_API_PARAM_LENGTH = 40
/** 内置分类的固定时间戳，保证每次安装得到同样的 createdAt。 */
const BUILTIN_CREATED_AT = 1_735_689_600_000

/** 接口参数只允许字母、数字、汉字、下划线与连字符，杜绝把 URL 结构拼进请求。 */
const API_PARAM_PATTERN = /^[\p{L}\p{N}_-]{1,40}$/u

const BUILTIN_CATEGORIES = Object.freeze([
  {
    id: 'builtin-hanfu',
    name: '汉服',
    apiParam: '汉服系列',
    triggers: ['汉服'],
    reviewed: true,
    enabled: true,
    createdAt: BUILTIN_CREATED_AT
  },
  {
    id: 'builtin-outfit',
    name: '穿搭',
    apiParam: '穿搭系列',
    triggers: ['穿搭'],
    reviewed: true,
    enabled: true,
    createdAt: BUILTIN_CREATED_AT
  },
  {
    id: 'builtin-cosplay',
    name: '变装',
    apiParam: '变装系列',
    triggers: ['变装'],
    reviewed: true,
    enabled: true,
    createdAt: BUILTIN_CREATED_AT
  },
  {
    id: 'builtin-handsome',
    name: '帅哥',
    apiParam: '帅哥系列',
    triggers: ['帅哥'],
    reviewed: true,
    enabled: true,
    createdAt: BUILTIN_CREATED_AT
  }
])

function text(value) {
  return String(value === null || value === undefined ? '' : value).trim()
}

function cloneBuiltins() {
  return BUILTIN_CATEGORIES.map((category) => ({
    ...category,
    triggers: [...category.triggers]
  }))
}

function sanitizeTriggers(input) {
  const list = Array.isArray(input) ? input : []
  const seen = new Set()
  const triggers = []
  for (const value of list) {
    const trigger = text(value)
    if (!trigger || trigger.length > MAX_TRIGGER_LENGTH) continue
    if (seen.has(trigger)) continue
    seen.add(trigger)
    triggers.push(trigger)
    if (triggers.length >= MAX_TRIGGERS) break
  }
  return triggers
}

/** 与页面共用的校验入口：返回用户可读的错误，而不是抛异常。 */
function validateCategoryInput(input) {
  const errors = []
  const name = text(input && input.name)
  const apiParam = text(input && input.apiParam)
  const triggers = sanitizeTriggers(input && input.triggers)
  const rawTriggers = Array.isArray(input && input.triggers) ? input.triggers : []
  if (!name) errors.push('分类名称不能为空')
  if (name.length > MAX_NAME_LENGTH) errors.push(`分类名称不能超过 ${MAX_NAME_LENGTH} 字`)
  if (!apiParam) errors.push('接口参数不能为空')
  if (!API_PARAM_PATTERN.test(apiParam)) {
    errors.push('接口参数只能包含字母、数字、汉字、下划线与连字符')
  }
  if (rawTriggers.some((value) => text(value).length > MAX_TRIGGER_LENGTH)) {
    errors.push(`单个触发词不能超过 ${MAX_TRIGGER_LENGTH} 字`)
  }
  if (!triggers.length) errors.push('至少需要一个触发词')
  if (rawTriggers.length > MAX_TRIGGERS) errors.push(`触发词最多 ${MAX_TRIGGERS} 个`)
  return { ok: errors.length === 0, errors, name, apiParam, triggers }
}

function normalizeCategory(raw, options = {}) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const id = text(input.id) || text(options.id)
  const name = text(input.name).slice(0, MAX_NAME_LENGTH)
  const apiParam = text(input.apiParam).slice(0, MAX_API_PARAM_LENGTH)
  const triggers = sanitizeTriggers(input.triggers)
  if (!id || !name || !apiParam || !triggers.length) return null
  const createdAt = Number(input.createdAt)
  return {
    id,
    name,
    apiParam,
    triggers,
    reviewed: input.reviewed === true,
    enabled: input.enabled !== false,
    createdAt: Number.isFinite(createdAt) && createdAt > 0 ? Math.trunc(createdAt) : Date.now()
  }
}

/** 同一触发词只能归属一个启用分类，否则一条指令对应两个视频。 */
function dropConflictingTriggers(categories) {
  const claimed = new Map()
  for (const category of categories) {
    const accepted = []
    for (const trigger of category.triggers) {
      const owner = claimed.get(trigger)
      if (owner && owner !== category.id) continue
      claimed.set(trigger, category.id)
      accepted.push(trigger)
    }
    category.triggers = accepted
  }
  return categories.filter((category) => category.triggers.length > 0)
}

function normalizeCategories(raw, options = {}) {
  const list = Array.isArray(raw) ? raw : []
  const seen = new Set()
  const categories = []
  for (const item of list) {
    const category = normalizeCategory(item)
    if (!category || seen.has(category.id)) continue
    seen.add(category.id)
    categories.push(category)
  }
  if (!categories.length && options.withBuiltins !== false) return cloneBuiltins()
  return dropConflictingTriggers(categories)
}

function findTriggerConflict(categories, candidate) {
  for (const category of categories) {
    if (category.id === candidate.id) continue
    if (!category.enabled || !candidate.enabled) continue
    for (const trigger of candidate.triggers) {
      if (category.triggers.includes(trigger)) {
        return { trigger, categoryName: category.name }
      }
    }
  }
  return null
}

function nextCategoryId(now, seed) {
  const base = Math.max(0, Math.trunc(Number(now) || 0)).toString(36)
  const suffix = String(seed || '')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase()
    .slice(0, 8)
  return `cat-${base}${suffix ? `-${suffix}` : ''}`
}

function upsertCategory(categories, input, options = {}) {
  const validation = validateCategoryInput(input)
  if (!validation.ok) return { ok: false, errors: validation.errors, categories }
  const id = text(input.id) || nextCategoryId(options.now || Date.now(), validation.name)
  const existing = categories.find((category) => category.id === id) || null
  const candidate = {
    id,
    name: validation.name,
    apiParam: validation.apiParam,
    triggers: validation.triggers,
    reviewed:
      input.reviewed === undefined
        ? existing
          ? existing.reviewed
          : false
        : input.reviewed === true,
    enabled: input.enabled === undefined ? existing ? existing.enabled : true : input.enabled === true,
    createdAt: existing ? existing.createdAt : Math.trunc(Number(options.now) || Date.now())
  }
  const conflict = findTriggerConflict(categories, candidate)
  if (conflict) {
    return {
      ok: false,
      errors: [`触发词「${conflict.trigger}」已被「${conflict.categoryName}」使用`],
      categories
    }
  }
  const next = existing
    ? categories.map((category) => (category.id === id ? candidate : category))
    : [...categories, candidate]
  return { ok: true, errors: [], categories: next, category: candidate }
}

function removeCategory(categories, id) {
  const target = text(id)
  const next = categories.filter((category) => category.id !== target)
  return next.length === categories.length ? null : next
}

/** 只匹配启用分类的启用触发词；比较前两侧都只做 trim，不做大小写折叠。 */
function matchCategory(inputText, categories) {
  const body = text(inputText)
  if (!body) return null
  for (const category of categories || []) {
    if (!category.enabled) continue
    if (category.triggers.includes(body)) return category
  }
  return null
}

/** 指令固定后缀：群消息以「视频」结尾即视为一次请求。 */
const COMMAND_SUFFIX = '视频'
/** 关键词长度上限：只做一次 query 参数，不需要长句。 */
const MAX_KEYWORD_LENGTH = 12
/** 关键词字符白名单：只要字母、数字与汉字，杜绝 URL、路径、标点被带进请求。 */
const KEYWORD_PATTERN = /^[\p{L}\p{N}]{1,12}$/u
const SENDER_PREFIX = /^[a-zA-Z0-9_-]{3,64}:(?:\r?\n|\s+)/
/** 微信群 @ 提及后常带 U+2005 四分之一空格，昵称本身可能含普通空格，需优先按 U+2005 截断。 */
const LEADING_MENTION_U2005 = /^@[^\u2005\r\n]+\u2005\s*/
const LEADING_MENTION_SPACE = /^@\S+\s+/

function stripLeadingMentions(input) {
  let current = input
  while (current.startsWith('@')) {
    const next = LEADING_MENTION_U2005.test(current)
      ? current.replace(LEADING_MENTION_U2005, '')
      : current.replace(LEADING_MENTION_SPACE, '')
    if (next === current) break
    current = next.trimStart()
  }
  return current
}

/**
 * 从消息正文解析 `X视频` 指令，返回关键词与完整指令。
 * 只认「@昵称 关键词视频」或「关键词视频」；其余形态一律不触发。
 */
function parseKeywordCommand(inputText, suffix) {
  const tail = String(suffix || COMMAND_SUFFIX)
  let body = text(inputText)
  if (!body) return null
  body = body.replace(SENDER_PREFIX, '').trim()
  body = stripLeadingMentions(body).trim()
  if (!body.endsWith(tail)) return null
  const keyword = body.slice(0, body.length - tail.length).trim()
  if (!KEYWORD_PATTERN.test(keyword)) return null
  return { keyword, command: `${keyword}${COMMAND_SUFFIX}` }
}

/**
 * 已配置分类优先（复用它的接口参数与审核位）；未配置的关键词现场生成一个临时分类，
 * 审核位由 `autoSendUnknown` 决定——默认自动发送，关掉后统一进待确认队列。
 */
function resolveCommand(inputText, config) {
  const parsed = parseKeywordCommand(inputText, config && config.triggerSuffix)
  if (!parsed) return null
  const categories = (config && config.categories) || []
  // 已停用的分类也要命中：交给调用方报「该分类已停用」，避免停用后关键词又走临时分类复活。
  const known = categories.find(
    (category) =>
      category.name === parsed.keyword ||
        (category.triggers || []).includes(parsed.keyword) ||
      category.apiParam === parsed.keyword
  )
  if (known) {
    return { keyword: parsed.keyword, command: parsed.command, category: known, adHoc: false }
  }
  const suffix = typeof config.paramSuffix === 'string' ? config.paramSuffix : '系列'
  const apiParam = `${parsed.keyword}${suffix}`
  if (apiParam.length > MAX_API_PARAM_LENGTH) return null
  return {
    keyword: parsed.keyword,
    command: parsed.command,
    adHoc: true,
    category: {
      id: `keyword-${parsed.keyword}`,
      name: parsed.keyword,
      apiParam,
      triggers: [parsed.keyword],
      reviewed: config.autoSendUnknown === true,
      enabled: true,
      createdAt: 0
    }
  }
}

module.exports = {
  MAX_NAME_LENGTH,
  MAX_TRIGGERS,
  MAX_TRIGGER_LENGTH,
  MAX_API_PARAM_LENGTH,
  API_PARAM_PATTERN,
  BUILTIN_CREATED_AT,
  BUILTIN_CATEGORIES,
  cloneBuiltins,
  sanitizeTriggers,
  validateCategoryInput,
  normalizeCategory,
  normalizeCategories,
  findTriggerConflict,
  upsertCategory,
  removeCategory,
  matchCategory,
  COMMAND_SUFFIX,
  MAX_KEYWORD_LENGTH,
  KEYWORD_PATTERN,
  parseKeywordCommand,
  resolveCommand,
  _internal: { dropConflictingTriggers, nextCategoryId }
}
