'use strict'

/**
 * 扩展配置：开关、监听范围、接口地址模板与限流阈值。
 *
 * 所有上限在读取时收敛，页面写进来的值不能突破宿主发送通道的硬限制。
 */

const { normalizeCategories, cloneBuiltins } = require('./categories')
const { validateCustomTemplate } = require('./video-provider')

const CONFIG_VERSION = 1
/** 宿主发送通道的硬上限：单个媒体文件 100 MB（src/main/extensions/extension-send-gateway.ts）。 */
const HOST_MAX_FILE_MB = 100
const MAX_GROUPS = 200
const MAX_TEMPLATE_LENGTH = 300

const DEFAULT_LIMITS = Object.freeze({
  groupCooldownSec: 30,
  senderCooldownSec: 60,
  downloadConcurrency: 2,
  queueLimit: 10,
  sendsPerHour: 20,
  dailyTrafficMB: 500,
  maxFileMB: HOST_MAX_FILE_MB,
  cacheMaxAgeHours: 24,
  cacheMaxMB: 500
})

const LIMIT_RANGES = Object.freeze({
  groupCooldownSec: [0, 3_600],
  senderCooldownSec: [0, 3_600],
  downloadConcurrency: [1, 3],
  queueLimit: [1, 50],
  sendsPerHour: [1, 120],
  dailyTrafficMB: [10, 5_000],
  maxFileMB: [1, HOST_MAX_FILE_MB],
  cacheMaxAgeHours: [1, 168],
  cacheMaxMB: [50, 5_000]
})

function clampInt(value, min, max, fallback) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return fallback
  return Math.max(min, Math.min(Math.trunc(numeric), max))
}

function defaultConfig() {
  return {
    version: CONFIG_VERSION,
    enabled: false,
    autoSendReviewed: true,
    autoSendUnknown: true,
    paramSuffix: '系列',
    triggerSuffix: '视频',
    groups: [],
    customTemplate: '',
    categories: [],
    limits: { ...DEFAULT_LIMITS }
  }
}

/** API 参数后缀：关键词「美女」+ 后缀「系列」→ 请求 msg=美女系列。 */
function normalizeParamSuffix(input) {
  const value = String(input === null || input === undefined ? '' : input).trim()
  if (!value) return ''
  return /^[\p{L}\p{N}]{1,8}$/u.test(value) ? value : '系列'
}

/** 触发后缀：群消息以此为结尾才触发，默认「视频」。 */
function normalizeTriggerSuffix(input) {
  const value = String(input === null || input === undefined ? '' : input).trim()
  if (!value) return '视频'
  return /^[\p{L}\p{N}]{1,6}$/u.test(value) ? value : '视频'
}

function normalizeGroups(input) {
  const list = Array.isArray(input) ? input : []
  const seen = new Set()
  const groups = []
  for (const value of list) {
    const id = String(value === null || value === undefined ? '' : value).trim()
    if (!id || id.length > 128 || seen.has(id)) continue
    seen.add(id)
    groups.push(id)
    if (groups.length >= MAX_GROUPS) break
  }
  return groups
}

function normalizeLimits(input) {
  const raw = input && typeof input === 'object' ? input : {}
  const limits = {}
  for (const [key, [min, max]] of Object.entries(LIMIT_RANGES)) {
    limits[key] = clampInt(raw[key], min, max, DEFAULT_LIMITS[key])
  }
  return limits
}

function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const template = String(input.customTemplate || '').trim().slice(0, MAX_TEMPLATE_LENGTH)
  return {
    version: CONFIG_VERSION,
    enabled: input.enabled === true,
    autoSendReviewed: input.autoSendReviewed !== false,
    autoSendUnknown: input.autoSendUnknown !== false,
    paramSuffix: normalizeParamSuffix(input.paramSuffix),
    triggerSuffix: normalizeTriggerSuffix(input.triggerSuffix),
    groups: normalizeGroups(input.groups),
    customTemplate: template,
    // 分类表已移除：关键词直接解析，不再回落到内置分类。
    categories: normalizeCategories(input.categories, { withBuiltins: false }),
    limits: normalizeLimits(input.limits)
  }
}

/** 配置里与「能不能跑」相关的阻塞项：页面直接展示，后台拒绝启动任务。 */
function collectConfigIssues(config) {
  const issues = []
  if (!config.enabled) issues.push('扩展未启用')
  if (!config.groups.length) issues.push('还没有选择监听的群聊')
  const checked = validateCustomTemplate(config.customTemplate)
  if (!checked.ok) issues.push(...checked.errors)
  return issues
}

module.exports = {
  CONFIG_VERSION,
  HOST_MAX_FILE_MB,
  MAX_GROUPS,
  DEFAULT_LIMITS,
  LIMIT_RANGES,
  clampInt,
  defaultConfig,
  normalizeConfig,
  normalizeGroups,
  normalizeLimits,
  collectConfigIssues
}
