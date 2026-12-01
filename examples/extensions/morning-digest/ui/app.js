'use strict'

const EXTENSION_ID = 'com.example.morning-digest'
const PAGE_SOURCE = 'tracememo-extension-page'
const HOST_SOURCE = 'tracememo-extension-host'
const CONFIG_KEY = 'config'
const LAST_DIGEST_KEY = 'lastDigest'

const pending = new Map()
let seq = 0
let groups = []
let lastDigest = null
let config = {
  groupIds: [],
  groupNames: {},
  windowHours: 24,
  enableImageOcr: true,
  enableImageVision: false,
  enableVoiceTranscribe: true,
  maxMediaPerGroup: 6,
  renderWidth: 460,
  autoSendWechat: false,
  wechatTargetGroupId: ''
}

function callHost(method, params) {
  return new Promise((resolve, reject) => {
    const requestId = `req-${++seq}`
    pending.set(requestId, { resolve, reject })
    window.parent.postMessage(
      { source: PAGE_SOURCE, extensionId: EXTENSION_ID, requestId, method, params: params || {} },
      '*'
    )
  })
}

window.addEventListener('message', (event) => {
  const data = event.data
  if (!data || data.source !== HOST_SOURCE) return
  const item = pending.get(data.requestId)
  if (!item) return
  pending.delete(data.requestId)
  if (data.ok) item.resolve(data.result)
  else item.reject(new Error((data.error && data.error.message) || '请求失败'))
})

function setBanner(text, tone) {
  const el = document.getElementById('banner')
  el.textContent = text
  el.dataset.tone = tone || ''
}

function renderGroupList() {
  const keyword = document.getElementById('group-search').value.trim().toLowerCase()
  const container = document.getElementById('group-list')
  container.textContent = ''
  const filtered = groups.filter((g) => !keyword || g.name.toLowerCase().includes(keyword))
  if (filtered.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'group-item'
    empty.textContent = groups.length === 0 ? '暂无可选群聊（请先连接微信数据库）' : '没有匹配的群聊'
    container.appendChild(empty)
    return
  }
  const selectedSet = new Set(config.groupIds)
  for (const group of filtered) {
    const label = document.createElement('label')
    label.className = 'group-item'
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.checked = selectedSet.has(group.id)
    input.addEventListener('change', () => {
      if (input.checked) {
        if (!config.groupIds.includes(group.id) && config.groupIds.length < 10) {
          config.groupIds.push(group.id)
          config.groupNames[group.id] = group.name
        } else {
          input.checked = false
        }
      } else {
        config.groupIds = config.groupIds.filter((id) => id !== group.id)
      }
    })
    const span = document.createElement('span')
    span.textContent = group.name
    label.appendChild(input)
    label.appendChild(span)
    container.appendChild(label)
  }
}

function renderTargetSelect() {
  const select = document.getElementById('wechat-target')
  select.textContent = ''
  const none = document.createElement('option')
  none.value = ''
  none.textContent = '不自动发送'
  select.appendChild(none)
  for (const group of groups) {
    const opt = document.createElement('option')
    opt.value = group.id
    opt.textContent = group.name
    select.appendChild(opt)
  }
  select.value = config.wechatTargetGroupId || ''
}

function syncForm() {
  document.getElementById('window-hours').value = String(config.windowHours || 24)
  document.getElementById('enable-ocr').checked = config.enableImageOcr !== false
  document.getElementById('enable-vision').checked = config.enableImageVision === true
  document.getElementById('enable-voice').checked = config.enableVoiceTranscribe !== false
  document.getElementById('max-media').value = String(config.maxMediaPerGroup ?? 6)
  document.getElementById('render-width').value = String(config.renderWidth ?? 460)
  document.getElementById('auto-send').checked = config.autoSendWechat === true
  renderGroupList()
  renderTargetSelect()
}

function collectForm() {
  config.windowHours = Number(document.getElementById('window-hours').value) || 24
  config.enableImageOcr = document.getElementById('enable-ocr').checked
  config.enableImageVision = document.getElementById('enable-vision').checked
  config.enableVoiceTranscribe = document.getElementById('enable-voice').checked
  config.maxMediaPerGroup = Number(document.getElementById('max-media').value) || 0
  config.renderWidth = Number(document.getElementById('render-width').value) || 460
  config.wechatTargetGroupId = document.getElementById('wechat-target').value
  config.autoSendWechat = document.getElementById('auto-send').checked
}

function renderDigestResult(record) {
  const el = document.getElementById('digest-result')
  const sendBtn = document.getElementById('send-last-btn')
  const previewWrap = document.getElementById('digest-preview-wrap')
  const previewImg = document.getElementById('digest-preview-img')
  const previewCaption = document.getElementById('digest-preview-caption')
  if (!record || !record.headline) {
    el.className = 'result-body empty'
    el.textContent = '尚未生成晨报，勾选群聊后点击右上角「立即生成今日晨报」。'
    previewWrap.hidden = true
    previewImg.removeAttribute('src')
    sendBtn.disabled = true
    return
  }
  el.className = 'result-body'
  const pixelMeta =
    record.pixelWidth && record.pixelHeight
      ? `（实际像素 ${record.pixelWidth}×${record.pixelHeight}px，${record.deviceScaleFactor || 1}x）`
      : ''
  const lines = [
    `【标题】${record.headline}（${record.dateLabel}）`,
    `【统计】覆盖 ${record.groupCount} 个群 · ${record.totalMessages} 条消息 · 解析 ${record.totalMediaResolved} 条媒体`,
    `【长图】逻辑 ${record.width}×${record.height}px${pixelMeta} · ${(Number(record.bytes || 0) / 1024).toFixed(1)}KB`,
    `【输出文件】${record.imagePath}`
  ]
  if (Array.isArray(record.highlights) && record.highlights.length > 0) {
    lines.push('', '【今日重点】', ...record.highlights.map((item, idx) => `${idx + 1}. ${item}`))
  }
  if (Array.isArray(record.actionItems) && record.actionItems.length > 0) {
    lines.push('', '【待办与约定】', ...record.actionItems.map((item, idx) => `${idx + 1}. ${item}`))
  }
  el.textContent = lines.join('\n')
  if (record.previewUrl) {
    previewWrap.hidden = false
    previewCaption.textContent = `长图实时预览（受控扩展私有媒体协议）：${record.previewUrl}`
    previewImg.src = `${record.previewUrl}?t=${record.generatedAt || Date.now()}`
  } else {
    previewWrap.hidden = true
    previewImg.removeAttribute('src')
  }
  sendBtn.disabled = false
}

document.getElementById('group-search').addEventListener('input', renderGroupList)

document.getElementById('save-btn').addEventListener('click', async () => {
  collectForm()
  try {
    await callHost('storage.set', { key: CONFIG_KEY, value: config })
    setBanner('配置已保存。', 'ok')
  } catch (error) {
    setBanner(`保存失败：${error.message}`, 'error')
  }
})

document.getElementById('generate-btn').addEventListener('click', async () => {
  collectForm()
  if (config.groupIds.length === 0) {
    setBanner('请先勾选至少一个群聊。', 'error')
    return
  }
  const btn = document.getElementById('generate-btn')
  btn.disabled = true
  setBanner('正在分页拉取消息、按需解析图片/语音并离线渲染长图…')
  try {
    await callHost('storage.set', { key: CONFIG_KEY, value: config })
    const result = await callHost('extension.request', {
      method: 'generateDigest',
      params: config
    })
    lastDigest = result
    renderDigestResult(result)
    setBanner(
      result.sentToWechat
        ? '今日晨报已生成、写入通知中心并已发送至目标群聊。'
        : '今日晨报已生成并写入扩展通知中心。',
      'ok'
    )
  } catch (error) {
    setBanner(`生成失败：${error.message}`, 'error')
  } finally {
    btn.disabled = false
  }
})

document.getElementById('send-last-btn').addEventListener('click', async () => {
  collectForm()
  if (!config.wechatTargetGroupId) {
    setBanner('请先在「发送目标群聊」下拉框中选择一个群聊。', 'error')
    return
  }
  try {
    await callHost('extension.request', {
      method: 'sendLastDigest',
      params: { to: config.wechatTargetGroupId }
    })
    setBanner('已通过 TraceMemo Gateway 发送晨报长图。', 'ok')
  } catch (error) {
    setBanner(`发送失败：${error.message}`, 'error')
  }
})

async function init() {
  const [savedConfig, savedDigest, roster] = await Promise.all([
    callHost('storage.get', { key: CONFIG_KEY }).catch(() => null),
    callHost('storage.get', { key: LAST_DIGEST_KEY }).catch(() => null),
    callHost('contacts.listGroups', {}).catch(() => ({ groups: [] }))
  ])
  if (savedConfig && typeof savedConfig === 'object') {
    config = { ...config, ...savedConfig }
  }
  groups = Array.isArray(roster && roster.groups) ? roster.groups : []
  lastDigest = savedDigest
  syncForm()
  renderDigestResult(lastDigest)
  setBanner('AI 晨报已就绪。建议先点击「立即生成今日晨报」离线预览。')
}

init().catch((error) => {
  setBanner(`初始化失败：${error.message}`, 'error')
})
