/**
 * 坏配置一律退化为「不监控」而不是抛错：不能因为一个非法字段就开始处理用户没选的群。
 * 同一份代码也跑在沙箱页面，页面据此预填表单默认值。
 */

(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.SmartMonitorRules = api
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  const CONFIG_VERSION = 1

  const MAX_RULES = 50
  const MAX_GROUPS_PER_RULE = 200
  const MAX_KEYWORDS = 100
  const MAX_KEYWORD_LENGTH = 60
  const MAX_SENDERS = 50
  const MAX_SENDER_LENGTH = 64
  const MAX_NAME_LENGTH = 40
  const MAX_PROMPT_LENGTH = 2000

  const MODES = ['keyword', 'ai', 'hybrid']
  const LEVELS = ['normal', 'important', 'urgent']
  const MESSAGE_TYPES = ['text', 'image', 'voice']
  const FOCUS_KEYS = ['announcement', 'mentionMe', 'schedule', 'deadline', 'incident', 'todo']
  const HYBRID_HIT_ACTIONS = ['notify', 'aiReview']
  const RETENTION_DAYS = [7, 30, 90]

  const FOCUS_LABELS = {
    announcement: '群公告与重要通知',
    mentionMe: '@ 我的内容',
    schedule: '工作安排与会议',
    deadline: '截止时间',
    incident: '故障与紧急事件',
    todo: '待办与需要我处理的事'
  }

  const CATEGORY_LABELS = {
    announcement: '公告/通知',
    mention: '@ 我',
    schedule: '工作安排',
    deadline: '截止时间',
    incident: '故障/紧急',
    todo: '待办',
    other: '其他'
  }

  const DEFAULT_KEYWORDS = ['紧急', '故障', '宕机', '服务中断', '今天截止', '尽快回复']

  function clampInt(value, fallback, min, max) {
    const parsed = Number(value)
    if (!Number.isFinite(parsed)) return fallback
    return Math.min(Math.max(Math.round(parsed), min), max)
  }

  function clip(value, maxLength) {
    return String(value == null ? '' : value).trim().slice(0, maxLength)
  }

  /** 关键词按行与逗号切分，去重并丢弃空项。 */
  function splitList(input, maxLength, limit) {
    const source = Array.isArray(input)
      ? input
      : typeof input === 'string'
        ? input.split(/[\n,，;；]+/)
        : []
    const result = []
    for (const item of source) {
      const value = clip(item, maxLength)
      if (value && !result.includes(value)) result.push(value)
      if (result.length >= limit) break
    }
    return result
  }

  function pickOne(value, allowed, fallback) {
    return allowed.includes(value) ? value : fallback
  }

  function normalizeQuietHours(raw) {
    const input = raw && typeof raw === 'object' ? raw : {}
    const pattern = /^([01]\d|2[0-3]):[0-5]\d$/
    return {
      enabled: input.enabled === true,
      start: pattern.test(String(input.start || '')) ? input.start : '22:00',
      end: pattern.test(String(input.end || '')) ? input.end : '08:00'
    }
  }

  function normalizeRule(raw, index) {
    const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    const hasIndex = Number.isInteger(index)
    const ordinal = hasIndex ? index + 1 : Date.now().toString(36)
    const aiFocus = Array.isArray(input.aiFocus)
      ? input.aiFocus.filter((key) => FOCUS_KEYS.includes(key))
      : [...FOCUS_KEYS]
    return {
      id: clip(input.id, 64) || `rule-${ordinal}`,
      name: clip(input.name, MAX_NAME_LENGTH) || (hasIndex ? `规则 ${ordinal}` : '新规则'),
      enabled: input.enabled !== false,
      // 空数组表示这条规则不监控任何群：用户必须显式选择范围。
      conversationIds: splitList(input.conversationIds, 128, MAX_GROUPS_PER_RULE),
      messageTypes: Array.isArray(input.messageTypes)
        ? input.messageTypes.filter((type) => MESSAGE_TYPES.includes(type))
        : [...MESSAGE_TYPES],
      mode: pickOne(input.mode, MODES, 'keyword'),
      keywords: splitList(input.keywords, MAX_KEYWORD_LENGTH, MAX_KEYWORDS),
      matchAll: input.matchAll === true,
      caseSensitive: input.caseSensitive === true,
      excludeKeywords: splitList(input.excludeKeywords, MAX_KEYWORD_LENGTH, MAX_KEYWORDS),
      senders: splitList(input.senders, MAX_SENDER_LENGTH, MAX_SENDERS),
      includeSelf: input.includeSelf === true,
      mentionOnly: input.mentionOnly === true,
      aiFocus,
      aiPrompt: clip(input.aiPrompt, MAX_PROMPT_LENGTH),
      hybridHitAction: pickOne(input.hybridHitAction, HYBRID_HIT_ACTIONS, 'notify'),
      // 混合模式下关键词未命中是否交给 AI；默认关，避免对每条消息调用模型。
      hybridAiOnMiss: input.hybridAiOnMiss === true,
      level: pickOne(input.level, LEVELS, 'important'),
      notify: input.notify !== false,
      quietHours: normalizeQuietHours(input.quietHours),
      ocrImages: input.ocrImages !== false,
      transcribeVoice: input.transcribeVoice !== false,
      aiVision: input.aiVision === true
    }
  }

  function normalizeSettings(raw) {
    const input = raw && typeof raw === 'object' ? raw : {}
    return {
      retentionDays: RETENTION_DAYS.includes(Number(input.retentionDays))
        ? Number(input.retentionDays)
        : 30,
      notify: input.notify !== false,
      detailedNotification: input.detailedNotification === true,
      maxNotificationsPerMinute: clampInt(input.maxNotificationsPerMinute, 15, 1, 20),
      aiDailyLimit: clampInt(input.aiDailyLimit, 200, 0, 5000),
      aiConcurrency: clampInt(input.aiConcurrency, 2, 1, 4),
      aiPerRulePerMinute: clampInt(input.aiPerRulePerMinute, 20, 1, 120),
      aiVisionEnabled: input.aiVisionEnabled === true,
      voiceRetrySeconds: clampInt(input.voiceRetrySeconds, 20, 5, 120),
      voiceMaxRetries: clampInt(input.voiceMaxRetries, 3, 0, 6),
      queueCapacity: clampInt(input.queueCapacity, 200, 20, 2000),
      maxInboxRecords: clampInt(input.maxInboxRecords, 2000, 100, 10000)
    }
  }

  function normalizeConfig(raw) {
    const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    const sourceRules = Array.isArray(input.rules) ? input.rules : []
    const rules = sourceRules.slice(0, MAX_RULES).map((rule, index) => normalizeRule(rule, index))
    const groupNames = {}
    const rawNames =
      input.groupNames && typeof input.groupNames === 'object' ? input.groupNames : {}
    for (const [groupId, name] of Object.entries(rawNames).slice(0, 2000)) {
      if (typeof name === 'string' && name.trim()) groupNames[clip(groupId, 128)] = clip(name, 64)
    }
    return {
      configVersion: CONFIG_VERSION,
      enabled: input.enabled !== false,
      rules,
      settings: normalizeSettings(input.settings),
      groupNames
    }
  }

  function createDefaultRule(overrides = {}) {
    return normalizeRule(overrides, 0)
  }

  /** 开箱即用的规则：未选择群聊前不会处理任何消息。 */
  function createDefaultRules() {
    return [
      createDefaultRule({
        id: 'rule-urgent',
        name: '紧急与故障提醒',
        mode: 'keyword',
        keywords: DEFAULT_KEYWORDS,
        level: 'urgent'
      }),
      createDefaultRule({
        id: 'rule-mention',
        name: '被 @ 时 AI 判断',
        mode: 'ai',
        mentionOnly: true,
        level: 'important'
      }),
      createDefaultRule({
        id: 'rule-hybrid-sample',
        name: '混合：关键词命中后 AI 复核',
        enabled: false,
        mode: 'hybrid',
        keywords: ['会议', '周报', '上线'],
        hybridHitAction: 'aiReview',
        level: 'important'
      })
    ]
  }

  function createDefaultConfig() {
    return normalizeConfig({ rules: createDefaultRules() })
  }

  return {
    CATEGORY_LABELS,
    CONFIG_VERSION,
    DEFAULT_KEYWORDS,
    FOCUS_KEYS,
    FOCUS_LABELS,
    HYBRID_HIT_ACTIONS,
    LEVELS,
    MAX_KEYWORDS,
    MAX_PROMPT_LENGTH,
    MAX_RULES,
    MESSAGE_TYPES,
    MODES,
    RETENTION_DAYS,
    clampInt,
    createDefaultConfig,
    createDefaultRules,
    createDefaultRule,
    normalizeConfig,
    normalizeRule,
    normalizeSettings,
    splitList
  }
})
