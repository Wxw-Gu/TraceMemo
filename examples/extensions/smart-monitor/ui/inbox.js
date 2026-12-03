/**
 * 重要消息收件箱：筛选、搜索、分页、详情、已读与处理状态。
 *
 * 已读是双向的：这里标记已读会同步宿主通知；宿主通知中心已读会在读取列表时同步回来。
 */

(function () {
  'use strict'

  const C = window.SmartMonitorCommon
  const PAGE_SIZE = 20
  const state = { context: null, offset: 0, total: 0, unread: 0, detailId: '', searchTimer: 0 }

  function currentFilters() {
    const read = document.getElementById('read-filter').value
    return {
      query: document.getElementById('search-input').value,
      conversationId: document.getElementById('group-filter').value,
      level: document.getElementById('level-filter').value,
      type: document.getElementById('type-filter').value,
      read: read === '' ? undefined : read === 'read',
      offset: state.offset,
      limit: PAGE_SIZE
    }
  }

  function renderItem(item, config) {
    const node = C.el(
      'div',
      {
        class: `item ${item.read ? 'read' : 'unread'}`,
        role: 'button',
        tabindex: '0',
        'aria-label': `${C.LEVEL_LABELS[item.level] || item.level}消息，来自${C.groupName(config, item.conversationId)}`
      },
      C.el('div', {}, C.el('span', { class: `badge ${item.level}`, text: C.LEVEL_LABELS[item.level] || item.level })),
      C.el(
        'div',
        {},
        C.el('div', { class: 'item-title' }, item.title || item.summary || '（无标题）'),
        C.el('div', { class: 'item-summary', text: item.summary && item.title ? item.summary : '' }),
        C.el(
          'div',
          { class: 'item-meta' },
          `${C.groupName(config, item.conversationId)} · ${item.senderName || '未知发送者'} · ${C.TYPE_LABELS[item.type] || item.type} · ${C.formatTime(item.timestamp)}`,
          item.announcement === 'inferred' ? C.el('span', { class: 'badge', text: '内容推断的公告' }) : null,
          item.repeatCount > 1 ? ` · 重复 ${item.repeatCount} 次` : ''
        ),
        C.el('div', { class: 'chips', style: 'margin-top:6px' }, item.ruleNames.map((name) => C.el('span', { class: 'chip', text: name })))
      ),
      C.el('div', {}, item.status === 'done' ? C.el('span', { class: 'badge success', text: '已处理' }) : item.status === 'ignored' ? C.el('span', { class: 'badge', text: '已忽略' }) : null)
    )
    const open = () => {
      void openDetail(item.id, config)
    }
    node.addEventListener('click', open)
    node.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        open()
      }
    })
    return node
  }

  function renderList(result, config) {
    const mount = document.getElementById('list')
    state.total = result.total
    state.unread = result.unread
    mount.replaceChildren()
    if (result.items.length === 0) {
      mount.append(C.el('div', { class: 'empty' }, '没有符合条件的记录。新命中的重要消息会出现在这里。'))
    } else {
      mount.append(C.el('div', { class: 'list' }, result.items.map((item) => renderItem(item, config))))
    }
    const page = Math.floor(state.offset / PAGE_SIZE) + 1
    const pages = Math.max(1, Math.ceil(result.total / PAGE_SIZE))
    mount.append(
      C.el(
        'div',
        { class: 'pager' },
        C.el('span', { text: `共 ${result.total} 条 · 未读 ${result.unread} · 第 ${page} / ${pages} 页` }),
        C.el(
          'div',
          { class: 'btn-row' },
          C.el('button', { type: 'button', class: 'btn sm', disabled: state.offset === 0, onclick: () => loadList(config, state.offset - PAGE_SIZE) }, '上一页'),
          C.el('button', { type: 'button', class: 'btn sm', disabled: state.offset + PAGE_SIZE >= result.total, onclick: () => loadList(config, state.offset + PAGE_SIZE) }, '下一页')
        )
      )
    )
    C.renderTopbar('inbox', { unread: result.unread })
    document.getElementById('read-all-btn').disabled = result.unread === 0
  }

  async function loadList(config, offset) {
    if (offset !== undefined) state.offset = Math.max(0, offset)
    const result = await C.bridge.callBackground('inbox.list', currentFilters())
    renderList(result, config)
  }

  async function openDetail(id, config) {
    const mount = document.getElementById('drawer-mount')
    mount.replaceChildren()
    const drawer = C.el('div', { class: 'drawer', role: 'dialog', 'aria-label': '消息详情' })
    mount.append(drawer)
    let record
    try {
      record = await C.bridge.callBackground('inbox.detail', { id })
    } catch (error) {
      drawer.append(C.el('div', { class: 'empty' }, C.describeError(error)))
      return
    }
    state.detailId = id
    const close = () => {
      mount.replaceChildren()
      state.detailId = ''
      void loadList(config)
    }
    const textBlock = (label, value) =>
      value
        ? C.el('section', { class: 'section' }, C.el('div', { class: 'section-title', text: label }), C.el('div', { class: 'text-block', text: value }))
        : null
    const statusSelect = C.el(
      'select',
      { class: 'select', 'aria-label': '处理状态', onchange: (event) => void changeStatus(record.id, event.target.value, config) },
      C.el('option', { value: 'new' }, '待处理'),
      C.el('option', { value: 'done' }, '已处理'),
      C.el('option', { value: 'ignored' }, '已忽略')
    )
    statusSelect.value = record.status
    const actions = C.el('div', { class: 'btn-row' })
    if (!record.read) {
      actions.append(C.el('button', { type: 'button', class: 'btn primary', onclick: () => void markRead(record.id, config, close) }, '标记已读'))
    }
    if (record.canPreview) {
      actions.append(C.el('button', { type: 'button', class: 'btn', onclick: (event) => void previewImage(record, event.target) }, '加载原图'))
    }
    actions.append(
      C.el('button', { type: 'button', class: 'btn danger', onclick: () => void removeRecord(record.id, config, close) }, '删除'),
      C.el('button', { type: 'button', class: 'btn ghost', onclick: close }, '关闭')
    )
    drawer.append(
      C.el(
        'div',
        { class: 'drawer-header' },
        C.el('div', {}, C.el('span', { class: `badge ${record.level}`, text: C.LEVEL_LABELS[record.level] || record.level }), ' ', record.title || '（无标题）'),
        C.el('button', { type: 'button', class: 'btn ghost sm', onclick: close, 'aria-label': '关闭详情' }, '×')
      ),
      C.el(
        'dl',
        { class: 'kv' },
        C.el('dt', {}, '群聊'), C.el('dd', {}, C.groupName(config, record.conversationId)),
        C.el('dt', {}, '发送者'), C.el('dd', {}, `${record.senderName || '未知发送者'}${record.isSelf ? '（我）' : ''}`),
        C.el('dt', {}, '时间'), C.el('dd', {}, C.formatDateTime(record.timestamp)),
        C.el('dt', {}, '类型'), C.el('dd', {}, `${C.TYPE_LABELS[record.type] || record.type}${record.mentionsMe ? ' · @ 了我' : ''}`),
        C.el('dt', {}, '等级'), C.el('dd', {}, `${C.LEVEL_LABELS[record.level] || record.level}${record.categoryLabel ? ` · ${record.categoryLabel}` : ''}`),
        C.el('dt', {}, '处理状态'), C.el('dd', {}, statusSelect)
      ),
      record.announcement === 'inferred'
        ? C.el('div', { class: 'banner', style: 'margin-top:12px' }, '标注为「公告/通知」来自 AI 对内容的推断，不是已验证的微信原生公告。')
        : null,
      C.el('section', { class: 'section' }, C.el('div', { class: 'section-title', text: '命中的规则' }), record.hits.map(renderHit)),
      textBlock('原始文字', record.text),
      textBlock('图片文字识别', record.ocrText),
      textBlock('语音转写', record.transcript),
      textBlock('AI 判断原因', record.reason),
      record.summary ? C.el('section', { class: 'section' }, C.el('div', { class: 'section-title', text: 'AI 摘要' }), C.el('div', { class: 'text-block', text: record.summary })) : null,
      record.previewUrl ? C.el('img', { class: 'preview-image', src: record.previewUrl, alt: '消息图片预览' }) : null,
      C.el('section', { class: 'section' }, actions),
      C.el('p', { class: 'hint', style: 'margin-top:8px' }, '宿主未提供定位原消息的接口，这里只能展示扩展保存的内容。')
    )
  }

  function renderHit(hit) {
    return C.el(
      'div',
      { class: 'hit' },
      C.el('strong', { text: hit.ruleName }), ' ', C.el('span', { class: 'badge', text: C.MODE_LABELS[hit.mode] || hit.mode }), ' ',
      C.el('span', { class: 'badge ' + hit.level, text: C.LEVEL_LABELS[hit.level] || hit.level }),
      C.el('div', { class: 'muted' }, `来源：${C.SOURCE_LABELS[hit.source] || hit.source}${hit.matchedKeywords.length ? ` · 关键词：${hit.matchedKeywords.join('、')}` : ''}`),
      hit.reason ? C.el('div', {}, `AI 理由：${hit.reason}`) : null
    )
  }

  async function markRead(id, config, done) {
    try {
      await C.bridge.callBackground('inbox.markRead', { ids: [id] })
      if (done) done()
      else await loadList(config)
    } catch (error) {
      C.toast(C.describeError(error), 'error')
    }
  }

  async function changeStatus(id, status, config) {
    try {
      await C.bridge.callBackground('inbox.setStatus', { id, status })
      C.toast(status === 'done' ? '已标记为已处理' : status === 'ignored' ? '已标记为已忽略' : '已恢复为待处理')
    } catch (error) {
      C.toast(C.describeError(error), 'error')
    }
  }

  async function removeRecord(id, config, done) {
    try {
      await C.bridge.callBackground('inbox.delete', { id })
      C.toast('已删除这条记录')
      done()
    } catch (error) {
      C.toast(C.describeError(error), 'error')
    }
  }

  async function previewImage(record, button) {
    button.disabled = true
    button.textContent = '加载中…'
    try {
      const result = await C.bridge.callBackground('inbox.preview', { id: record.id })
      const image = C.el('img', { class: 'preview-image', src: result.previewUrl, alt: '消息图片预览' })
      button.replaceWith(image)
    } catch (error) {
      button.disabled = false
      button.textContent = '加载原图'
      C.toast(C.describeError(error), 'error')
    }
  }

  function fillGroupFilter(groups, config) {
    const select = document.getElementById('group-filter')
    const current = select.value
    select.replaceChildren(C.el('option', { value: '' }, '全部群'))
    for (const group of groups) {
      select.append(C.el('option', { value: group.id }, C.groupName(config, group.id)))
    }
    if (current) select.value = current
  }

  async function boot() {
    C.renderTopbar('inbox', {})
    const banners = document.getElementById('banners')
    try {
      const context = await C.loadContext()
      state.context = context
      if (!context.backgroundAvailable) {
        document.getElementById('list').replaceChildren()
        banners.replaceChildren(C.el('div', { class: 'banner error' }, `${C.describeError(context.backgroundError)}。启用扩展后即可查看收件箱。`))
        document.getElementById('read-all-btn').disabled = true
        return
      }
      let groups = []
      try {
        groups = await C.bridge.listGroups()
      } catch {
        groups = []
      }
      await C.syncGroupNames(groups, context.config, true)
      fillGroupFilter(groups, context.config)
      await loadList(context.config, 0)
      document.getElementById('refresh-btn').addEventListener('click', () => {
        void loadList(context.config).catch((error) => C.toast(C.describeError(error), 'error'))
      })
      document.getElementById('read-all-btn').addEventListener('click', () => {
        C.bridge
          .callBackground('inbox.markRead', { all: true })
          .then((result) => {
            C.toast(`已标记 ${result.changed} 条为已读`)
            return loadList(context.config)
          })
          .catch((error) => C.toast(C.describeError(error), 'error'))
      })
      document.getElementById('search-input').addEventListener('input', () => {
        clearTimeout(state.searchTimer)
        state.searchTimer = setTimeout(() => {
          void loadList(context.config, 0)
        }, 300)
      })
      for (const id of ['group-filter', 'level-filter', 'type-filter', 'read-filter']) {
        document.getElementById(id).addEventListener('change', () => {
          void loadList(context.config, 0)
        })
      }
      window.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') document.getElementById('drawer-mount').replaceChildren()
      })
      // 宿主没有新记录事件：定时对比未读与总数，变化时重载列表（详情打开时不打扰）
      let lastSignature = null
      setInterval(() => {
        void C.bridge
          .callBackground('status.get', {})
          .then((status) => {
            const signature = `${status.unread}/${status.inboxTotal}`
            if (lastSignature === null) {
              lastSignature = signature
              return undefined
            }
            if (signature === lastSignature || document.querySelector('#drawer-mount').childElementCount) return undefined
            lastSignature = signature
            return loadList(context.config)
          })
          .catch(() => undefined)
      }, 5000)
    } catch (error) {
      C.renderBanner(banners, 'error', C.describeError(error))
    }
  }

  void boot()
})()
