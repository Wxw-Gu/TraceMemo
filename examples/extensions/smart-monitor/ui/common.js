/**
 * 扩展未启用时后台不运行，`extension.request` 会被宿主拒绝；此时配置退化为直接读写
 * storage，页面仍可编辑规则，但收件箱与统计不可用。
 */

(function () {
  'use strict'

  const rules = window.SmartMonitorRules
  const ai = window.SmartMonitorAiJudge
  const bridge = window.createSmartMonitorBridge()

  const PAGES = [
    { id: 'inbox', href: './inbox.html', label: '收件箱' },
    { id: 'overview', href: './index.html', label: '监控概览' },
    { id: 'rules', href: './rules.html', label: '监控规则' },
    { id: 'logs', href: './logs.html', label: '运行记录' }
  ]

  const LEVEL_LABELS = { urgent: '紧急', important: '重要', normal: '普通' }
  const TYPE_LABELS = { text: '文字', image: '图片', voice: '语音' }
  const SOURCE_LABELS = { text: '正文', ocr: '图片文字', transcript: '语音转写', ai: 'AI 判断' }
  const MODE_LABELS = { keyword: '关键词', ai: 'AI 智能判断', hybrid: '混合' }

  const REASON_LABELS = {
    'ai-unavailable': 'AI 未配置或没有 ai.chat 权限',
    'ai-limit-daily': '已达到今日 AI 调用上限',
    'ai-limit-rule': '该规则 AI 调用过于频繁',
    'ai-invalid-output': 'AI 输出不是合法的结构化结果',
    'ai-error': 'AI 调用失败',
    'ai-skipped': '本次未调用 AI'
  }

  const EVENT_LABELS = {
    hit: '命中重要消息',
    'hit-suppressed': '命中但未通知',
    'no-match': '未命中',
    'queue-full': '队列已满，丢弃消息',
    'ocr-failed': '图片文字识别失败',
    'transcribe-failed': '语音转写失败',
    'transcribe-pending': '语音转写未就绪，稍后重试',
    'transcribe-pending-giveup': '语音转写多次未就绪，已放弃',
    'vision-failed': 'AI 图片理解失败',
    'ai-unavailable': 'AI 不可用',
    'notify-failed': '通知写入失败',
    'notify-aggregated': '通知已合并',
    'repeat-merged': '重复消息已合并',
    'process-failed': '消息处理失败',
    'inbox-deleted': '删除收件箱记录',
    'inbox-cleared': '清空收件箱'
  }

  const SUPPRESS_LABELS = {
    'global-off': '全局通知已关闭',
    'rule-off': '规则未开启通知',
    'quiet-hours': '处于免打扰时段',
    aggregated: '超过每分钟上限，已合并提醒'
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
  }

  function pad(value) {
    return String(value).padStart(2, '0')
  }

  function formatTime(timestamp) {
    if (!timestamp) return '—'
    const date = new Date(Number(timestamp))
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
  }

  function formatDateTime(timestamp) {
    if (!timestamp) return '—'
    const date = new Date(Number(timestamp))
    return `${date.getFullYear()}-${formatTime(timestamp)}`
  }

  function formatClock(timestamp) {
    if (!timestamp) return '—'
    const date = new Date(Number(timestamp))
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  }

  /** 创建元素；子节点可传任意多个，字符串按文本写入，避免把聊天内容当 HTML 渲染。 */
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag)
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null || value === false) continue
      if (key === 'class') node.className = value
      else if (key === 'text') node.textContent = value
      else if (key === 'html') node.innerHTML = value
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
      else node.setAttribute(key, value === true ? '' : String(value))
    }
    append(node, children)
    return node
  }

  function append(node, children) {
    for (const child of Array.isArray(children) ? children : [children]) {
      if (Array.isArray(child)) {
        append(node, child)
        continue
      }
      if (child === null || child === undefined || child === false) continue
      node.append(child instanceof Node ? child : document.createTextNode(String(child)))
    }
    return node
  }

  let toastTimer = 0
  function toast(message, kind) {
    let node = document.querySelector('.toast')
    if (!node) {
      node = el('div', { class: 'toast', role: 'status' })
      document.body.append(node)
    }
    node.textContent = message
    node.classList.toggle('error', kind === 'error')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => node.remove(), 3200)
  }

  function renderTopbar(active, options = {}) {
    const mount = document.querySelector('[data-topbar]')
    if (!mount) return
    const unread = Number(options.unread) || 0
    mount.replaceChildren()
    mount.append(
      el(
        'div',
        { class: 'topbar' },
        el(
          'div',
          { class: 'brand' },
          el('span', { class: 'brand-icon', 'aria-hidden': 'true', text: '●' }),
          el('span', { text: '重要消息监控' })
        ),
        el(
          'nav',
          { class: 'tabs', 'aria-label': '页面导航' },
          PAGES.map((page) =>
            el(
              'a',
              { class: 'tab', href: page.href, 'aria-current': page.id === active ? 'page' : undefined },
              page.label,
              page.id === 'inbox' && unread > 0 ? el('span', { class: 'tab-badge', text: String(unread > 99 ? '99+' : unread) }) : null
            )
          )
        ),
        el('div', { class: 'topbar-meta' }, options.meta || '')
      )
    )
  }

  function isBackgroundUnavailable(error) {
    return ['EXTENSION_DISABLED', 'EXTENSION_HOST_UNAVAILABLE', 'ACTION_TIMEOUT'].includes(error && error.code)
  }

  function describeError(error) {
    if (!error) return '操作失败'
    if (error.code === 'EXTENSION_DISABLED') return '扩展未启用：启用后才会开始监控'
    if (error.code === 'EXTENSION_HOST_UNAVAILABLE') return '扩展后台没有在运行，请稍后重试或重新启用扩展'
    if (error.code === 'EXTENSION_STORAGE_CORRUPTED') return '扩展存储需要你确认后才能继续'
    if (error.code === 'PERMISSION_DENIED') return '缺少权限：请在扩展中心授予后重试'
    if (error.code === 'DATABASE_NOT_READY') return '微信数据库尚未连接'
    return error.message || '操作失败'
  }

  /**
   * 读取配置与能力。后台可用时走后台，否则退化为 storage + capabilities。
   *
   * 返回的 `backgroundAvailable` 决定页面是否展示收件箱、统计等依赖后台的区域。
   */
  async function loadContext() {
    let capability = null
    try {
      capability = await bridge.getCapabilities()
    } catch {
      capability = null
    }
    try {
      const result = await bridge.callBackground('config.get', {})
      return {
        config: rules.normalizeConfig(result.config),
        capability: result.capability || capability,
        backgroundAvailable: true,
        backgroundError: null
      }
    } catch (error) {
      if (!isBackgroundUnavailable(error)) throw error
      const stored = await bridge.storageGet('config').catch(() => null)
      return {
        config: rules.normalizeConfig(stored || { rules: rules.createDefaultRules() }),
        capability,
        backgroundAvailable: false,
        backgroundError: error
      }
    }
  }

  async function saveConfig(config) {
    const normalized = rules.normalizeConfig(config)
    try {
      const result = await bridge.callBackground('config.save', { config: normalized })
      return { config: rules.normalizeConfig(result.config), backgroundAvailable: true }
    } catch (error) {
      if (!isBackgroundUnavailable(error)) throw error
      await bridge.storageSet('config', normalized)
      return { config: normalized, backgroundAvailable: false }
    }
  }

  /** 群名称只有页面能拿到：同步给后台，收件箱与通知据此显示群名。 */
  async function syncGroupNames(groups, config, backgroundAvailable) {
    const names = {}
    for (const group of groups) names[group.id] = group.name || group.id
    if (backgroundAvailable) {
      try {
        const result = await bridge.callBackground('groups.cacheNames', { names })
        return result.groupNames || config.groupNames
      } catch {
        return config.groupNames
      }
    }
    const changed = Object.entries(names).some(([id, name]) => config.groupNames[id] !== name)
    if (!changed) return config.groupNames
    const next = { ...config, groupNames: { ...config.groupNames, ...names } }
    await bridge.storageSet('config', next).catch(() => undefined)
    return next.groupNames
  }

  function groupName(config, id) {
    return (config && config.groupNames && config.groupNames[id]) || id || '未知群聊'
  }

  function renderBanner(mount, kind, text) {
    mount.append(el('div', { class: `banner ${kind}`, role: kind === 'error' ? 'alert' : 'status' }, text))
  }

  window.SmartMonitorCommon = {
    EVENT_LABELS,
    LEVEL_LABELS,
    MODE_LABELS,
    PAGES,
    REASON_LABELS,
    SOURCE_LABELS,
    SUPPRESS_LABELS,
    TYPE_LABELS,
    ai,
    append,
    bridge,
    describeError,
    el,
    escapeHtml,
    formatClock,
    formatDateTime,
    formatTime,
    groupName,
    isBackgroundUnavailable,
    loadContext,
    renderBanner,
    renderTopbar,
    rules,
    saveConfig,
    syncGroupNames,
    toast
  }
})()
