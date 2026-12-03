'use strict'

/**
 * 判定顺序即失败原因优先级；任何一条不满足都立即返回，不做部分处理。
 * `mentionsMe` 只认事件字段，绝不看正文里是否出现昵称。
 */

const { resolveCommand } = require('./categories')

const REASONS = Object.freeze({
  DISABLED: '扩展未启用',
  NOT_TEXT: '只处理文字消息',
  SELF: '不处理自己发出的消息',
  NOT_MENTIONED: '没有 @ 我',
  OUT_OF_SCOPE: '会话不在监听列表',
  NO_MATCH: '不是完整指令',
  CATEGORY_DISABLED: '该分类已停用',
  DUPLICATE: '同一条消息已处理过',
  GROUP_COOLDOWN: '本群还在冷却中',
  SENDER_COOLDOWN: '发送者还在冷却中',
  QUEUE_FULL: '任务队列已满'
})

/** 兼容旧调用：只按「X视频」规则解析，返回分类。 */
function findTriggerCategory(body, config) {
  const resolved = resolveCommand(body, config)
  return resolved ? resolved.category : null
}

function evaluateTrigger({
  event,
  config,
  now,
  duplicate = false,
  cooldowns,
  queueSize = 0,
  ignoreScope = false
}) {
  const reason = (code, detail) => ({ trigger: false, reason: code, message: REASONS[code] || '', detail: detail || '' })
  const skipScope = ignoreScope === true || Boolean(event && event.ignoreConversationScope === true)
  const simulated = Boolean(event && event.simulated === true)

  if (!config || config.enabled !== true) return reason('DISABLED')
  if (!event || event.type !== 'text') return reason('NOT_TEXT')
  if (event.isSelf === true) return reason('SELF')
  if (event.mentionsMe !== true) return reason('NOT_MENTIONED')
  if (!skipScope) {
    if (event.isGroup !== true) return reason('OUT_OF_SCOPE')
    const conversationId = String(event.conversationId || '')
    if (!conversationId || !(config.groups || []).includes(conversationId)) {
      return reason('OUT_OF_SCOPE')
    }
  }

  const resolved = resolveCommand(event.text, config)
  if (!resolved) return reason('NO_MATCH')
  const category = resolved.category
  if (!category.enabled) return reason('CATEGORY_DISABLED', category.name)

  if (!simulated) {
    const conversationId = String(event.conversationId || '')
    if (duplicate) return reason('DUPLICATE')
    if (cooldowns) {
      const verdict = cooldowns.check(
        { conversationId, senderId: String(event.senderId || '') },
        now
      )
      if (!verdict.ok) {
        return reason(verdict.reason, `${Math.ceil(verdict.waitMs / 1000)} 秒`)
      }
    }
    const limit = Math.max(1, Math.trunc(Number(config.limits && config.limits.queueLimit) || 1))
    if (queueSize >= limit) return reason('QUEUE_FULL')
  }
  return {
    trigger: true,
    reason: 'OK',
    message: '',
    detail: '',
    category,
    keyword: resolved.keyword,
    command: resolved.command,
    adHoc: resolved.adHoc
  }
}

module.exports = { REASONS, findTriggerCategory, evaluateTrigger }
