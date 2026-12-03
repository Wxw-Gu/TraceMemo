'use strict'

/**
 * 试运行不写正式收件箱、不发通知、不改实时游标；与实时收件箱按消息身份去重。
 * SDK 没有可靠的离线回补，试运行只反映所选时间窗，不代表离线期间零遗漏。
 */

const MAX_SCAN_MESSAGES = 3000
const MAX_MEDIA_ITEMS = 200
const PAGE_SIZE = 200
const BATCH_SIZE = 20
const MAX_AI_CALLS = 30
const MAX_HITS = 60
const HOURS = [1, 6, 24]
const { normalizeRule } = require('./rules')

function clip(value, maxLength) {
  return String(value == null ? '' : value).trim().slice(0, maxLength)
}

function messageKey(message) {
  return `${message.conversationId}|${message.timestamp}|${String(message.messageId || '')}`
}

async function queryMessages(tm, conversationId, startTime, endTime, onProgress) {
  const collected = []
  let cursor
  let truncated = false
  for (let page = 0; page * PAGE_SIZE < MAX_SCAN_MESSAGES; page += 1) {
    const result = await tm.messages.query({
      conversationId,
      startTime,
      endTime,
      order: 'asc',
      limit: PAGE_SIZE,
      ...(cursor ? { cursor } : {})
    })
    const messages = Array.isArray(result && result.messages) ? result.messages : []
    collected.push(...messages)
    if (onProgress) onProgress(Math.min(40, Math.round((collected.length / PAGE_SIZE) * 4)))
    if (!result || !result.hasMore || !result.nextCursor) break
    cursor = result.nextCursor
    if (collected.length >= MAX_SCAN_MESSAGES) {
      truncated = true
      break
    }
  }
  return { messages: collected, truncated }
}

async function resolveMediaText(tm, messages, onProgress) {
  const texts = new Map()
  const counters = { ocrOk: 0, ocrFailed: 0, transcribeOk: 0, transcribeFailed: 0, pending: 0 }
  const media = messages
    .filter((message) => message.type === 'image' || message.type === 'voice')
    .slice(0, MAX_MEDIA_ITEMS)
  const truncatedMedia = messages.filter((m) => m.type === 'image' || m.type === 'voice').length > MAX_MEDIA_ITEMS
  for (let index = 0; index < media.length; index += BATCH_SIZE) {
    const chunk = media.slice(index, index + BATCH_SIZE)
    const items = chunk.map((message) => ({
      op: message.type === 'image' ? 'ocrImage' : 'transcribeVoice',
      messageRef: message.messageRef
    }))
    let results = []
    try {
      const batch = await tm.media.batch({ items, concurrency: 2 })
      results = Array.isArray(batch && batch.results) ? batch.results : []
    } catch {
      results = items.map((item, itemIndex) => ({ index: itemIndex, ok: false, op: item.op }))
    }
    for (const entry of results) {
      const source = chunk[entry.index]
      if (!source) continue
      if (entry.op === 'ocrImage') {
        if (entry.ok && entry.result && entry.result.text) {
          counters.ocrOk += 1
          texts.set(source.messageRef, { ocr: clip(entry.result.text, 1000) })
        } else counters.ocrFailed += 1
      } else if (entry.op === 'transcribeVoice') {
        if (entry.ok && entry.result && entry.result.state === 'transcribed' && entry.result.transcript) {
          counters.transcribeOk += 1
          texts.set(source.messageRef, { transcript: clip(entry.result.transcript, 1000) })
        } else if (entry.ok && entry.result && entry.result.state === 'pending') counters.pending += 1
        else counters.transcribeFailed += 1
      }
    }
    if (onProgress) {
      onProgress(40 + Math.round(((index + BATCH_SIZE) / Math.max(media.length, 1)) * 30))
    }
  }
  return { texts, counters, truncatedMedia }
}

async function runDryRun(options) {
  const { tm, config, inbox, judge, now } = options
  const params = options.params || {}
  const conversationId = String(params.conversationId || '').trim()
  if (!conversationId) throw new Error('请选择要试运行的群聊')
  const hours = HOURS.includes(Number(params.hours)) ? Number(params.hours) : 1
  const useAi = params.useAi === true
  // 页面可传入未保存的草稿规则：试运行以草稿为准，而不是已保存的配置。
  const rules = params.rule
    ? [normalizeRule(params.rule, 0)]
    : config.rules.filter((rule) => {
        const ruleIds = Array.isArray(params.ruleIds) ? params.ruleIds.map(String) : []
        return ruleIds.length > 0 ? ruleIds.includes(rule.id) : rule.enabled !== false
      })
  if (rules.length === 0) throw new Error('没有可试运行的规则')
  const onProgress = options.onProgress || (() => undefined)

  const endTime = now()
  const startTime = endTime - hours * 60 * 60 * 1000
  const { messages, truncated } = await queryMessages(tm, conversationId, startTime, endTime, onProgress)
  const { texts, counters, truncatedMedia } = await resolveMediaText(tm, messages, onProgress)

  const inboxKeys = new Set(inbox.all().map((record) => messageKey(record)))
  const hits = []
  let hitTotal = 0
  let alreadyInInbox = 0
  let aiCalls = 0
  let aiBudgetReached = false

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    const media = texts.get(message.messageRef) || {}
    const context = {
      text: message.type === 'text' ? clip(message.text, 1000) : '',
      ocrText: media.ocr || '',
      transcript: media.transcript || '',
      visionDescription: ''
    }
    const event = {
      eventId: 'fixture-dry-run',
      conversationId,
      type: message.type,
      senderName: message.senderName || '',
      isSelf: message.isSelf === true,
      mentionsMe: false,
      timestamp: message.timestamp
    }
    const verdicts = []
    for (const rule of rules) {
      if (!rule.messageTypes.includes(message.type)) continue
      const wantsAi = useAi && rule.mode !== 'keyword'
      const budgetExhausted = wantsAi && aiCalls >= MAX_AI_CALLS
      if (wantsAi && budgetExhausted) aiBudgetReached = true
      const verdict = await judge(rule, event, context, {
        forTest: true,
        skipAi: !wantsAi || budgetExhausted,
        onAiCall: () => {
          aiCalls += 1
        }
      })
      verdicts.push(verdict)
    }
    const hitVerdicts = verdicts.filter((verdict) => verdict.hit)
    if (hitVerdicts.length === 0) continue
    if (inboxKeys.has(messageKey(message))) {
      alreadyInInbox += 1
      continue
    }
    hitTotal += 1
    if (hits.length >= MAX_HITS) continue
    const aiVerdict = hitVerdicts.find((verdict) => verdict.reasonCode === 'ai') || null
    hits.push({
      messageId: String(message.messageId || ''),
      senderName: clip(message.senderName, 64),
      timestamp: message.timestamp,
      type: message.type,
      text: clip(context.text || context.ocrText || context.transcript, 100),
      level: aiVerdict ? aiVerdict.level : hitVerdicts[0].level,
      title: aiVerdict ? aiVerdict.title : '',
      summary: aiVerdict ? aiVerdict.summary : '',
      rules: hitVerdicts.map((verdict) => verdict.ruleName),
      matchedKeywords: hitVerdicts.flatMap((verdict) => verdict.matchedKeywords || [])
    })
    if (index % 50 === 0) onProgress(70 + Math.round((index / Math.max(messages.length, 1)) * 30))
  }
  onProgress(100)
  return {
    conversationId,
    hours,
    window: { startTime, endTime },
    rules: rules.map((rule) => ({ id: rule.id, name: rule.name, mode: rule.mode })),
    totalMessages: messages.length,
    textMessages: messages.filter((message) => message.type === 'text').length,
    mediaResolved: counters,
    mediaTruncated: truncatedMedia,
    truncated,
    hitCount: hitTotal,
    hitsTruncated: hitTotal > hits.length,
    hits,
    alreadyInInbox,
    aiCalls,
    aiBudgetReached,
    useAi,
    coverageNote:
      '试运行只覆盖所选群在过去所选时间窗内能查询到的消息；离线期间收不到实时事件，宿主不会自动回补。历史消息不含 @ 信息，「仅监控 @ 自己」的规则按内容判断。'
  }
}

module.exports = { HOURS, MAX_AI_CALLS, MAX_HITS, MAX_SCAN_MESSAGES, runDryRun }
