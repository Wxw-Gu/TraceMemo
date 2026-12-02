/**
 * 监控规则页：规则增删改、群聊多选、三种识别模式、规则测试与历史消息试运行。
 *
 * 页面只编辑配置并交给后台规范化；判定逻辑全部在后台，避免两处实现漂移。
 */

(function () {
  'use strict'

  const C = window.SmartMonitorCommon
  const rules = C.rules
  const state = {
    context: null,
    groups: [],
    selectedRuleId: '',
    dryPollTimer: 0
  }

  const byId = (id) => document.getElementById(id)

  function currentConfig() {
    return state.context.config
  }

  function currentRule() {
    return currentConfig().rules.find((rule) => rule.id === state.selectedRuleId) || null
  }

  function renderRuleList() {
    const mount = byId('rule-list')
    mount.replaceChildren()
    const config = currentConfig()
    if (config.rules.length === 0) {
      mount.append(C.el('div', { class: 'empty' }, '还没有规则。点击「新建规则」开始。'))
      return
    }
    for (const rule of config.rules) {
      const groupCount = rule.conversationIds.length
      mount.append(
        C.el(
          'div',
          {
            class: `rule-list-item ${rule.id === state.selectedRuleId ? 'active' : ''}`,
            role: 'button',
            tabindex: '0',
            onclick: () => void selectRule(rule.id),
            onkeydown: (event) => {
              if (event.key === 'Enter') void selectRule(rule.id)
            }
          },
          C.el('span', { class: `dot ${rule.enabled ? 'ok' : ''}` }),
          C.el('span', { class: 'name', text: rule.name }),
          C.el('span', { class: 'badge', text: C.MODE_LABELS[rule.mode] }),
          C.el('span', { class: `badge ${rule.level}`, text: C.LEVEL_LABELS[rule.level] }),
          C.el('span', { class: 'muted', text: groupCount ? `${groupCount} 个群` : '未选择群' })
        )
      )
    }
  }

  async function selectRule(id) {
    const previous = currentRule()
    if (previous && state.selectedRuleId !== id) {
      await persistRule(previous)
    }
    state.selectedRuleId = id
    renderRuleList()
    fillEditor(currentRule())
  }

  function setTextareas(id, list) {
    byId(id).value = Array.isArray(list) ? list.join('\n') : ''
  }

  function textareasTo(id) {
    return byId(id).value.split(/\n/).map((item) => item.trim()).filter(Boolean)
  }

  /** 群列表为空时按原因提示：数据库未连接、缺少权限，或确实没有群聊。 */
  function emptyGroupsMessage() {
    const capability = (state.context && state.context.capability) || null
    if (capability && capability.databaseReady !== true) {
      return '微信数据库尚未连接：连接后才能选择群聊，也可以手动添加群 ID。'
    }
    const permissions = (capability && capability.permissions) || []
    if (!permissions.includes('contacts.list')) {
      return '缺少通讯录权限：请在扩展中心授予后刷新，或手动添加群 ID。'
    }
    return '还没有读取到群聊：可以手动添加群 ID。'
  }

  function renderGroupPicker() {
    const picker = byId('group-picker')
    const query = byId('group-search').value.trim().toLowerCase()
    const selected = new Set(currentRule() ? currentRule().conversationIds : [])
    const groups = state.groups.filter((group) => !query || `${group.name} ${group.id}`.toLowerCase().includes(query))
    picker.replaceChildren()
    if (groups.length === 0) {
      picker.append(C.el('div', { class: 'muted full-row' }, state.groups.length ? '没有匹配的群聊' : emptyGroupsMessage()))
    }
    for (const group of groups) {
      picker.append(
        C.el(
          'label',
          { class: 'check' },
          C.el('input', {
            type: 'checkbox',
            checked: selected.has(group.id),
            onchange: (event) => toggleGroup(group.id, event.target.checked)
          }),
          `${group.name || group.id} `
        )
      )
    }
    renderGroupChips()
  }

  function renderGroupChips() {
    const mount = byId('group-chips')
    const rule = currentRule()
    mount.replaceChildren()
    if (!rule || rule.conversationIds.length === 0) {
      mount.append(C.el('span', { class: 'muted' }, '尚未选择群聊：这条规则不会处理任何消息。'))
      return
    }
    for (const id of rule.conversationIds) {
      const name = C.groupName(currentConfig(), id)
      mount.append(
        C.el('span', { class: 'chip' }, name, C.el('button', { type: 'button', 'aria-label': `移除 ${name}`, onclick: () => toggleGroup(id, false) }, '×'))
      )
    }
  }

  function toggleGroup(id, checked) {
    const rule = currentRule()
    if (!rule) return
    const ids = new Set(rule.conversationIds)
    if (checked) ids.add(id)
    else ids.delete(id)
    rule.conversationIds = [...ids]
    renderGroupPicker()
  }

  function fillEditor(rule) {
    if (!rule) {
      byId('editor').hidden = true
      return
    }
    byId('editor').hidden = false
    byId('editor-title').textContent = rule.name || '新规则'
    byId('rule-name').value = rule.name
    byId('rule-mode').value = rule.mode
    byId('rule-level').value = rule.level
    byId('rule-enabled').checked = rule.enabled
    byId('rule-senders').value = rule.senders.join('\n')
    byId('rule-self').checked = rule.includeSelf
    byId('rule-mention').checked = rule.mentionOnly
    for (const checkbox of byId('type-checks').querySelectorAll('input')) {
      checkbox.checked = rule.messageTypes.includes(checkbox.value)
    }
    setTextareas('rule-keywords', rule.keywords)
    setTextareas('rule-exclude', rule.excludeKeywords)
    byId('rule-case').checked = rule.caseSensitive
    const matchMode = document.querySelector(`input[name="match-mode"][value="${rule.matchAll ? 'all' : 'any'}"]`)
    if (matchMode) matchMode.checked = true
    byId('rule-prompt').value = rule.aiPrompt
    byId('rule-ai-miss').checked = rule.hybridAiOnMiss
    byId('rule-vision').checked = rule.aiVision
    const hybridAction = document.querySelector(`input[name="hybrid-action"][value="${rule.hybridHitAction}"]`)
    if (hybridAction) hybridAction.checked = true
    byId('rule-notify').checked = rule.notify
    byId('rule-quiet').checked = rule.quietHours.enabled
    byId('rule-quiet-start').value = rule.quietHours.start
    byId('rule-quiet-end').value = rule.quietHours.end
    byId('rule-ocr').checked = rule.ocrImages
    byId('rule-transcribe').checked = rule.transcribeVoice
    for (const checkbox of byId('focus-checks').querySelectorAll('input')) {
      checkbox.checked = rule.aiFocus.includes(checkbox.value)
    }
    byId('test-result').replaceChildren()
    byId('dry-result').replaceChildren()
    renderGroupPicker()
    syncSectionVisibility()
  }

  function syncSectionVisibility() {
    const mode = byId('rule-mode').value
    byId('keyword-section').hidden = mode === 'ai'
    byId('ai-section').hidden = mode === 'keyword'
    byId('hybrid-row').hidden = mode !== 'hybrid'
  }

  /** 从表单收集规则并交给规范化层；未保存的修改也用于测试与试运行。 */
  function collectRule() {
    const base = currentRule() || rules.createDefaultRule({ id: `rule-${Date.now().toString(36)}`, name: '新规则' })
    const matchAll = Boolean(document.querySelector('input[name="match-mode"][value="all"]:checked'))
    const hybridAction = document.querySelector('input[name="hybrid-action"]:checked')
    return rules.normalizeRule(
      {
        ...base,
        name: byId('rule-name').value,
        enabled: byId('rule-enabled').checked,
        mode: byId('rule-mode').value,
        level: byId('rule-level').value,
        senders: textareasTo('rule-senders'),
        includeSelf: byId('rule-self').checked,
        mentionOnly: byId('rule-mention').checked,
        messageTypes: [...byId('type-checks').querySelectorAll('input:checked')].map((input) => input.value),
        keywords: textareasTo('rule-keywords'),
        excludeKeywords: textareasTo('rule-exclude'),
        caseSensitive: byId('rule-case').checked,
        matchAll,
        aiFocus: [...byId('focus-checks').querySelectorAll('input:checked')].map((input) => input.value),
        aiPrompt: byId('rule-prompt').value,
        hybridAiOnMiss: byId('rule-ai-miss').checked,
        hybridHitAction: hybridAction ? hybridAction.value : 'notify',
        aiVision: byId('rule-vision').checked,
        notify: byId('rule-notify').checked,
        quietHours: {
          enabled: byId('rule-quiet').checked,
          start: byId('rule-quiet-start').value || '22:00',
          end: byId('rule-quiet-end').value || '08:00'
        },
        ocrImages: byId('rule-ocr').checked,
        transcribeVoice: byId('rule-transcribe').checked
      },
      currentConfig().rules.findIndex((rule) => rule.id === base.id)
    )
  }

  async function persistRule(rule) {
    const collected = collectRule()
    if (JSON.stringify(collected) === JSON.stringify(rule)) return false
    const config = currentConfig()
    const index = config.rules.findIndex((item) => item.id === collected.id)
    if (index >= 0) config.rules[index] = collected
    else config.rules.push(collected)
    state.context.config = rules.normalizeConfig(config)
    await C.saveConfig(state.context.config)
    renderRuleList()
    return true
  }

  async function saveRule() {
    if (!currentRule()) {
      C.toast('请先新建一条规则', 'error')
      return
    }
    try {
      const saved = await persistRule(currentRule())
      C.toast(saved ? '规则已保存' : '规则没有变化')
      fillEditor(currentRule())
    } catch (error) {
      C.toast(C.describeError(error), 'error')
    }
  }

  async function createRule() {
    if (currentRule()) await persistRule(currentRule())
    const config = currentConfig()
    if (config.rules.length >= rules.MAX_RULES) {
      C.toast(`最多 ${rules.MAX_RULES} 条规则`, 'error')
      return
    }
    const rule = rules.createDefaultRule({ id: `rule-${Date.now().toString(36)}`, name: `规则 ${config.rules.length + 1}` })
    config.rules.push(rule)
    state.context.config = rules.normalizeConfig(config)
    state.selectedRuleId = rule.id
    await C.saveConfig(state.context.config)
    renderRuleList()
    fillEditor(rule)
    byId('editor').scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  async function duplicateRule() {
    const source = currentRule()
    if (!source) return
    await persistRule(source)
    const config = currentConfig()
    const copy = { ...collectRule(), id: `rule-${Date.now().toString(36)}`, name: `${source.name} 副本`.slice(0, 40) }
    config.rules.push(copy)
    state.context.config = rules.normalizeConfig(config)
    state.selectedRuleId = copy.id
    await C.saveConfig(state.context.config)
    renderRuleList()
    fillEditor(currentRule())
    C.toast('已复制规则')
  }

  async function deleteRule() {
    const rule = currentRule()
    if (!rule) return
    const config = currentConfig()
    config.rules = config.rules.filter((item) => item.id !== rule.id)
    state.context.config = rules.normalizeConfig(config)
    state.selectedRuleId = config.rules.length ? config.rules[0].id : ''
    await C.saveConfig(state.context.config)
    renderRuleList()
    fillEditor(currentRule())
    C.toast('已删除规则')
  }

  function fillFocusChecks() {
    const mount = byId('focus-checks')
    mount.replaceChildren(
      ...rules.FOCUS_KEYS.map((key) =>
        C.el('label', { class: 'check' }, C.el('input', { type: 'checkbox', value: key }), rules.FOCUS_LABELS[key])
      )
    )
  }

  function fillDryGroups() {
    const select = byId('dry-group')
    const current = select.value
    select.replaceChildren(C.el('option', { value: '' }, '请选择群聊'))
    for (const group of state.groups) {
      select.append(C.el('option', { value: group.id }, C.groupName(currentConfig(), group.id)))
    }
    if (current) select.value = current
  }

  async function runTest() {
    const text = byId('test-text').value.trim()
    const mount = byId('test-result')
    mount.replaceChildren(C.el('p', { class: 'muted' }, '判断中…'))
    try {
      const result = await C.bridge.callBackground('rules.test', {
        rule: collectRule(),
        text,
        useAi: byId('test-ai').checked,
        mentionsMe: byId('test-mention').checked
      })
      const ai = result.aiUsed || result.reasonCode === 'ai' || result.reasonCode === 'ai-not-important'
      mount.replaceChildren(
        C.el(
          'div',
          { class: 'result-box' },
          C.el('p', {}, C.el('strong', { text: result.hit ? '命中' : '未命中' }), ' ', C.el('span', { class: `badge ${result.level}`, text: C.LEVEL_LABELS[result.level] || result.level }), ` · 耗时 ${result.elapsedMs} ms`),
          C.el('p', { text: `命中关键词：${result.matchedKeywords.length ? result.matchedKeywords.join('、') : '无'}` }),
          result.excluded ? C.el('p', { class: 'muted', text: `被排除词拦截：${result.excludedBy.join('、')}` }) : null,
          C.el('p', { text: `文字来源：${C.SOURCE_LABELS[result.source] || '未命中'}` }),
          ai
            ? C.el('div', {}, C.el('p', { text: `AI 判定：${result.important === false || result.reasonCode === 'ai-not-important' ? '不重要' : '重要'} · ${result.categoryLabel || result.category || ''}` }), C.el('p', { text: `原因：${result.reason || '—'}` }), result.title ? C.el('p', { text: `标题：${result.title}` }) : null, result.announcement === 'inferred' ? C.el('p', { class: 'muted', text: 'AI 推断为公告/通知（内容推断，非微信原生公告）' }) : null)
            : result.reasonCode.startsWith('ai-')
              ? C.el('p', { class: 'muted', text: `AI 未参与判断：${C.REASON_LABELS[result.reasonCode] || result.reasonCode}` })
              : null
        )
      )
    } catch (error) {
      mount.replaceChildren(C.el('div', { class: 'banner error' }, C.describeError(error)))
    }
  }

  function renderDryResult(job) {
    const mount = byId('dry-result')
    if (job.status === 'running') {
      mount.replaceChildren(
        C.el('p', { class: 'muted', text: `试运行中… ${job.progress || 0}%` }),
        C.el('div', { class: 'progress' }, C.el('span', { style: `width:${job.progress || 0}%` }))
      )
      return
    }
    if (job.status === 'failed' || job.status === 'missing') {
      mount.replaceChildren(C.el('div', { class: 'banner error' }, job.error || '任务已失效，请重新开始'))
      return
    }
    const result = job.result
    const row = C.el(
      'div',
      { class: 'result-box' },
      C.el('p', {}, C.el('strong', { text: `预计识别 ${result.hitCount} 条重要消息` }), ` · 读取 ${result.totalMessages} 条消息（文字 ${result.textMessages}）`),
      C.el('p', { class: 'muted', text: `已在收件箱 ${result.alreadyInInbox} 条 · 图片识别 ${result.mediaResolved.ocrOk} 成功 / ${result.mediaResolved.ocrFailed} 失败 · 语音转写 ${result.mediaResolved.transcribeOk} 成功 / ${result.mediaResolved.transcribeFailed} 失败 / ${result.mediaResolved.pending} 未就绪` }),
      C.el('p', { class: 'muted', text: `AI 调用 ${result.aiCalls} 次${result.aiBudgetReached ? '（已到试运行上限）' : ''}${result.useAi ? '' : '（未启用 AI）'}` }),
      result.truncated ? C.el('p', { class: 'muted', text: '消息数量超过试运行上限，结果只覆盖已读取部分。' }) : null,
      result.hitsTruncated ? C.el('p', { class: 'muted', text: `命中较多，仅展示前 ${result.hits.length} 条。` }) : null,
      C.el('p', { class: 'hint', text: result.coverageNote })
    )
    if (result.hits.length === 0) {
      row.append(C.el('div', { class: 'empty' }, '所选时间窗内没有命中任何规则。'))
    } else {
      row.append(
        C.el(
          'div',
          { class: 'list', style: 'margin-top:10px' },
          result.hits.map((hit) =>
            C.el(
              'div',
              { class: 'item', style: 'cursor:default' },
              C.el('div', {}, C.el('span', { class: `badge ${hit.level}`, text: C.LEVEL_LABELS[hit.level] || hit.level })),
              C.el(
                'div',
                {},
                C.el('div', { class: 'item-title', text: hit.title || hit.text || '（无文字）' }),
                C.el('div', { class: 'item-meta', text: `${hit.senderName || '未知发送者'} · ${C.TYPE_LABELS[hit.type] || hit.type} · ${C.formatTime(hit.timestamp)}` }),
                C.el('div', { class: 'chips', style: 'margin-top:4px' }, [...hit.rules, ...hit.matchedKeywords].map((text) => C.el('span', { class: 'chip', text })))
              )
            )
          )
        )
      )
    }
    mount.replaceChildren(row)
  }

  async function startDryRun() {
    const conversationId = byId('dry-group').value
    if (!conversationId) {
      C.toast('请选择要试运行的群聊', 'error')
      return
    }
    const button = byId('dry-btn')
    button.disabled = true
    clearInterval(state.dryPollTimer)
    try {
      const job = await C.bridge.callBackground('dryRun.start', {
        conversationId,
        hours: Number(byId('dry-hours').value),
        rule: collectRule(),
        useAi: byId('dry-ai').checked
      })
      state.dryPollTimer = setInterval(async () => {
        try {
          const latest = await C.bridge.callBackground('dryRun.status', { jobId: job.id })
          renderDryResult(latest)
          if (latest.status !== 'running') {
            clearInterval(state.dryPollTimer)
            button.disabled = false
          }
        } catch (error) {
          clearInterval(state.dryPollTimer)
          button.disabled = false
          byId('dry-result').replaceChildren(C.el('div', { class: 'banner error' }, C.describeError(error)))
        }
      }, 1000)
      renderDryResult(job)
    } catch (error) {
      button.disabled = false
      byId('dry-result').replaceChildren(C.el('div', { class: 'banner error' }, C.describeError(error)))
    }
  }

  function fillSettings() {
    const settings = currentConfig().settings
    byId('set-enabled').checked = currentConfig().enabled
    byId('set-notify').checked = settings.notify
    byId('set-detailed').checked = settings.detailedNotification
    byId('set-ai-limit').value = settings.aiDailyLimit
    byId('set-ai-concurrency').value = settings.aiConcurrency
    byId('set-ai-rate').value = settings.aiPerRulePerMinute
    byId('set-vision').checked = settings.aiVisionEnabled
    byId('set-queue').value = settings.queueCapacity
    byId('set-inbox').value = settings.maxInboxRecords
    byId('set-retention').value = String(settings.retentionDays)
    const notifySelect = byId('set-notify-limit')
    notifySelect.replaceChildren(...[5, 10, 15, 20].map((value) => C.el('option', { value: String(value) }, `每分钟最多 ${value} 条`)))
    notifySelect.value = String(settings.maxNotificationsPerMinute)
    if (!notifySelect.value) notifySelect.value = '15'
  }

  async function saveSettings() {
    if (currentRule()) await persistRule(currentRule())
    const config = currentConfig()
    config.enabled = byId('set-enabled').checked
    config.settings = {
      ...config.settings,
      notify: byId('set-notify').checked,
      detailedNotification: byId('set-detailed').checked,
      aiDailyLimit: Number(byId('set-ai-limit').value),
      aiConcurrency: Number(byId('set-ai-concurrency').value),
      aiPerRulePerMinute: Number(byId('set-ai-rate').value),
      aiVisionEnabled: byId('set-vision').checked,
      queueCapacity: Number(byId('set-queue').value),
      maxInboxRecords: Number(byId('set-inbox').value),
      retentionDays: Number(byId('set-retention').value),
      maxNotificationsPerMinute: Number(byId('set-notify-limit').value)
    }
    try {
      const result = await C.saveConfig(config)
      state.context.config = result.config
      fillSettings()
      C.toast(result.backgroundAvailable ? '设置已保存' : '设置已保存，扩展启用后生效')
    } catch (error) {
      C.toast(C.describeError(error), 'error')
    }
  }

  function renderBanners() {
    const mount = byId('banners')
    mount.replaceChildren()
    const context = state.context
    if (!context.backgroundAvailable) {
      C.renderBanner(mount, 'error', `${C.describeError(context.backgroundError)}。规则可以编辑保存，但测试与试运行需要后台运行。`)
    }
    if (state.groups.length === 0) {
      C.renderBanner(mount, 'warn', emptyGroupsMessage())
    }
    const capability = context.capability
    if (capability && capability.ai && !capability.ai.configured) {
      C.renderBanner(mount, '', '尚未配置 AI：关键词模式可正常使用，AI 模式规则不会生效。')
    }
  }

  function bindEvents() {
    byId('save-rule-btn').addEventListener('click', () => void saveRule())
    byId('new-rule-btn').addEventListener('click', () => void createRule())
    byId('duplicate-btn').addEventListener('click', () => void duplicateRule())
    byId('delete-btn').addEventListener('click', () => void deleteRule())
    byId('save-settings-btn').addEventListener('click', () => void saveSettings())
    byId('test-btn').addEventListener('click', () => void runTest())
    byId('dry-btn').addEventListener('click', () => void startDryRun())
    byId('rule-mode').addEventListener('change', syncSectionVisibility)
    byId('rule-name').addEventListener('input', (event) => {
      byId('editor-title').textContent = event.target.value || '新规则'
    })
    byId('group-search').addEventListener('input', renderGroupPicker)
    byId('add-group-btn').addEventListener('click', () => {
      const id = byId('manual-group').value.trim()
      if (!id) return
      if (!state.groups.some((group) => group.id === id)) {
        const known = C.groupName(currentConfig(), id)
        state.groups.push({ id, name: known === id ? id : known })
      }
      toggleGroup(id, true)
      byId('manual-group').value = ''
      fillDryGroups()
    })
    window.addEventListener('pagehide', () => clearInterval(state.dryPollTimer))
  }

  async function boot() {
    C.renderTopbar('rules', {})
    fillFocusChecks()
    try {
      state.context = await C.loadContext()
      try {
        state.groups = await C.bridge.listGroups()
      } catch {
        state.groups = []
      }
      await C.syncGroupNames(state.groups, state.context.config, state.context.backgroundAvailable)
      state.context.config = rules.normalizeConfig({ ...state.context.config, groupNames: { ...state.context.config.groupNames, ...Object.fromEntries(state.groups.map((group) => [group.id, group.name])) } })
      const enabledRules = state.context.config.rules
      state.selectedRuleId = enabledRules.length ? enabledRules[0].id : ''
      renderRuleList()
      fillEditor(currentRule())
      fillSettings()
      fillDryGroups()
      renderBanners()
      bindEvents()
    } catch (error) {
      C.renderBanner(byId('banners'), 'error', C.describeError(error))
    }
  }

  void boot()
})()
