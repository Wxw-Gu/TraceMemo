/** 监控概览：真实统计、已监控群聊与宿主能力状态，每 5 秒刷新一次。 */

(function () {
  'use strict'

  const C = window.SmartMonitorCommon
  const REFRESH_MS = 5000
  let timer = 0

  function stat(label, value, note) {
    return C.el(
      'div',
      { class: 'stat' },
      C.el('span', { text: label }),
      C.el('strong', { text: value }),
      note ? C.el('small', { text: note }) : null
    )
  }

  function renderBanners(mount, context, status) {
    mount.replaceChildren()
    if (!context.backgroundAvailable) {
      C.renderBanner(mount, 'error', C.describeError(context.backgroundError) + '。收件箱与统计在扩展启用后可用；规则仍可编辑。')
      return
    }
    if (!context.config.enabled) {
      C.renderBanner(mount, 'warn', '监控总开关已关闭：不会处理任何消息。可在「监控规则」页重新打开。')
    }
    const capability = status.capability || context.capability
    if (capability && capability.databaseReady !== true) {
      C.renderBanner(mount, 'warn', '微信数据库尚未连接：实时事件与历史查询都不可用。')
    }
    if (capability && capability.ai && !capability.ai.configured) {
      C.renderBanner(mount, '', '尚未配置 AI：关键词模式可正常使用，AI 规则不会生效。')
    }
    if (status.monitoredGroups.length === 0) {
      C.renderBanner(mount, 'warn', '还没有任何启用中的规则选择群聊。请到「监控规则」里为规则选择要监控的群。')
    }
  }

  function renderStats(mount, status) {
    const today = status.stats.today
    const queue = status.queue
    mount.append(
      C.el('section', { class: 'card' }, C.el('h2', { text: '今日统计' })),
      C.el(
        'div',
        { class: 'stat-grid' },
        stat('已监控群聊', status.monitoredGroups.length, `${status.ruleCounts.enabled} / ${status.ruleCounts.total} 条规则启用`),
        stat('接收消息', today.received, '仅统计所选群聊'),
        stat('已处理', today.processed, `重复 ${today.duplicates} · 队列满丢弃 ${today.droppedQueueFull}`),
        stat('重要消息', today.important, `累计 ${status.stats.total.important}`),
        stat('未读', status.unread, `收件箱共 ${status.inboxTotal} 条`),
        stat('OCR 成功 / 失败', `${today.ocrOk} / ${today.ocrFailed}`, today.ocrCached ? `缓存命中 ${today.ocrCached}` : ''),
        stat('转写成功 / 失败', `${today.transcribeOk} / ${today.transcribeFailed}`, `未就绪 ${today.transcribePending}`),
        stat('AI 调用', today.aiCalls, `失败 ${today.aiFailed} · 限额 ${today.aiLimited}`),
        stat('队列积压（待处理 / 进行中）', `${queue.pending} / ${queue.active}`, `容量 ${queue.capacity}`),
        stat('通知', `${today.notificationsCreated} 已发送`, `合并或抑制 ${today.notificationsSuppressed}`),
        stat('最近接收', today.received ? C.formatClock(status.stats.lastReceivedAt) : '—', ''),
        stat('最近处理', today.processed ? C.formatClock(status.stats.lastProcessedAt) : '—', '')
      )
    )
  }

  function renderGroups(mount, status) {
    mount.append(
      C.el('section', { class: 'card' }, C.el('h2', { text: '已监控群聊' })),
      status.monitoredGroups.length === 0
        ? C.el('div', { class: 'empty' }, '还没有选择群聊。默认不监听全部群聊，请为规则明确选择范围。')
        : C.el(
            'ul',
            { style: 'margin:0;padding-left:18px' },
            status.monitoredGroups.map((group) =>
              C.el('li', {}, `${group.name || group.id} `, C.el('span', { class: 'muted', text: `· ${group.ruleNames.join('、')}` }))
            )
          )
    )
  }

  function renderCapability(mount, status) {
    const capability = status.capability
    if (!capability) {
      mount.append(C.el('section', { class: 'card' }, C.el('h2', { text: '宿主能力' })), C.el('p', { class: 'muted' }, '暂时读取不到宿主能力。'))
      return
    }
    const row = (label, ok, text) =>
      C.el('div', {}, C.el('span', { class: `dot ${ok ? 'ok' : 'warn'}` }), `${label}：`, C.el('strong', { text }))
    mount.append(
      C.el('section', { class: 'card' }, C.el('h2', { text: '宿主能力' })),
      C.el(
        'div',
        { class: 'check-row' },
        row('微信数据库', capability.databaseReady === true, capability.databaseReady ? '已连接' : '未连接'),
        row('AI 模型', Boolean(capability.ai && capability.ai.configured), capability.ai && capability.ai.configured ? capability.ai.modelName : '未配置'),
        row('平台', true, String(capability.platform || '未知')),
        row('已授予权限', true, `${(capability.permissions || []).length} 项`)
      ),
      C.el('p', { class: 'hint', style: 'margin-top:8px' }, '本扩展只读监控：不申请微信发送权限，不会发送任何消息。')
    )
  }

  async function loadStatus(context, groups) {
    await C.syncGroupNames(groups, context.config, context.backgroundAvailable)
    return C.bridge.callBackground('status.get', {})
  }

  async function refresh() {
    const content = document.getElementById('content')
    const banners = document.getElementById('banners')
    try {
      const context = await C.loadContext()
      let status = null
      let groups = []
      try {
        groups = await C.bridge.listGroups()
      } catch {
        groups = []
      }
      if (context.backgroundAvailable) status = await loadStatus(context, groups)
      renderBanners(banners, context, status || { monitoredGroups: [] })
      content.replaceChildren()
      if (!status) {
        content.append(C.el('div', { class: 'empty' }, '扩展启用后这里会显示真实统计数据。'))
        return
      }
      const stats = C.el('div')
      const groupsCard = C.el('div')
      const capabilityCard = C.el('div')
      renderStats(stats, status)
      renderGroups(groupsCard, status)
      renderCapability(capabilityCard, status)
      content.append(stats, groupsCard, capabilityCard)
      C.renderTopbar('overview', { unread: status.unread, meta: `更新于 ${C.formatClock(Date.now())}` })
    } catch (error) {
      C.renderBanner(banners, 'error', C.describeError(error))
    }
  }

  async function boot() {
    C.renderTopbar('overview', {})
    await refresh()
    timer = setInterval(() => {
      void refresh()
    }, REFRESH_MS)
    window.addEventListener('pagehide', () => clearInterval(timer))
  }

  void boot()
})()
