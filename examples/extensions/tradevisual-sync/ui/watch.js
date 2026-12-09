/* 「盯盘转发」标签页与标签切换。宿主通道由 app.js 提供（window.tvBridge）。 */
;(function () {
  'use strict'

  const bridge = window.tvBridge
  const $ = (id) => document.getElementById(id)
  let config = null
  /** 用户在表格里改过、还没保存的发送名：wxid → 名称（空串表示恢复自动）。 */
  const editedNames = new Map()

  function callBackground(method, params, timeoutMs) {
    return bridge.callBackground(method, params, timeoutMs)
  }

  function fmtTime(ms) {
    if (!ms) return '—'
    const d = new Date(ms)
    const pad = (n) => String(n).padStart(2, '0')
    return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  }

  function showTab(name) {
    for (const tab of document.querySelectorAll('.tab')) {
      tab.setAttribute('aria-selected', String(tab.dataset.tab === name))
    }
    $('tab-sync').hidden = name !== 'sync'
    $('tab-watch').hidden = name !== 'watch'
  }

  function fillForm(hasToken) {
    $('w-enabled').checked = config.enabled
    $('w-endpoint').value = config.endpoint
    $('w-token').value = ''
    $('w-token').placeholder = hasToken ? '已设置（留空不修改）' : '未设置'
    $('w-intervalSeconds').value = config.intervalSeconds
    $('w-activeDays').value = config.activeDays
    $('w-transcribeVoice').checked = config.transcribeVoice
  }

  function collectConfig() {
    const overrides = { ...config.nameOverrides }
    for (const [id, name] of editedNames) {
      if (name) overrides[id] = name
      else delete overrides[id]
    }
    return {
      enabled: $('w-enabled').checked,
      endpoint: $('w-endpoint').value.trim(),
      intervalSeconds: Number($('w-intervalSeconds').value),
      activeDays: Number($('w-activeDays').value),
      transcribeVoice: $('w-transcribeVoice').checked,
      nameOverrides: overrides
    }
  }

  async function save(extra) {
    $('w-save-status').textContent = '保存中…'
    const params = { config: collectConfig(), ...(extra || {}) }
    const token = $('w-token').value.trim()
    if (token && !('token' in params)) params.token = token
    try {
      const hadToken = $('w-token').placeholder.startsWith('已设置')
      const result = await callBackground('watch.config.save', params)
      config = result.config
      editedNames.clear()
      const hasToken = params.token === '' ? false : Boolean(params.token) || hadToken
      fillForm(hasToken)
      $('w-save-status').textContent =
        config.enabled && !config.endpoint ? '已保存，但地址无效' : '已保存'
      refreshStatus(true)
    } catch (error) {
      $('w-save-status').textContent = `保存失败：${error.message}`
    }
  }

  async function testConnection() {
    $('w-test-result').textContent = '测试中…'
    try {
      const params = { endpoint: $('w-endpoint').value.trim() }
      const token = $('w-token').value.trim()
      if (token) params.token = token
      const r = await callBackground('watch.connection.test', params)
      $('w-test-result').textContent = r.ok
        ? `连接成功，收件表共 ${r.total ?? '?'} 条，待处理 ${r.pending ?? '?'} 条`
        : `连接失败：${r.error}`
    } catch (error) {
      $('w-test-result').textContent = `连接失败：${error.message}`
    }
  }

  function renderContacts(contacts, rebuild) {
    const body = $('w-status-body')
    $('w-empty').hidden = contacts.length > 0
    // 正在编辑名称时不重建表格，免得 3 秒轮询把输入框冲掉。
    if (!rebuild && body.contains(document.activeElement)) return
    body.textContent = ''
    for (const c of contacts) {
      const tr = document.createElement('tr')
      const nameTd = document.createElement('td')
      const input = document.createElement('input')
      input.className = 'name-input' + (c.overridden ? ' overridden' : '')
      input.value = editedNames.has(c.id) ? editedNames.get(c.id) : c.overridden ? c.friendName : ''
      input.placeholder = c.name || c.id
      input.title = c.overridden ? '手工指定（清空恢复自动）' : '自动取微信库里的名字'
      input.addEventListener('input', () => editedNames.set(c.id, input.value.trim()))
      nameTd.append(input)

      const idTd = document.createElement('td')
      idTd.className = 'mono'
      idTd.textContent = c.id
      const seenTd = document.createElement('td')
      seenTd.textContent = c.lastError ? `失败：${c.lastError}` : fmtTime(c.lastSeenAt)
      const countTd = document.createElement('td')
      countTd.textContent = `${c.sent || 0} / ${c.inserted || 0} / ${c.skipped || 0}`
      tr.append(nameTd, idTd, seenTd, countTd)
      body.append(tr)
    }
  }

  async function refreshStatus(rebuild) {
    let s
    try {
      s = await callBackground('watch.status.get', {})
    } catch {
      return
    }
    $('w-run-state').textContent = s.running
      ? '转发中…'
      : s.runnable
        ? `启用于 ${fmtTime(s.since)}；下一轮 ${fmtTime(s.nextRunAt)}；上次成功 ${fmtTime(s.lastSuccessAt)}`
        : '未启用或地址无效'
    const err = s.lastError
    $('w-last-error').hidden = !err
    $('w-last-error').textContent = err ? `${fmtTime(err.at)} 转发失败：${err.message}` : ''
    renderContacts(s.contacts, rebuild)
  }

  async function init() {
    for (const tab of document.querySelectorAll('.tab')) {
      tab.addEventListener('click', () => showTab(tab.dataset.tab))
    }
    showTab('sync')
    const [cfg, syncCfg] = await Promise.all([
      callBackground('watch.config.get', {}),
      callBackground('config.get', {}).catch(() => null)
    ])
    config = cfg.config
    fillForm(cfg.hasToken)
    // 只开了盯盘转发的机器（Bot B 那台），打开就直接显示这一页。
    if (config.enabled && !(syncCfg && syncCfg.config.enabled)) showTab('watch')
    $('w-save').addEventListener('click', () => save())
    $('w-test').addEventListener('click', testConnection)
    $('w-clear-token').addEventListener('click', async () => {
      await save({ token: '' })
      $('w-test-result').textContent = 'Token 已清除'
    })
    $('w-sync-now').addEventListener('click', async () => {
      const r = await callBackground('watch.sync.now', {})
      $('w-save-status').textContent = r.started ? '已触发转发' : r.reason
      setTimeout(() => refreshStatus(false), 800)
    })
    refreshStatus(true)
    setInterval(() => refreshStatus(false), 3000)
  }

  init().catch((error) => {
    $('w-save-status').textContent = `加载失败：${error.message}`
  })
})()
