'use strict'

/** 自定义 AI 晨报后台：注册页面请求处理器与自动化动作；页面请求有超时，长任务一律以 job 启动后轮询。 */

const fs = require('node:fs')
const path = require('node:path')
const { normalizeTask, newTaskId, normalizeTemplate, resolveTimeRange } = require('../lib/config')
const { computeNextRunAt, describeSchedule } = require('../lib/scheduler')
const { composeDigest } = require('../lib/templates')
const { createDigestService } = require('../lib/digest-service')

const PREVIEW_PREFIX = 'preview-'
/** 预览图只保留最近几张，避免反复调模板把私有目录撑大。 */
const PREVIEW_KEEP = 6
const MAX_PREVIEW_HEIGHT = 16_000

function errorWithCode(message, code) {
  const error = new Error(message)
  error.code = code
  return error
}

function requireObject(params) {
  return params && typeof params === 'object' && !Array.isArray(params) ? params : {}
}

module.exports = function activate(tm) {
  const service = createDigestService({ tm })

  async function saveTasks(params) {
    const state = await service.loadTaskStore()
    const rawTask = params.task
    if (!rawTask || typeof rawTask !== 'object') throw errorWithCode('缺少任务内容', 'INVALID_REQUEST')
    const existing = state.tasks.find((task) => task.id === rawTask.id)
    const now = Date.now()
    const task = normalizeTask(
      {
        ...rawTask,
        id: existing ? existing.id : newTaskId(now),
        createdAt: existing ? existing.createdAt : now
      },
      now
    )
    task.updatedAt = now
    if (existing) state.tasks = state.tasks.map((item) => (item.id === task.id ? task : item))
    else state.tasks.push(task)
    state.activeTaskId = task.id
    await service.saveTaskStore(state)
    return { state, task }
  }

  async function deleteTask(params) {
    const state = await service.loadTaskStore()
    const id = String(params.taskId || '')
    if (!state.tasks.some((task) => task.id === id)) throw errorWithCode('任务不存在', 'TASK_NOT_FOUND')
    state.tasks = state.tasks.filter((task) => task.id !== id)
    if (state.activeTaskId === id) state.activeTaskId = state.tasks[0] ? state.tasks[0].id : null
    await service.saveTaskStore(state)
    return { state }
  }

  /** 用最近一次晨报保存的模板数据即时预览模板改动，不重新查询消息与调用 AI。 */
  async function renderPreview(params) {
    const digest = await service.getDigest(String(params.digestId || ''))
    if (!digest || !digest.templateData) {
      throw errorWithCode('请先生成一次晨报，再用它的数据预览模板', 'DIGEST_NOT_FOUND')
    }
    const templateConfig = normalizeTemplate(params.template)
    const annotations = new Map(
      (Array.isArray(digest.templateData.annotations) ? digest.templateData.annotations : []).map((entry, index) => [
        String(index),
        { kind: entry.kind, text: entry.text, status: 'ok' }
      ])
    )
    const plan = composeDigest(templateConfig, { ...digest.templateData, annotations })
    const rendered = await tm.render.htmlToImage({
      html: plan.renderPart(0, Math.max(1, plan.sectionCount), ''),
      css: plan.css,
      // 文件名必须跨进程唯一：宿主不会覆盖已存在的渲染结果，复用序号会让预览一直停在旧图。
      fileName: `${PREVIEW_PREFIX}${digest.id}-${Date.now().toString(36)}.png`,
      width: templateConfig.width,
      maxHeight: MAX_PREVIEW_HEIGHT,
      backgroundColor: '#ffffff',
      timeoutMs: 30_000
    })
    try {
      const renderedDir = path.join(tm.extension.dataDir, 'rendered')
      const entries = (await fs.promises.readdir(renderedDir)).filter((name) => name.startsWith(PREVIEW_PREFIX))
      const stats = await Promise.all(
        entries.map(async (name) => {
          const full = path.join(renderedDir, name)
          const stat = await fs.promises.stat(full).catch(() => null)
          return { full, mtime: stat ? stat.mtimeMs : 0 }
        })
      )
      stats.sort((left, right) => left.mtime - right.mtime)
      for (const entry of stats.slice(0, Math.max(0, stats.length - PREVIEW_KEEP))) {
        await fs.promises.unlink(entry.full).catch(() => undefined)
      }
    } catch {
      // 旧预览清理失败只影响磁盘占用，不影响本次预览。
    }
    return {
      previewUrl: rendered.previewUrl || '',
      width: rendered.width,
      height: rendered.height,
      pixelWidth: rendered.pixelWidth || rendered.width,
      pixelHeight: rendered.pixelHeight || rendered.height,
      bytes: rendered.bytes,
      truncated: rendered.height >= MAX_PREVIEW_HEIGHT - 8,
      templateId: plan.templateId,
      fallback: plan.fallback,
      warnings: plan.warnings,
      sectionCount: plan.sectionCount
    }
  }

  const handlers = {
    'tasks.get': async () => service.loadTaskStore(),
    'tasks.save': saveTasks,
    'tasks.delete': deleteTask,
    'tasks.setActive': async (params) => {
      const state = await service.loadTaskStore()
      const id = String(params.taskId || '')
      if (state.tasks.some((task) => task.id === id)) state.activeTaskId = id
      await service.saveTaskStore(state)
      return { state }
    },
    'digest.start': async (params) => {
      const taskId = String(params.taskId || '')
      const started = await service.startGeneration({ taskId, trigger: params.trigger === 'schedule' ? 'schedule' : 'manual' })
      const task = await service.getTask(taskId)
      const range = resolveTimeRange(task.range, Date.now())
      return { ...started, range: { startTime: range.startTime, endTime: range.endTime, label: range.label } }
    },
    'job.get': async (params) => ({ job: service.getJob(String(params.jobId || '')) }),
    'job.cancel': async (params) => service.cancelJob(String(params.jobId || '')),
    'digest.list': async (params) => service.listDigests({ offset: params.offset, limit: params.limit, taskId: params.taskId }),
    'digest.get': async (params) => ({ digest: await service.getDigest(String(params.digestId || '')) }),
    'digest.delete': async (params) => service.deleteDigest(String(params.digestId || '')),
    'digest.export': async (params) => service.exportDigest(String(params.digestId || '')),
    'send.preview': async (params) => service.previewSend({ digestId: params.digestId, target: params.target }),
    'send.confirm': async (params) =>
      service.sendDigest({
        digestId: params.digestId,
        target: params.target,
        mode: params.mode,
        confirmed: params.confirmed === true,
        sendToken: params.sendToken
      }),
    'runs.list': async (params) => service.listRuns({ offset: params.offset, limit: params.limit }),
    'overview.get': async () => service.overview(),
    'template.render': renderPreview,
    'schedule.next': async (params) => ({
      nextRunAt: computeNextRunAt(params.schedule || {}),
      description: describeSchedule(params.schedule || {})
    }),
    'notifications.markRead': async (params) => ({ result: await tm.notifications.markRead({ all: params.all !== false }) })
  }

  if (tm.page && typeof tm.page.onRequest === 'function') {
    for (const [method, handler] of Object.entries(handlers)) {
      tm.page.onRequest(method, async (params) => handler(requireObject(params)))
    }
  }

  const canAutomate = Boolean(
    tm.automation &&
    typeof tm.automation.registerAction === 'function' &&
    Array.isArray(tm.extension && tm.extension.permissions) &&
    tm.extension.permissions.includes('automation.action')
  )
  if (canAutomate) {
    tm.automation.registerAction({
      id: 'morning-digest.generate',
      title: '生成自定义 AI 晨报',
      description: '按当前选中的晨报任务在后台启动一次生成，立即返回任务编号',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '晨报任务 id；留空使用当前选中任务' }
        }
      },
      handler: async (input) => {
        const state = await service.loadTaskStore()
        const taskId = String(input.taskId || state.activeTaskId || '')
        if (!taskId) return { success: false, error: '没有可用的晨报任务' }
        const started = await service.startGeneration({ taskId, trigger: 'automation' })
        return { success: true, output: { jobId: started.jobId, status: 'started' } }
      }
    })
    tm.automation.registerAction({
      id: 'morning-digest.run-task',
      title: '按周期槽位生成晨报（幂等）',
      description: '同一任务同一 slotKey 只生成一次；供宿主定时触发器调用',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '晨报任务 id' },
          slotKey: { type: 'string', description: '周期槽位，如 YYYY-MM-DD' }
        },
        required: ['taskId', 'slotKey']
      },
      handler: async (input) => {
        const result = await service.runScheduledSlot({ taskId: input.taskId, slotKey: input.slotKey })
        return { success: true, output: result }
      }
    })
  }

  tm.log.info('自定义 AI 晨报已启动')
}
