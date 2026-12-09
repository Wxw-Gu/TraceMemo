/* 配置页：运行在沙箱 iframe，只能经 postMessage 调宿主白名单方法和本扩展后台。 */
;(function () {
  'use strict'

  const EXTENSION_ID = 'com.tradevisual.wechat-sync'
  const PAGE_SOURCE = 'tracememo-extension-page'
  const HOST_SOURCE = 'tracememo-extension-host'
  const TYPES = [
    ['text', '文字'],
    ['link', '链接'],
    ['image', '图片'],
    ['voice', '语音'],
    ['video', '视频'],
    ['file', '文件'],
    ['sticker', '表情'],
    ['system', '系统消息'],
    ['other', '其他']
  ]

  const pending = new Map()
  let sequence = 0
  let config = null
  let allGroups = []
  const selected = new Map()

  function callHost(method, params, timeoutMs) {
    return new Promise((resolve, reject) => {
      const requestId = `tv-${++sequence}`
      const timer = setTimeout(() => {
        pending.delete(requestId)
        reject(new Error('请求超时'))
      }, timeoutMs || 30000)
      pending.set(requestId, { resolve, reject, timer })
      window.parent.postMessage(
        { source: PAGE_SOURCE, extensionId: EXTENSION_ID, requestId, method, params: params || {} },
        '*'
      )
    })
  }

  function callBackground(method, params, timeoutMs) {
    return callHost('extension.request', { method, params: params || {} }, timeoutMs)
  }

  // 盯盘转发页（watch.js）复用同一条宿主通道。
  window.tvBridge = { callHost, callBackground }

  window.addEventListener('message', (event) => {
    const data = event.data
    if (!data || data.source !== HOST_SOURCE) return
    const entry = pending.get(data.requestId)
    if (!entry) return
    pending.delete(data.requestId)
    clearTimeout(entry.timer)
    if (data.ok) entry.resolve(data.result)
    else entry.reject(new Error((data.error && data.error.message) || '调用失败'))
  })

  const $ = (id) => document.getElementById(id)

  function fmtTime(ms) {
    if (!ms) return '—'
    const d = new Date(ms)
    const pad = (n) => String(n).padStart(2, '0')
    return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  }

  function renderTypes() {
    const box = $('types')
    box.textContent = ''
    for (const [value, label] of TYPES) {
      const wrap = document.createElement('label')
      wrap.className = 'chip'
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.value = value
      input.checked = config.types.includes(value)
      wrap.append(input, document.createTextNode(label))
      box.append(wrap)
    }
  }

  function renderGroups() {
    const keyword = $('group-search').value.trim().toLowerCase()
    const list = $('group-list')
    list.textContent = ''
    // 已选的排前面；选中但当前账号里已找不到的群也保留显示，避免保存时被静默丢掉。
    const known = new Map(allGroups.map((g) => [g.id, g]))
    for (const g of selected.values()) if (!known.has(g.id)) known.set(g.id, g)
    const rows = [...known.values()]
      .filter(
        (g) =>
          !keyword || g.name.toLowerCase().includes(keyword) || g.id.toLowerCase().includes(keyword)
      )
      .sort((a, b) => Number(selected.has(b.id)) - Number(selected.has(a.id)))
      .slice(0, 300)
    for (const group of rows) {
      const row = document.createElement('label')
      row.className = 'group-row'
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.checked = selected.has(group.id)
      input.addEventListener('change', () => {
        if (input.checked) selected.set(group.id, { id: group.id, name: group.name })
        else selected.delete(group.id)
        $('group-count').textContent = `已选 ${selected.size} 个群`
      })
      const name = document.createElement('span')
      name.textContent = group.name
      const id = document.createElement('small')
      id.textContent = group.id
      row.append(input, name, id)
      list.append(row)
    }
    $('group-count').textContent = `已选 ${selected.size} 个群`
  }

  function fillForm(hasToken) {
    $('enabled').checked = config.enabled
    $('endpoint').value = config.endpoint
    $('token').value = ''
    $('token').placeholder = hasToken ? '已设置（留空不修改）' : '未设置'
    $('backfillDays').value = config.backfillDays
    $('intervalSeconds').value = config.intervalSeconds
    $('batchSize').value = config.batchSize
    $('ocrImages').checked = config.ocrImages
    $('transcribeVoice').checked = config.transcribeVoice
    selected.clear()
    for (const g of config.groups) selected.set(g.id, g)
    renderTypes()
    renderGroups()
  }

  function collectConfig() {
    const latestNames = new Map(allGroups.map((g) => [g.id, g.name]))
    return {
      enabled: $('enabled').checked,
      endpoint: $('endpoint').value.trim(),
      groups: [...selected.values()].map((g) => ({
        id: g.id,
        name: latestNames.get(g.id) || g.name
      })),
      types: [...$('types').querySelectorAll('input:checked')].map((i) => i.value),
      backfillDays: Number($('backfillDays').value),
      intervalSeconds: Number($('intervalSeconds').value),
      batchSize: Number($('batchSize').value),
      ocrImages: $('ocrImages').checked,
      transcribeVoice: $('transcribeVoice').checked
    }
  }

  async function save() {
    $('save-status').textContent = '保存中…'
    const params = { config: collectConfig() }
    const token = $('token').value.trim()
    if (token) params.token = token
    try {
      const result = await callBackground('config.save', params)
      config = result.config
      fillForm(Boolean(token) || $('token').placeholder.startsWith('已设置'))
      $('save-status').textContent =
        config.enabled && !config.endpoint ? '已保存，但地址无效' : '已保存'
      refreshStatus()
    } catch (error) {
      $('save-status').textContent = `保存失败：${error.message}`
    }
  }

  async function testConnection() {
    $('test-result').textContent = '测试中…'
    try {
      const params = { endpoint: $('endpoint').value.trim() }
      const token = $('token').value.trim()
      if (token) params.token = token
      const r = await callBackground('connection.test', params)
      $('test-result').textContent = r.ok
        ? `连接成功，库中已有 ${r.totalMessages ?? '?'} 条消息`
        : `连接失败：${r.error}`
    } catch (error) {
      $('test-result').textContent = `连接失败：${error.message}`
    }
  }

  async function refreshStatus() {
    let s
    try {
      s = await callBackground('status.get', {})
    } catch {
      return
    }
    $('run-state').textContent = s.running
      ? '同步中…'
      : s.runnable
        ? `下一轮：${fmtTime(s.nextRunAt)}；上次成功：${fmtTime(s.state.lastSuccessAt)}`
        : '未启用或配置不完整'
    const err = s.state.lastError
    $('last-error').hidden = !err
    $('last-error').textContent = err ? `${fmtTime(err.at)} 同步失败：${err.message}` : ''
    const body = $('status-body')
    body.textContent = ''
    for (const group of s.groups) {
      const st = s.state.groups[group.id] || {}
      const tr = document.createElement('tr')
      const cells = [
        group.name,
        fmtTime(s.state.checkpoints[group.id]),
        `${st.sent || 0} / ${st.inserted || 0} / ${st.skipped || 0}`,
        st.lastError ? `失败：${st.lastError}` : fmtTime(st.lastSyncAt)
      ]
      for (const text of cells) {
        const td = document.createElement('td')
        td.textContent = text
        tr.append(td)
      }
      const td = document.createElement('td')
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'ghost small'
      btn.textContent = '重置断点'
      btn.title = '下次按「首次回补天数」重新回补该群（服务端会跳过已入库消息）'
      btn.addEventListener('click', async () => {
        await callBackground('checkpoint.reset', { groupId: group.id })
        refreshStatus()
      })
      td.append(btn)
      tr.append(td)
      body.append(tr)
    }
  }

  async function init() {
    const [cfg, groups] = await Promise.all([
      callBackground('config.get', {}),
      callHost('contacts.listGroups', {}, 20000).catch(() => ({ groups: [] }))
    ])
    config = cfg.config
    allGroups = (groups && groups.groups) || []
    fillForm(cfg.hasToken)
    $('group-search').addEventListener('input', renderGroups)
    $('save').addEventListener('click', save)
    $('test').addEventListener('click', testConnection)
    $('clear-token').addEventListener('click', async () => {
      await callBackground('config.save', { config: collectConfig(), token: '' })
      fillForm(false)
      $('test-result').textContent = 'Token 已清除'
    })
    $('sync-now').addEventListener('click', async () => {
      const r = await callBackground('sync.now', {})
      $('save-status').textContent = r.started ? '已触发同步' : r.reason
      setTimeout(refreshStatus, 800)
    })
    refreshStatus()
    setInterval(refreshStatus, 3000)
  }

  init().catch((error) => {
    $('save-status').textContent = `加载失败：${error.message}`
  })
})()
