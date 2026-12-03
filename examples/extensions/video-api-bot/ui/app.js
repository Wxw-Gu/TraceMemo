'use strict'

/**
 * 扩展页面：三 Tab，只通过宿主白名单能力通信。
 *
 * 页面没有 Node、没有 require；所有业务动作都经 `extension.request` 转给后台。
 */

const EXTENSION_ID = 'com.example.video-api-bot'
const PAGE_SOURCE = 'tracememo-extension-page'
const HOST_SOURCE = 'tracememo-extension-host'

const ALLOWED_METHODS = new Set([
  'storage.get',
  'storage.set',
  'storage.remove',
  'storage.list',
  'capabilities.get',
  'contacts.listGroups',
  'extension.request',
  'extension.info'
])

const STATUS_LABELS = {
  sent: '已发送',
  pending: '待确认',
  failed: '失败',
  uncertain: '结果未确认',
  discarded: '已丢弃',
  test: '测试',
  fetched: '已获取',
  skipped: '已跳过'
}

const KIND_LABELS = {
  auto: '自动',
  manual: '手动',
  test: '测试'
}

const pendingCalls = new Map()
let sequence = 0

const state = {
  tab: 'overview',
  theme: 'system',
  config: null,
  issues: [],
  capabilities: null,
  selfKnown: false,
  diagnostics: null,
  groups: [],
  groupsError: '',
  pending: [],
  records: { items: [], total: 0, page: 1, pages: 1, pageSize: 10 },
  recordsFilter: { kind: 'all', status: 'all' },
  selectedGroups: new Set(),
  disposeGroupPicker: null,
  editingCategoryId: '',
  busy: false,
  testResult: ''
}

function callHost(method, params) {
  return new Promise((resolve, reject) => {
    if (!ALLOWED_METHODS.has(method)) {
      reject(new Error(`不支持的调用：${method}`))
      return
    }
    const requestId = `req-${++sequence}`
    pendingCalls.set(requestId, { resolve, reject })
    window.parent.postMessage(
      { source: PAGE_SOURCE, extensionId: EXTENSION_ID, requestId, method, params },
      '*'
    )
  })
}

function request(method, params) {
  return callHost('extension.request', { method, params: params || {} })
}

window.addEventListener('message', (event) => {
  const data = event.data
  if (!data || data.source !== HOST_SOURCE) return
  const entry = pendingCalls.get(data.requestId)
  if (!entry) return
  pendingCalls.delete(data.requestId)
  if (data.ok) entry.resolve(data.result)
  else entry.reject(new Error((data.error && data.error.message) || '调用失败'))
})

function h(tag, props, ...children) {
  const node = document.createElement(tag)
  const options = props || {}
  for (const [key, value] of Object.entries(options)) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'text') node.textContent = String(value)
    else if (key === 'class') node.className = String(value)
    else if (key === 'dataset') Object.assign(node.dataset, value)
    else if (key === 'on') {
      for (const [name, handler] of Object.entries(value)) node.addEventListener(name, handler)
    } else if (key === 'value') node.value = String(value)
    else if (key === 'checked') node.checked = Boolean(value)
    else if (key === 'disabled') node.disabled = Boolean(value)
    else if (key === 'selected') node.selected = Boolean(value)
    else node.setAttribute(key, String(value))
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild)
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

let statusTimer = null
function setStatus(text, kind) {
  const node = document.getElementById('status')
  if (!node) return
  node.textContent = text || ''
  node.dataset.kind = kind || ''
  if (statusTimer) window.clearTimeout(statusTimer)
  if (text) {
    statusTimer = window.setTimeout(() => {
      node.textContent = ''
      node.dataset.kind = ''
    }, 8_000)
  }
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / (1024 * 1024)).toFixed(2)} MB`
}

function formatTime(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) return '—'
  const date = new Date(numeric)
  const pad = (part) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function groupName(id) {
  const found = state.groups.find((group) => group.id === id)
  return found && found.name ? found.name : ''
}

function groupLabel(id) {
  const name = groupName(id)
  return name ? `${name}（${id}）` : id
}

function applyTheme(theme) {
  state.theme = theme === 'light' || theme === 'dark' ? theme : 'system'
  document.documentElement.dataset.theme = state.theme
  const button = document.getElementById('theme-toggle')
  if (button) {
    button.textContent =
      state.theme === 'system' ? '主题：跟随系统' : state.theme === 'light' ? '主题：浅色' : '主题：深色'
  }
}

async function cycleTheme() {
  const next = state.theme === 'system' ? 'light' : state.theme === 'light' ? 'dark' : 'system'
  applyTheme(next)
  try {
    await request('theme.set', { theme: next })
  } catch (error) {
    setStatus(`主题保存失败：${error.message}`, 'error')
  }
}

function openModal({ title, lines, confirmLabel, danger }) {
  return new Promise((resolve) => {
    const modal = document.getElementById('modal')
    const titleNode = document.getElementById('modal-title')
    const body = document.getElementById('modal-body')
    const confirm = document.getElementById('modal-confirm')
    const cancel = document.getElementById('modal-cancel')
    titleNode.textContent = title
    confirm.textContent = confirmLabel || '确认'
    confirm.className = danger ? 'danger' : 'primary'
    clear(body)
    for (const line of lines || []) {
      body.append(h('p', { text: line }))
    }
    modal.hidden = false
    confirm.focus()
    const finish = (value) => {
      modal.hidden = true
      confirm.removeEventListener('click', onConfirm)
      cancel.removeEventListener('click', onCancel)
      modal.removeEventListener('click', onBackdrop)
      document.removeEventListener('keydown', onKey)
      resolve(value)
    }
    const onConfirm = () => finish(true)
    const onCancel = () => finish(false)
    const onBackdrop = (event) => {
      if (event.target === modal) finish(false)
    }
    const onKey = (event) => {
      if (event.key === 'Escape') finish(false)
    }
    confirm.addEventListener('click', onConfirm)
    cancel.addEventListener('click', onCancel)
    modal.addEventListener('click', onBackdrop)
    document.addEventListener('keydown', onKey)
  })
}

function section(title, ...children) {
  return h('section', { class: 'card' }, h('h2', { text: title }), ...children)
}

function field(label, control, hint) {
  return h(
    'label',
    { class: 'field' },
    h('span', { class: 'field-label', text: label }),
    control,
    hint ? h('span', { class: 'hint', text: hint }) : null
  )
}

function numberInput(id, value, min, max) {
  return h('input', { id, type: 'number', min: String(min), max: String(max), step: '1', value: String(value) })
}

function checkbox(id, checked, label) {
  return h(
    'label',
    { class: 'check' },
    h('input', { id, type: 'checkbox', checked }),
    h('span', { text: label })
  )
}

function badge(text, kind) {
  return h('span', { class: `badge ${kind || ''}`, text })
}

function readNumber(id, fallback) {
  const node = document.getElementById(id)
  if (!node) return fallback
  const value = Number(node.value)
  return Number.isFinite(value) ? Math.trunc(value) : fallback
}

function readText(id) {
  const node = document.getElementById(id)
  return node ? String(node.value || '').trim() : ''
}

/* ---------------------------- 基础配置 ---------------------------- */

function groupPicker() {
  if (state.disposeGroupPicker) {
    state.disposeGroupPicker()
    state.disposeGroupPicker = null
  }
  const chips = h('div', { class: 'chips' })
  const options = h('div', { class: 'group-options' })
  const search = h('input', {
    type: 'text',
    placeholder: '搜索群聊名称或 id…',
    autocomplete: 'off',
    on: {
      input: () => renderOptions(),
      focus: () => {
        options.hidden = false
        renderOptions()
      }
    }
  })

  function renderChips() {
    clear(chips)
    chips.hidden = state.selectedGroups.size === 0
    for (const id of state.selectedGroups) {
      chips.append(
        h(
          'span',
          { class: 'chip' },
          h('span', { text: groupName(id) || id, title: id }),
          h('button', {
            type: 'button',
            class: 'chip-remove',
            text: '×',
            'aria-label': `移除 ${groupName(id) || id}`,
            on: {
              click: () => {
                state.selectedGroups.delete(id)
                renderChips()
                renderOptions()
              }
            }
          })
        )
      )
    }
  }

  function renderOptions() {
    if (options.hidden) return
    clear(options)
    if (state.groupsError) {
      options.append(h('p', { class: 'empty', text: state.groupsError }))
      return
    }
    if (!state.groups.length) {
      options.append(h('p', { class: 'empty', text: '没有读取到群列表，请先连接微信数据库' }))
      return
    }
    const query = search.value.trim().toLowerCase()
    const matches = state.groups.filter(
      (group) =>
        !query ||
        group.id.toLowerCase().includes(query) ||
        String(group.name || '').toLowerCase().includes(query)
    )
    if (!matches.length) {
      options.append(h('p', { class: 'empty', text: '没有匹配的群聊' }))
      return
    }
    for (const group of matches.slice(0, 300)) {
      const toggle = h('input', {
        type: 'checkbox',
        checked: state.selectedGroups.has(group.id),
        on: {
          change: (event) => {
            if (event.target.checked) state.selectedGroups.add(group.id)
            else state.selectedGroups.delete(group.id)
            renderChips()
          }
        }
      })
      options.append(
        h(
          'label',
          { class: 'group-option' },
          toggle,
          h('span', { text: group.name && group.name !== group.id ? `${group.name}（${group.id}）` : group.id })
        )
      )
    }
  }

  const closeOnOutside = (event) => {
    if (!search.contains(event.target) && !options.contains(event.target)) options.hidden = true
  }
  document.addEventListener('click', closeOnOutside)
  state.disposeGroupPicker = () => document.removeEventListener('click', closeOnOutside)
  renderChips()

  return h(
    'div',
    { class: 'field' },
    h('span', { class: 'field-label', text: '监听的群聊（留空表示不监听任何群）' }),
    chips,
    search,
    options
  )
}

function renderOverview(panel) {
  clear(panel)
  if (!state.config) {
    panel.append(h('p', { class: 'empty', text: '正在读取配置…' }))
    return
  }
  const config = state.config
  const limits = config.limits
  const categories = config.categories

  const send = state.capabilities && state.capabilities.send ? state.capabilities.send : null
  const capabilityText = send
    ? send.ready && send.canSendVideo && send.licensed
      ? '视频发送通道已就绪'
      : send.message || '视频发送通道未就绪'
    : '未能读取发送能力'

  panel.append(
    h(
      'div',
      { class: 'card summary' },
      badge(config.enabled ? '已启用' : '未启用', config.enabled ? 'ok' : ''),
      badge(capabilityText, send && send.canSendVideo && send.licensed ? 'ok' : 'warn'),
      badge(`待确认 ${state.pending.length}`, state.pending.length ? 'warn' : ''),
      badge(`队列 ${state.diagnostics ? state.diagnostics.queue.size : 0}`, state.diagnostics && state.diagnostics.queue.size ? 'warn' : ''),
      state.diagnostics ? badge(`已去重 ${state.diagnostics.ledgerSize} 条`, '') : null,
      state.capabilities && Array.isArray(state.capabilities.permissions)
        ? badge(`权限 ${state.capabilities.permissions.length} 项`, '')
        : null
    )
  )

  const templateField = field(
    '视频接口地址模板（必填，必须包含一个 {msg} 占位符）',
    h('input', {
      id: 'cfg-template',
      type: 'text',
      value: config.customTemplate,
      placeholder: 'https://api.example.com/video?kw={msg}'
    })
  )
  templateField.id = 'cfg-template-field'

  panel.append(
    section(
      '基础开关',
      checkbox('cfg-enabled', config.enabled, '启用扩展（关闭后不监听任何消息）'),
      checkbox('cfg-auto', config.autoSendReviewed, '自动发送（关闭时全部进入待确认队列）'),
      checkbox(
        'cfg-unknown',
        config.autoSendUnknown,
        '未配置的关键词直接发送（关闭时先进待确认队列）'
      ),
      templateField,
      h(
        'div',
        { class: 'grid-2' },
        field(
          '触发关键词',
          h('input', {
            id: 'cfg-trigger',
            type: 'text',
            maxlength: '6',
            value: config.triggerSuffix,
            placeholder: '视频'
          })
        ),
        field(
          'API 参数后缀',
          h('input', {
            id: 'cfg-suffix',
            type: 'text',
            maxlength: '8',
            value: config.paramSuffix,
            placeholder: '系列'
          })
        )
      ),
      h('p', {
        class: 'muted',
        text: `群消息以「${config.triggerSuffix}」结尾即触发：发「美女${config.triggerSuffix}」→ 用「美女 + 后缀」替换模板里的 {msg}。关键词只允许字母、数字与汉字。`
      }),
      h('p', { class: 'muted', text: capabilityText })
    )
  )

  panel.append(section('监听范围', groupPicker()))

  const limitsCard = section(
    '限流与缓存',
    h(
      'div',
      { class: 'grid-3' },
      field('群冷却（秒）', numberInput('limit-group', limits.groupCooldownSec, 0, 3600)),
      field('发送者冷却（秒）', numberInput('limit-sender', limits.senderCooldownSec, 0, 3600)),
      field('下载并发', numberInput('limit-concurrency', limits.downloadConcurrency, 1, 3)),
      field('队列上限', numberInput('limit-queue', limits.queueLimit, 1, 50)),
      field('每小时发送上限', numberInput('limit-sends', limits.sendsPerHour, 1, 120)),
      field('每日下载流量（MB）', numberInput('limit-traffic', limits.dailyTrafficMB, 10, 5000)),
      field('单文件上限（MB）', numberInput('limit-file', limits.maxFileMB, 1, 100)),
      field('缓存保留（小时）', numberInput('limit-cache-age', limits.cacheMaxAgeHours, 1, 168)),
      field('缓存上限（MB）', numberInput('limit-cache-size', limits.cacheMaxMB, 50, 5000))
    ),
    h(
      'div',
      { class: 'row' },
      h('button', {
        type: 'button',
        class: 'ghost small',
        text: '立即清理缓存',
        on: {
          click: async (event) => {
            event.target.disabled = true
            try {
              const result = await request('cache.clean', {})
              setStatus(`已清理 ${result.removed || 0} 个文件，释放 ${formatBytes(result.freedBytes)}`, 'ok')
            } catch (error) {
              setStatus(`清理失败：${error.message}`, 'error')
            } finally {
              event.target.disabled = false
            }
          }
        }
      }),
      h('span', { class: 'muted', text: '缓存按时间与总大小自动清理，待确认的视频不会被删除。' })
    )
  )
  panel.append(limitsCard)

  const targetSelect = h('select', { id: 'test-target-kind' })
  targetSelect.append(
    h('option', { value: 'filehelper', text: '文件传输助手', selected: true }),
    h('option', {
      value: 'self',
      text: state.selfKnown ? '自己（当前登录账号）' : '自己（暂不可用：还没识别到账号）'
    }),
    h('option', { value: 'group', text: config.groups.length ? '已配置的群聊' : '群聊（还没有配置）', disabled: !config.groups.length })
  )
  // 测试发送按关键词现取一条视频。
  const testKeyword = h('input', {
    id: 'test-keyword',
    type: 'text',
    maxlength: '12',
    value: '汉服',
    placeholder: `例如：美女（实际请求「美女${config.triggerSuffix}」）`
  })
  const targetGroup = h('select', { id: 'test-target-group', hidden: true })
  targetGroup.append(h('option', { value: '', text: '请选择群聊' }))
  for (const id of config.groups) {
    targetGroup.append(h('option', { value: id, text: groupLabel(id) }))
  }
  targetSelect.addEventListener('change', () => {
    targetGroup.hidden = targetSelect.value !== 'group'
  })

  const output = h('pre', { class: 'output', id: 'test-output', text: state.testResult || '测试结果会显示在这里。' })

  panel.append(
    section(
      '快捷测试',
      h(
        'div',
        { class: 'row wrap' },
        h('button', {
          type: 'button',
          class: 'ghost',
          text: '连通性测试',
          on: { click: (event) => void runConnectivity(event.target, output) }
        }),
        h('button', {
          type: 'button',
          class: 'ghost',
          text: '获取视频（不发送）',
          on: { click: (event) => void runFetchTest(event.target, output) }
        })
      ),
      h(
        'div',
        { class: 'inline-test' },
        h('span', { class: 'field-label', text: '测试关键词' }),
        testKeyword
      ),
      h(
        'div',
        { class: 'inline-test' },
        h('span', { class: 'field-label', text: '测试发送目标' }),
        targetSelect,
        targetGroup,
        h('button', {
          type: 'button',
          class: 'primary',
          text: '测试发送',
          on: {
            click: async () => {
              await runTestSend(targetSelect.value, targetGroup.value, output)
            }
          }
        })
      ),
      h('p', {
        class: 'muted',
        text: '测试发送会按关键词真实取片，并发送到上面选择的目标；目标需逐次确认。'
      }),
      output
    )
  )

  panel.append(
    h(
      'div',
      { class: 'actions' },
      h('button', {
        type: 'button',
        class: 'primary',
        text: '保存配置',
        on: { click: () => void saveOverview() }
      }),
      h('button', {
        type: 'button',
        class: 'ghost',
        text: '重新读取',
        on: { click: () => void reloadAll() }
      }),
      state.issues.length
        ? h('span', { class: 'issues', text: `待处理：${state.issues.join('；')}` })
        : h('span', { class: 'muted', text: '配置修改后需要保存才会生效。' })
    )
  )
}

async function saveOverview() {
  if (!state.config) return
  const config = clone(state.config)
  config.enabled = document.getElementById('cfg-enabled').checked
  config.autoSendReviewed = document.getElementById('cfg-auto').checked
  config.autoSendUnknown = document.getElementById('cfg-unknown').checked
  config.paramSuffix = document.getElementById('cfg-suffix').value.trim()
  config.triggerSuffix = document.getElementById('cfg-trigger').value.trim()
  config.customTemplate = readText('cfg-template')
  config.groups = [...state.selectedGroups]
  config.limits = {
    groupCooldownSec: readNumber('limit-group', config.limits.groupCooldownSec),
    senderCooldownSec: readNumber('limit-sender', config.limits.senderCooldownSec),
    downloadConcurrency: readNumber('limit-concurrency', config.limits.downloadConcurrency),
    queueLimit: readNumber('limit-queue', config.limits.queueLimit),
    sendsPerHour: readNumber('limit-sends', config.limits.sendsPerHour),
    dailyTrafficMB: readNumber('limit-traffic', config.limits.dailyTrafficMB),
    maxFileMB: readNumber('limit-file', config.limits.maxFileMB),
    cacheMaxAgeHours: readNumber('limit-cache-age', config.limits.cacheMaxAgeHours),
    cacheMaxMB: readNumber('limit-cache-size', config.limits.cacheMaxMB)
  }
  const button = document.querySelector('.actions .primary')
  if (button) button.disabled = true
  try {
    const result = await request('config.save', { config })
    if (!result.ok) {
      setStatus(`保存失败：${(result.errors || []).join('；')}`, 'error')
      return
    }
    state.config = result.config
    state.issues = result.issues || []
    state.selectedGroups = new Set(result.config.groups)
    setStatus('配置已保存', 'ok')
    renderOverview(document.getElementById('tab-overview'))
  } catch (error) {
    setStatus(`保存失败：${error.message}`, 'error')
  } finally {
    if (button) button.disabled = false
  }
}

async function runConnectivity(button, output) {
  button.disabled = true
  output.textContent = '正在请求视频接口…'
  try {
    const result = await request('test.connectivity', {
      keyword: document.getElementById('test-keyword').value.trim()
    })
    if (!result.ok) {
      output.textContent = `连通性失败：${result.code} ${result.message}`
      setStatus(`连通性失败：${result.message}`, 'error')
      return
    }
    output.textContent = [
      `HTTP ${result.status} · ${result.contentType || '无 content-type'}`,
      `读取 ${formatBytes(result.bytes)}${result.truncated ? '（已截断）' : ''} · 重定向 ${result.redirects} 次 · 耗时 ${result.elapsedMs}ms`,
      `参数 ${result.apiParam} · 主机 ${result.endpointHost}`,
      result.snippet ? `返回内容：${result.snippet}` : ''
    ]
      .filter(Boolean)
      .join('\n')
    setStatus(`连通性正常：HTTP ${result.status}`, result.status < 400 ? 'ok' : 'warn')
  } catch (error) {
    output.textContent = `连通性失败：${error.message}`
    setStatus(`连通性失败：${error.message}`, 'error')
  } finally {
    button.disabled = false
  }
}

async function runFetchTest(button, output) {
  button.disabled = true
  output.textContent = '已提交下载任务，等待结果…'
  try {
    const submitted = await request('test.fetchVideo', {
      keyword: document.getElementById('test-keyword').value.trim()
    })
    if (!submitted.ok) {
      output.textContent = `提交失败：${submitted.message}`
      setStatus(`提交失败：${submitted.message}`, 'error')
      return
    }
    const deadline = Date.now() + 90_000
    for (;;) {
      const result = await request('test.job', { jobId: submitted.jobId })
      if (!result.ok) {
        output.textContent = result.message || '任务不存在'
        return
      }
      const job = result.job
      if (job.status === 'done') {
        output.textContent = [
          '下载完成（未发送）',
          `文件：${job.result.path}`,
          `大小：${formatBytes(job.result.bytes)} · 类型：${job.result.mime}`,
          `SHA-256：${job.result.sha256}`,
          `耗时：${job.result.elapsedMs}ms · 返回形态：${job.result.mode}`
        ].join('\n')
        setStatus(`下载完成：${formatBytes(job.result.bytes)}`, 'ok')
        await refreshPending()
        return
      }
      if (job.status === 'failed') {
        output.textContent = `下载失败：${job.error ? `${job.error.code} ${job.error.message}` : '未知原因'}`
        setStatus('下载失败', 'error')
        return
      }
      if (Date.now() > deadline) {
        output.textContent = '任务超时，稍后到运行记录查看结果'
        return
      }
      await new Promise((resolve) => window.setTimeout(resolve, 800))
    }
  } catch (error) {
    output.textContent = `下载失败：${error.message}`
    setStatus(`下载失败：${error.message}`, 'error')
  } finally {
    button.disabled = false
  }
}

async function runTestSend(kind, groupId, output) {
  if (kind === 'self' && !state.selfKnown) {
    setStatus('还没有识别到当前登录账号，收到一条群消息后可用', 'error')
    return
  }
  if (kind === 'group' && !groupId) {
    setStatus('请先选择群聊', 'error')
    return
  }
  const label =
    kind === 'filehelper'
      ? '文件传输助手（filehelper）'
      : kind === 'self'
        ? '自己（当前登录账号）'
        : groupLabel(groupId)
  const keywordInput = document.getElementById('test-keyword')
  const keyword = keywordInput ? keywordInput.value.trim() : ''
  const confirmed = await openModal({
    title: '确认测试发送',
    lines: [
      `目标：${label}`,
      `关键词：${keyword || '未填写'}`,
      '确认后会真实取片并发送到上述目标（一条视频），请核对目标无误。'
    ],
    confirmLabel: '确认发送'
  })
  if (!confirmed) return
  try {
    const result = await request('test.send', {
      kind,
      groupId,
      groupName: groupName(groupId),
      keyword,
      confirm: true
    })
    if (!result.ok) {
      output.textContent = `测试发送失败：${result.reason}`
      setStatus(`测试发送失败：${result.reason}`, 'error')
      return
    }
    output.textContent = [
      `测试目标：${result.targetLabel}（${result.targetId}）`,
      `视频大小：${Math.round((result.bytes || 0) / 1024)} KB`,
      `发送状态：${result.status === 'sent' ? '已发送' : result.status}`
    ].join('\n')
    setStatus(`测试发送完成：${result.message}`, 'ok')
    await loadRecords(1)
  } catch (error) {
    setStatus(`测试发送失败：${error.message}`, 'error')
  }
}

/* ---------------------------- 运行记录 ---------------------------- */

function renderRecords(panel) {
  clear(panel)
  const pendingList = h('div', { class: 'pending-list' })
  if (!state.pending.length) {
    pendingList.append(h('p', { class: 'empty', text: '没有待确认的视频' }))
  }
  for (const entry of state.pending) {
    pendingList.append(
      h(
        'div',
        { class: 'pending-item' },
        h(
          'div',
          { class: 'pending-main' },
          h('strong', { text: entry.categoryName || '未命名分类' }),
          h('div', { class: 'muted', text: `目标：${groupLabel(entry.conversationId)}` }),
          h('div', {
            class: 'muted',
            text: `${formatBytes(entry.bytes)} · ${formatTime(entry.createdAt)}`
          })
        ),
        h(
          'div',
          { class: 'row' },
          h('button', {
            type: 'button',
            class: 'primary small',
            text: '确认发送',
            on: {
              click: async () => {
                const confirmed = await openModal({
                  title: '确认发送视频',
                  lines: [
                    `目标：${groupLabel(entry.conversationId)}`,
                    `分类：${entry.categoryName}`,
                    `大小：${formatBytes(entry.bytes)}`,
                    '确认后会立即调用微信发送接口，发送结果不可撤回。'
                  ],
                  confirmLabel: '确认发送'
                })
                if (!confirmed) return
                const result = await request('pending.confirm', { id: entry.id, confirm: true })
                await refreshPending()
                await loadRecords(state.records.page)
                setStatus(result.ok ? '视频已发送' : `发送未完成：${result.reason || result.status || ''}`, result.ok ? 'ok' : 'error')
              }
            }
          }),
          h('button', {
            type: 'button',
            class: 'ghost small',
            text: '丢弃',
            on: {
              click: async () => {
                const confirmed = await openModal({
                  title: '丢弃待确认视频',
                  lines: [`确定丢弃「${entry.categoryName}」这条待确认视频吗？`],
                  confirmLabel: '丢弃',
                  danger: true
                })
                if (!confirmed) return
                await request('pending.discard', { id: entry.id })
                await refreshPending()
                await loadRecords(state.records.page)
                setStatus('已丢弃', 'ok')
              }
            }
          })
        )
      )
    )
  }
  panel.append(section(`待确认视频（${state.pending.length}）`, pendingList))

  const kindFilter = h(
    'select',
    { id: 'record-kind' },
    h('option', { value: 'all', text: '全部类型', selected: state.recordsFilter.kind === 'all' }),
    h('option', { value: 'auto', text: '自动', selected: state.recordsFilter.kind === 'auto' }),
    h('option', { value: 'manual', text: '手动', selected: state.recordsFilter.kind === 'manual' }),
    h('option', { value: 'test', text: '测试', selected: state.recordsFilter.kind === 'test' })
  )
  kindFilter.addEventListener('change', () => {
    state.recordsFilter.kind = kindFilter.value
    void loadRecords(1)
  })
  const statusFilter = h(
    'select',
    { id: 'record-status' },
    h('option', { value: 'all', text: '全部状态', selected: state.recordsFilter.status === 'all' }),
    h('option', { value: 'sent', text: '已发送', selected: state.recordsFilter.status === 'sent' }),
    h('option', { value: 'pending', text: '待确认', selected: state.recordsFilter.status === 'pending' }),
    h('option', { value: 'failed', text: '失败', selected: state.recordsFilter.status === 'failed' }),
    h('option', { value: 'uncertain', text: '结果未确认', selected: state.recordsFilter.status === 'uncertain' }),
    h('option', { value: 'fetched', text: '已获取', selected: state.recordsFilter.status === 'fetched' }),
    h('option', { value: 'test', text: '测试', selected: state.recordsFilter.status === 'test' })
  )
  statusFilter.addEventListener('change', () => {
    state.recordsFilter.status = statusFilter.value
    void loadRecords(1)
  })

  const tbody = h('tbody')
  if (!state.records.items.length) {
    tbody.append(h('tr', {}, h('td', { colspan: '7', class: 'empty', text: '暂无记录' })))
  }
  for (const record of state.records.items) {
    tbody.append(
      h(
        'tr',
        {},
        h('td', { text: formatTime(record.at) }),
        h('td', { text: KIND_LABELS[record.kind] || record.kind }),
        h('td', { text: record.categoryName || '—' }),
        h('td', { class: 'mono', text: record.conversationId ? groupLabel(record.conversationId) : '—' }),
        h('td', { text: record.bytes ? formatBytes(record.bytes) : '—' }),
        h('td', {}, badge(STATUS_LABELS[record.status] || record.status, record.status === 'sent' ? 'ok' : record.status === 'failed' ? 'danger' : record.status === 'pending' ? 'warn' : '')),
        h('td', { class: 'mono', text: record.errorCode || '—' })
      )
    )
  }

  const prev = h('button', {
    type: 'button',
    class: 'ghost small',
    text: '上一页',
    disabled: state.records.page <= 1,
    on: { click: () => void loadRecords(state.records.page - 1) }
  })
  const next = h('button', {
    type: 'button',
    class: 'ghost small',
    text: '下一页',
    disabled: state.records.page >= state.records.pages,
    on: { click: () => void loadRecords(state.records.page + 1) }
  })

  panel.append(
    section(
      '运行记录',
      h(
        'div',
        { class: 'row wrap' },
        kindFilter,
        statusFilter,
        h('button', {
          type: 'button',
          class: 'ghost small',
          text: '刷新',
          on: { click: () => void loadRecords(state.records.page) }
        }),
        h('button', {
          type: 'button',
          class: 'ghost small danger-text',
          text: '清空记录',
          on: {
            click: async () => {
              const confirmed = await openModal({
                title: '清空运行记录',
                lines: ['确定删除全部运行记录吗？待确认队列不受影响。'],
                confirmLabel: '清空',
                danger: true
              })
              if (!confirmed) return
              await request('records.clear', {})
              setStatus('记录已清空', 'ok')
              await loadRecords(1)
            }
          }
        })
      ),
      h(
        'div',
        { class: 'table-wrap' },
        h(
          'table',
          {},
          h(
            'thead',
            {},
            h(
              'tr',
              {},
              h('th', { text: '时间' }),
              h('th', { text: '类型' }),
              h('th', { text: '分类' }),
              h('th', { text: '目标' }),
              h('th', { text: '大小' }),
              h('th', { text: '状态' }),
              h('th', { text: '错误码' })
            )
          ),
          tbody
        )
      ),
      h(
        'div',
        { class: 'row pagination' },
        prev,
        h('span', { class: 'muted', text: `第 ${state.records.page} / ${state.records.pages} 页 · 共 ${state.records.total} 条` }),
        next
      )
    )
  )
}

/* ---------------------------- 数据加载 ---------------------------- */

async function refreshPending() {
  const output = document.getElementById('test-output')
  if (output) state.testResult = output.textContent
  try {
    const result = await request('pending.list', {})
    state.pending = result && Array.isArray(result.items) ? result.items : []
  } catch {
    state.pending = []
  }
  if (state.tab === 'overview') {
    renderOverview(document.getElementById('tab-overview'))
  } else if (state.tab === 'records') {
    renderRecords(document.getElementById('tab-records'))
  }
}

async function loadRecords(page) {
  try {
    const result = await request('records.list', {
      page: page || 1,
      pageSize: 10,
      kind: state.recordsFilter.kind,
      status: state.recordsFilter.status
    })
    state.records = result
  } catch (error) {
    setStatus(`记录读取失败：${error.message}`, 'error')
  }
  if (state.tab === 'records') renderRecords(document.getElementById('tab-records'))
}

async function loadGroups() {
  try {
    const result = await callHost('contacts.listGroups', {})
    state.groups = result && Array.isArray(result.groups) ? result.groups : []
    state.groupsError = ''
  } catch (error) {
    state.groups = []
    state.groupsError = `群列表读取失败：${error.message}`
  }
}

async function loadConfig() {
  const result = await request('config.get', {})
  state.config = result.config
  state.issues = result.issues || []
  state.capabilities = result.capabilities || null
  state.selfKnown = result.selfKnown === true
  state.selectedGroups = new Set(result.config.groups || [])
  try {
    state.diagnostics = await request('diagnostics.get', {})
    state.selfKnown = state.selfKnown || state.diagnostics.selfKnown === true
  } catch {
    state.diagnostics = null
  }
}

function renderTab() {
  for (const button of document.querySelectorAll('.tab')) {
    const active = button.dataset.tab === state.tab
    button.setAttribute('aria-selected', active ? 'true' : 'false')
    button.classList.toggle('active', active)
  }
  for (const name of ['overview', 'records']) {
    const panel = document.getElementById(`tab-${name}`)
    if (panel) panel.hidden = name !== state.tab
  }
  if (state.tab === 'overview') renderOverview(document.getElementById('tab-overview'))
  if (state.tab === 'records') renderRecords(document.getElementById('tab-records'))
}

async function reloadAll() {
  try {
    await Promise.all([loadConfig(), loadGroups(), refreshPending()])
    renderTab()
    setStatus('已重新读取配置', 'ok')
  } catch (error) {
    setStatus(`读取失败：${error.message}`, 'error')
  }
}

async function boot() {
  try {
    const theme = await request('theme.get', {})
    applyTheme(theme.theme)
  } catch {
    applyTheme('system')
  }
  document.getElementById('theme-toggle').addEventListener('click', () => void cycleTheme())
  for (const button of document.querySelectorAll('.tab')) {
    button.addEventListener('click', () => {
      state.tab = button.dataset.tab
      renderTab()
      if (state.tab === 'records') void loadRecords(1)
    })
  }
  try {
    await Promise.all([loadConfig(), loadGroups(), refreshPending()])
    renderTab()
    setStatus(state.config.enabled ? '配置已读取，扩展已启用' : '配置已读取，扩展未启用', 'ok')
  } catch (error) {
    setStatus(`加载失败：${error.message}`, 'error')
  }
}

boot()
