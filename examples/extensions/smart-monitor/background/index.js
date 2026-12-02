'use strict'

/**
 * 重要消息监控后台入口：装配引擎，注册消息事件与页面请求处理器。
 *
 * 只读监控：不申请任何微信发送权限，这里没有任何发送调用。
 */

const { createEngine } = require('../lib/engine')
const { runDryRun } = require('../lib/dry-run')
const { JobRegistry } = require('../lib/jobs')
const { LEVELS, MESSAGE_TYPES } = require('../lib/rules')

const DRY_RUN_HOURS = [1, 6, 24]
const MAX_QUERY_LENGTH = 100
const INBOX_STATUSES = ['new', 'done', 'ignored']

function text(value, maxLength) {
  return String(value == null ? '' : value).trim().slice(0, maxLength)
}

/** 页面请求处理器统一入口：参数收敛后调用，异常交给宿主转成可读错误。 */
function registerPageHandlers(tm, handlers) {
  for (const [method, handler] of Object.entries(handlers)) {
    tm.page.onRequest(method, async (params) => handler(params && typeof params === 'object' ? params : {}))
  }
}

module.exports = async function activate(tm) {
  const engine = createEngine({ tm, dataDir: tm.extension.dataDir })
  const jobs = new JobRegistry()

  try {
    await engine.refreshConfig(true)
  } catch {
    // 配置读取失败时沿用默认配置：没有任何规则选择了群，因此不会处理消息。
  }
  engine.prune()
  void engine.refreshCapabilities(true)

  tm.events.on('message.received', engine.onEvent)

  const pruneTimer = setInterval(() => engine.prune(), 60 * 60 * 1000)
  if (typeof pruneTimer.unref === 'function') pruneTimer.unref()
  process.on('exit', () => engine.flush())

  async function runDryRunJob(jobId, params) {
    try {
      const result = await runDryRun({
        tm,
        config: engine.getConfig(),
        inbox: engine.inbox,
        judge: engine.judge,
        params,
        now: () => Date.now(),
        onProgress: (progress) => jobs.update(jobId, { progress })
      })
      jobs.finish(jobId, result)
    } catch (error) {
      jobs.fail(jobId, error)
    }
  }

  registerPageHandlers(tm, {
    'config.get': async () => ({
      config: engine.getConfig(),
      capability: await engine.refreshCapabilities()
    }),

    'config.save': async (params) => {
      if (!params.config || typeof params.config !== 'object') throw new Error('配置格式不正确')
      return { config: await engine.saveConfig(params.config) }
    },

    'groups.cacheNames': async (params) => ({ groupNames: await engine.cacheGroupNames(params.names) }),

    'status.get': async () => {
      await engine.syncNotificationReadState()
      return engine.status()
    },

    'inbox.list': async (params) => {
      await engine.syncNotificationReadState()
      const page = engine.inbox.list({
        conversationId: text(params.conversationId, 128),
        level: LEVELS.includes(params.level) ? params.level : '',
        type: MESSAGE_TYPES.includes(params.type) ? params.type : '',
        read: typeof params.read === 'boolean' ? params.read : undefined,
        status: INBOX_STATUSES.includes(params.status) ? params.status : '',
        query: text(params.query, MAX_QUERY_LENGTH),
        unreadFirst: params.unreadFirst !== false,
        offset: Number(params.offset) || 0,
        limit: Number(params.limit) || 20
      })
      return {
        items: page.items.map(engine.toSummary),
        total: page.total,
        offset: page.offset,
        limit: page.limit,
        unread: engine.inbox.unreadCount()
      }
    },

    'inbox.detail': async (params) => {
      await engine.syncNotificationReadState(true)
      const record = engine.inbox.get(text(params.id, 128))
      if (!record) throw new Error('这条记录已不存在')
      return engine.toDetail(record)
    },

    'inbox.markRead': async (params) => {
      const ids = Array.isArray(params.ids) ? params.ids.map((id) => text(id, 128)) : []
      return { changed: engine.markInboxRead({ all: params.all === true, ids }) }
    },

    'inbox.setStatus': async (params) => ({
      item: engine.markInboxStatus(params.id, text(params.status, 16))
    }),

    'inbox.delete': async (params) => engine.deleteRecord(params.id),

    'inbox.clear': async () => engine.clearInbox(),

    'inbox.preview': async (params) => engine.previewImage(params.id),

    'rules.test': async (params) => engine.testRules(params),

    'dryRun.start': async (params) => {
      const conversationId = text(params.conversationId, 128)
      if (!conversationId) throw new Error('请选择要试运行的群聊')
      const hours = DRY_RUN_HOURS.includes(Number(params.hours)) ? Number(params.hours) : 1
      const job = jobs.create('dryRun', { conversationId, hours })
      void runDryRunJob(job.id, {
        conversationId,
        hours,
        rule: params.rule && typeof params.rule === 'object' ? params.rule : null,
        ruleIds: Array.isArray(params.ruleIds) ? params.ruleIds.map(String) : [],
        useAi: params.useAi === true
      })
      return job
    },

    'dryRun.status': async (params) => jobs.get(text(params.jobId, 64)) || { status: 'missing' },

    'logs.list': async (params) =>
      engine.runLog.list({
        level: text(params.level, 16),
        offset: Number(params.offset) || 0,
        limit: Number(params.limit) || 50
      })
  })

  tm.log.info('重要消息监控已启动')
  return { engine, jobs }
}
