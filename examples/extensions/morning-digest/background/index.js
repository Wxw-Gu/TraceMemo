'use strict'

/** AI 晨报后台：串联分页消息读取、批量媒体解析、AI 总结、离线长图渲染、通知中心与可选微信发送。 */

const {
  DIGEST_CSS,
  normalizeConfig,
  selectMediaBatchItems,
  buildDigestPromptMessages,
  parseDigestSummary,
  buildDigestHtml
} = require('../lib/digest-builder')

const CONFIG_KEY = 'config'
const LAST_DIGEST_KEY = 'lastDigest'

function localDateKey(timestamp = Date.now()) {
  const date = new Date(timestamp)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

async function queryAllGroupMessages(tm, conversationId, startTime, endTime, maxMessages) {
  const collected = []
  let cursor = undefined
  const pageSize = Math.min(100, maxMessages)

  for (let pageIndex = 0; pageIndex < 20 && collected.length < maxMessages; pageIndex += 1) {
    const page = await tm.messages.query({
      conversationId,
      startTime,
      endTime,
      order: 'asc',
      limit: Math.min(pageSize, maxMessages - collected.length),
      ...(cursor ? { cursor } : {})
    })
    const batch = Array.isArray(page && page.messages) ? page.messages : []
    collected.push(...batch)
    if (!page || !page.hasMore || !page.nextCursor) break
    cursor = page.nextCursor
  }
  return collected
}

async function generateMorningDigest(tm, overrideConfig = null) {
  const stored = await tm.storage.get(CONFIG_KEY).catch(() => null)
  const config = normalizeConfig(overrideConfig ? { ...(stored || {}), ...overrideConfig } : stored)
  if (config.groupIds.length === 0) {
    throw new Error('请先在 AI 晨报配置页至少选择一个群聊')
  }

  const now = Date.now()
  const startTime = now - config.windowHours * 60 * 60 * 1000
  const dateLabel = localDateKey(now)
  const grantedPermissions = (tm.extension && tm.extension.permissions) || []

  const groupReports = []
  let totalMessages = 0
  let totalMediaResolved = 0

  for (const groupId of config.groupIds) {
    const messages = await queryAllGroupMessages(
      tm,
      groupId,
      startTime,
      now,
      config.maxMessagesPerGroup
    )
    totalMessages += messages.length

    const mediaByRef = new Map()
    const batchItems = selectMediaBatchItems(messages, config, grantedPermissions)
    if (batchItems.length > 0 && tm.media && typeof tm.media.batch === 'function') {
      try {
        const batchResult = await tm.media.batch({ items: batchItems, concurrency: 2 })
        for (const entry of (batchResult && batchResult.results) || []) {
          if (!entry || !entry.ok || !entry.result) continue
          if (entry.op === 'ocrImage' && entry.result.text) {
            mediaByRef.set(entry.messageRef, `[图片文字] ${entry.result.text}`)
            totalMediaResolved += 1
          } else if (entry.op === 'analyzeImage' && entry.result.description) {
            mediaByRef.set(entry.messageRef, `[图片理解] ${entry.result.description}`)
            totalMediaResolved += 1
          } else if (
            entry.op === 'transcribeVoice' &&
            entry.result.state === 'transcribed' &&
            entry.result.transcript
          ) {
            mediaByRef.set(entry.messageRef, `[语音转文字] ${entry.result.transcript}`)
            totalMediaResolved += 1
          }
        }
      } catch (error) {
        tm.log.warn(`AI 晨报：媒体按需解析降级跳过（${error instanceof Error ? error.message : '未知错误'}）`)
      }
    }

    const lines = []
    for (const msg of messages) {
      const sender = msg.senderName || (msg.isSelf ? '我' : '群友')
      if (msg.text && msg.text.trim()) {
        lines.push(`${sender}：${msg.text.trim().slice(0, 180)}`)
      } else if (msg.messageRef && mediaByRef.has(msg.messageRef)) {
        lines.push(`${sender}：${String(mediaByRef.get(msg.messageRef)).slice(0, 180)}`)
      }
    }

    groupReports.push({
      groupId,
      name: config.groupNames[groupId] || groupId,
      messageCount: messages.length,
      mediaResolvedCount: mediaByRef.size,
      lines
    })
  }

  let summaryText = ''
  if (grantedPermissions.includes('ai.chat')) {
    const promptMessages = buildDigestPromptMessages({ dateLabel, groups: groupReports })
    const aiResp = await tm.ai.chat(promptMessages)
    summaryText = String((aiResp && aiResp.text) || '')
  }
  const summary = parseDigestSummary(summaryText, groupReports)

  const html = buildDigestHtml({
    dateLabel,
    headline: summary.headline,
    highlights: summary.highlights,
    actionItems: summary.actionItems,
    groupBriefs: summary.groupBriefs,
    totalMessages,
    totalMediaResolved,
    groupCount: groupReports.length
  })

  const rendered = await tm.render.htmlToImage({
    html,
    css: DIGEST_CSS,
    fileName: `morning-digest-${dateLabel}.png`,
    width: config.renderWidth
  })

  const record = {
    dateLabel,
    generatedAt: now,
    headline: summary.headline,
    highlights: summary.highlights,
    actionItems: summary.actionItems,
    groupBriefs: summary.groupBriefs,
    totalMessages,
    totalMediaResolved,
    groupCount: groupReports.length,
    imagePath: rendered.path,
    previewUrl: rendered.previewUrl || '',
    width: rendered.width,
    height: rendered.height,
    pixelWidth: rendered.pixelWidth || rendered.width,
    pixelHeight: rendered.pixelHeight || rendered.height,
    deviceScaleFactor: rendered.deviceScaleFactor || 1,
    bytes: rendered.bytes
  }
  await tm.storage.set(LAST_DIGEST_KEY, record)

  if (grantedPermissions.includes('notifications.create')) {
    try {
      await tm.notifications.create({
        title: `AI 晨报已生成 · ${dateLabel}`,
        body: `${summary.headline}（${groupReports.length} 个群 / ${totalMessages} 条消息）`,
        level: 'success',
        dedupeKey: `morning-digest:${dateLabel}`,
        pageId: 'digest'
      })
    } catch (error) {
      tm.log.warn(`AI 晨报：通知写入失败（${error instanceof Error ? error.message : '未知错误'}）`)
    }
  }

  let sentToWechat = false
  if (
    config.autoSendWechat &&
    config.wechatTargetGroupId &&
    grantedPermissions.includes('wechat.send.image')
  ) {
    await tm.wechat.send({
      type: 'image',
      to: config.wechatTargetGroupId,
      path: rendered.path,
      dedupeKey: `morning-digest-send:${dateLabel}:${config.wechatTargetGroupId}`
    })
    sentToWechat = true
  }

  tm.log.info(
    `AI 晨报已生成：${groupReports.length} 个群，${totalMessages} 条消息，解析媒体 ${totalMediaResolved} 条`
  )
  return { ...record, sentToWechat }
}

module.exports = function activate(tm) {
  if (tm.page && typeof tm.page.onRequest === 'function') {
    tm.page.onRequest('generateDigest', async (params) => {
      return generateMorningDigest(tm, params && typeof params === 'object' ? params : null)
    })

    tm.page.onRequest('sendLastDigest', async (params) => {
      const target = String((params && params.to) || '').trim()
      if (!target) throw new Error('请先选择发送目标群聊')
      const last = await tm.storage.get(LAST_DIGEST_KEY)
      if (!last || !last.imagePath) throw new Error('请先生成今日晨报长图')
      const sent = await tm.wechat.send({
        type: 'image',
        to: target,
        path: last.imagePath,
        dedupeKey: `morning-digest-manual:${last.dateLabel}:${target}:${Date.now()}`
      })
      return { ok: true, actionId: sent.actionId, to: target }
    })
  }

  if (
    tm.automation &&
    typeof tm.automation.registerAction === 'function' &&
    tm.extension &&
    Array.isArray(tm.extension.permissions) &&
    tm.extension.permissions.includes('automation.action')
  ) {
    tm.automation.registerAction({
      id: 'morning-digest.generate',
      title: '生成 AI 晨报',
      description: '汇总已配置群聊消息并渲染晨报长图',
      handler: async () => {
        const result = await generateMorningDigest(tm)
        return { success: true, output: { headline: result.headline, imagePath: result.imagePath } }
      }
    })
  }

  tm.log.info('AI 晨报已启动')
}
