/** 运行记录：按级别筛选后台事件，每 5 秒自动刷新。 */

(function () {
  'use strict'

  const C = window.SmartMonitorCommon
  const REFRESH_MS = 5000
  let timer = 0

  function renderEntry(entry) {
    const detail = Object.fromEntries(
      Object.entries(entry).filter(([key]) => !['at', 'level', 'event'].includes(key) && entry[key] !== '' && entry[key] !== undefined)
    )
    const text = Object.entries(detail)
      .map(([key, value]) => `${key}=${typeof value === 'object' ? JSON.stringify(value) : value}`)
      .join('  ')
    return C.el(
      'div',
      { class: 'log-item' },
      C.el('span', { text: C.formatDateTime(entry.at) }),
      C.el('span', { class: `badge ${entry.level === 'error' ? 'urgent' : entry.level === 'warn' ? 'important' : 'normal'}`, text: entry.level === 'warn' ? '警告' : entry.level === 'error' ? '错误' : '信息' }),
      C.el('span', {}, C.el('strong', { text: C.EVENT_LABELS[entry.event] || entry.event }), text ? ' ' : null, text ? C.el('code', { text }) : null)
    )
  }

  async function refresh() {
    const content = document.getElementById('content')
    try {
      const context = await C.loadContext()
      if (!context.backgroundAvailable) {
        content.replaceChildren(C.el('div', { class: 'empty' }, '扩展启用后这里会显示运行记录。'))
        return
      }
      const result = await C.bridge.callBackground('logs.list', { level: document.getElementById('level-filter').value, limit: 100 })
      content.replaceChildren(
        result.items.length === 0
          ? C.el('div', { class: 'empty' }, '还没有运行记录。')
          : C.el('div', { class: 'log-list' }, result.items.map(renderEntry)),
        C.el('p', { class: 'hint', style: 'margin-top:10px' }, `共 ${result.total} 条`)
      )
    } catch (error) {
      C.renderBanner(document.getElementById('banners'), 'error', C.describeError(error))
    }
  }

  async function boot() {
    C.renderTopbar('logs', {})
    try {
      const context = await C.loadContext()
      if (!context.backgroundAvailable) {
        C.renderBanner(document.getElementById('banners'), 'error', `${C.describeError(context.backgroundError)}。启用扩展后即可查看运行记录。`)
      }
    } catch (error) {
      C.renderBanner(document.getElementById('banners'), 'error', C.describeError(error))
    }
    await refresh()
    timer = setInterval(() => {
      void refresh()
    }, REFRESH_MS)
    document.getElementById('refresh-btn').addEventListener('click', () => void refresh())
    document.getElementById('level-filter').addEventListener('change', () => void refresh())
    window.addEventListener('pagehide', () => clearInterval(timer))
  }

  void boot()
})()
