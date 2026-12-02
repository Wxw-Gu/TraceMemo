'use strict'

/** 晨报编排：任务读取 → 分页统计 → 媒体识别 → AI 分析 → 分段渲染 → 历史落盘 → 通知；发送只在显式确认后发生。 */

const crypto = require('node:crypto')
const { normalizeTaskStore, resolveTimeRange, clampString } = require('./config')
const { queryAllMessages, computeStats, formatRangeLabel, throwIfAborted } = require('./message-fetcher')
const { processMedia } = require('./media-pipeline')
const { analyzeDigest } = require('./ai-analyst')
const { composeDigest } = require('./templates')
const { renderDigestImages } = require('./renderer')
const { createHistoryStore } = require('./history-store')
const { checkSendCapability, resolveTarget, sendDigestParts } = require('./send')
const { computeNextRunAt } = require('./scheduler')

const TASKS_KEY = 'tasks'
const LAST_DIGEST_KEY = 'lastDigestId'
const DEFAULT_JOB_TIMEOUT_MS = 10 * 60 * 1000
const MAX_JOBS = 50
/** 历史保留：条数与天数任一超限即清理，避免私有目录无限增长。 */
const RETENTION = Object.freeze({ maxDigests: 60, maxAgeDays: 30 })

const STAGE_PROGRESS = Object.freeze({ querying: 5, media: 35, ai: 70, rendering: 85, saving: 95, done: 100 })

function newDigestId(timestamp) {
  return `dg_${timestamp.toString(36)}_${crypto.randomBytes(3).toString('hex')}`
}

function newRunId(timestamp) {
  return `run_${timestamp.toString(36)}_${crypto.randomBytes(2).toString('hex')}`
}

function toDateLabel(timestamp) {
  const date = new Date(timestamp)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function errorInfo(error) {
  return {
    code: (error && error.code) || '',
    message: error instanceof Error ? error.message : String(error)
  }
}

function summaryOf(digest) {
  return {
    id: digest.id,
    taskId: digest.taskId,
    taskName: digest.taskName,
    groupId: digest.groupId,
    groupName: digest.groupName,
    trigger: digest.trigger,
    generatedAt: digest.generatedAt,
    rangeLabel: digest.range.label,
    dateLabel: digest.range.dateLabel,
    startTime: digest.range.startTime,
    endTime: digest.range.endTime,
    totalMessages: digest.stats.total,
    activeMembers: digest.stats.activeMembers,
    headline: (digest.analysis && digest.analysis.headline) || '',
    aiModel: digest.ai.model,
    aiChunks: digest.ai.chunks,
    templateId: digest.render.templateId,
    parts: digest.render.parts.length,
    thumbUrl: (digest.render.parts[0] && digest.render.parts[0].previewUrl) || '',
    bytes: digest.render.parts.reduce((sum, part) => sum + (part.bytes || 0), 0),
    elapsedMs: digest.timing.elapsedMs,
    sendStatus: digest.send.status,
    sendMode: digest.send.mode || '',
    coverage: {
      mediaFailed: digest.coverage.mediaFailed,
      voicePending: digest.coverage.voicePending,
      truncated: digest.coverage.truncated
    }
  }
}

function buildCoverage(queried, stats, mediaStats) {
  return {
    totalMessages: queried.messages.length,
    textProcessed: stats.textMessages,
    processed: stats.textMessages + mediaStats.images.succeeded + mediaStats.voices.transcribed,
    mediaAttempted: mediaStats.images.attempted + mediaStats.voices.attempted,
    mediaSucceeded: mediaStats.images.succeeded + mediaStats.voices.transcribed,
    mediaFailed: mediaStats.images.failed + mediaStats.voices.failed,
    mediaSkipped: mediaStats.images.skipped + mediaStats.voices.skipped,
    voicePending: mediaStats.voices.pending,
    truncated: queried.truncated,
    truncatedReason: queried.truncatedReason || ''
  }
}

function createDigestService(options) {
  const tm = options.tm
  const store = options.store || createHistoryStore({ dataDir: tm.extension.dataDir })
  const now = options.now || (() => Date.now())
  const jobTimeoutMs = options.jobTimeoutMs || DEFAULT_JOB_TIMEOUT_MS
  const retention = { ...RETENTION, ...(options.retention || {}) }
  const jobs = new Map()
  const runningByTask = new Map()

  function granted() {
    return Array.isArray(tm.extension && tm.extension.permissions) ? tm.extension.permissions : []
  }

  async function logRun(entry) {
    try {
      await store.appendRun({ id: newRunId(now()), at: now(), ...entry })
    } catch {
      // 运行记录写失败不能反向打断业务流程。
    }
  }

  async function notify(input) {
    if (!granted().includes('notifications.create')) return
    try {
      await tm.notifications.create(input)
    } catch (error) {
      tm.log.warn(`晨报通知写入失败：${errorInfo(error).message}`)
    }
  }

  async function loadTaskStore() {
    const raw = await tm.storage.get(TASKS_KEY).catch(() => null)
    return normalizeTaskStore(raw, now())
  }

  async function saveTaskStore(state) {
    await tm.storage.set(TASKS_KEY, state)
  }

  async function getTask(taskId) {
    const state = await loadTaskStore()
    return state.tasks.find((task) => task.id === taskId) || null
  }

  function publicJob(job) {
    return {
      id: job.id,
      taskId: job.taskId,
      taskName: job.taskName,
      trigger: job.trigger,
      status: job.status,
      stage: job.stage,
      progress: job.progress,
      message: job.message,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt || null,
      digestId: job.digestId || null,
      error: job.error || null,
      result: job.result || null
    }
  }

  function setStage(job, stage, message, progress) {
    job.stage = stage
    job.message = message
    job.progress = progress === undefined ? STAGE_PROGRESS[stage] : progress
  }

  async function generate(job, task) {
    const signal = job.abort
    const timing = {}
    let digest = null
    try {
      const range = resolveTimeRange(task.range, now())
      setStage(job, 'querying', '正在分页读取消息…')
      throwIfAborted(signal)
      let started = Date.now()
      const queried = await queryAllMessages(tm, {
        conversationId: task.groupId,
        startTime: range.startTime,
        endTime: range.endTime,
        signal
      })
      timing.queryMs = Date.now() - started
      const stats = computeStats(queried.messages)

      setStage(job, 'media', `已读取 ${queried.messages.length} 条消息，正在识别图片与语音…`)
      started = Date.now()
      const hasMedia = queried.messages.some((message) => message.type === 'image' || message.type === 'voice')
      const media = hasMedia
        ? await processMedia(tm, queried.messages, task.analysis, {
            grantedPermissions: granted(),
            signal,
            onProgress: ({ processed, total }) =>
              setStage(job, 'media', `媒体识别 ${processed}/${total}`, STAGE_PROGRESS.media + Math.round((25 * processed) / Math.max(1, total)))
          })
        : { annotations: new Map(), stats: { images: { total: 0, skipped: 0, attempted: 0, succeeded: 0, failed: 0 }, voices: { total: 0, skipped: 0, attempted: 0, transcribed: 0, pending: 0, failed: 0 }, vision: { enabled: false, attempted: 0, succeeded: 0, failed: 0 }, ocr: { attempted: 0, succeeded: 0, failed: 0 } } }
      timing.mediaMs = Date.now() - started

      setStage(job, 'ai', 'AI 正在分析…')
      started = Date.now()
      let analysis = null
      let analysisNote = ''
      let aiModel = ''
      let aiChunks = 0
      if (queried.messages.length === 0) {
        analysisNote = '统计时段内没有消息，无需 AI 分析'
      } else {
        try {
          const result = await analyzeDigest(tm, {
            messages: queried.messages,
            annotations: media.annotations,
            stats,
            mediaStats: media.stats,
            content: task.content,
            grantedPermissions: granted(),
            signal
          })
          analysis = result.analysis
          aiModel = result.model
          aiChunks = result.chunks
        } catch (error) {
          if (error && error.code === 'CANCELLED') throw error
          const info = errorInfo(error)
          analysisNote =
            info.code === 'AI_PERMISSION_DENIED'
              ? '扩展未获得 AI 分析权限，热点、通知与链接改由规则识别'
              : info.code === 'AI_NO_CONTENT'
                ? '没有可供 AI 分析的文字内容，热点、通知与链接改由规则识别'
                : `AI 分析不可用（${info.code || info.message}），热点、通知与链接改由规则识别`
          tm.log.warn(`晨报 AI 分析降级：${info.code || ''} ${clampString(info.message, 120)}`)
        }
      }
      timing.aiMs = Date.now() - started

      setStage(job, 'rendering', '正在渲染长图…')
      started = Date.now()
      const generatedAt = now()
      const coverage = buildCoverage(queried, stats, media.stats)
      const data = {
        title: task.template.title,
        subtitle: task.template.subtitle,
        groupName: task.groupName,
        showGroupName: task.content.showGroupName,
        showMemberNames: task.content.showMemberNames,
        dateLabel: toDateLabel(range.endTime),
        rangeLabel: formatRangeLabel(range.startTime, range.endTime),
        generatedAtLabel: new Date(generatedAt).toLocaleString('zh-CN', { hour12: false }),
        stats,
        mediaStats: media.stats,
        annotations: media.annotations,
        analysis,
        analysisNote,
        modules: task.content.modules,
        coverage,
        footerNote: task.template.footerNote
      }
      const plan = composeDigest(task.template, data)
      const rendered = await renderDigestImages(tm, {
        plan,
        width: task.template.width,
        stem: job.id,
        onProgress: ({ renderCount }) => setStage(job, 'rendering', `正在渲染长图（第 ${renderCount} 次）…`)
      })
      timing.renderMs = Date.now() - started
      throwIfAborted(signal)

      setStage(job, 'saving', '正在保存历史记录…')
      // 模板预览复用这份数据快照；annotations 是 Map，落盘只保留成功项的文本。
      const annotationsList = Array.from(media.annotations.values())
        .filter((entry) => entry.status === 'ok' && entry.text)
        .slice(-8)
        .map((entry) => ({ kind: entry.kind, text: entry.text }))
      digest = {
        id: newDigestId(generatedAt),
        taskId: task.id,
        taskName: task.name,
        groupId: task.groupId,
        groupName: task.groupName,
        trigger: job.trigger,
        slotKey: job.slotKey || null,
        generatedAt,
        range: {
          preset: task.range.preset,
          startTime: range.startTime,
          endTime: range.endTime,
          label: range.label,
          dateLabel: data.dateLabel
        },
        stats: {
          total: stats.total,
          textMessages: stats.textMessages,
          selfMessages: stats.selfMessages,
          activeMembers: stats.activeMembers,
          byType: stats.byType,
          peakHour: stats.peakHour
        },
        media: media.stats,
        templateData: { ...data, annotations: annotationsList },
        analysis,
        analysisNote,
        ai: { model: aiModel, chunks: aiChunks, configured: Boolean(analysis) },
        coverage,
        render: {
          templateId: plan.templateId,
          fallback: plan.fallback,
          warnings: plan.warnings,
          parts: rendered.parts.map((part) => ({
            path: part.path,
            previewUrl: part.previewUrl,
            width: part.width,
            height: part.height,
            pixelWidth: part.pixelWidth,
            pixelHeight: part.pixelHeight,
            deviceScaleFactor: part.deviceScaleFactor,
            bytes: part.bytes,
            unresolved: Boolean(part.unresolved)
          })),
          split: rendered.split,
          unresolvedOverflow: rendered.unresolvedOverflow
        },
        timing: { elapsedMs: Date.now() - job.startedAt, ...timing },
        send: { status: 'none', at: null, target: null, mode: '', error: null }
      }
      digest.timing.elapsedMs = Date.now() - job.startedAt
      await store.appendDigest(digest, summaryOf(digest))
      await tm.storage.set(LAST_DIGEST_KEY, digest.id).catch(() => undefined)
      if (job.trigger === 'schedule' && job.slotKey) {
        await store.setSlot(task.id, job.slotKey, { digestId: digest.id, status: 'generated', at: now() })
      }
      setStage(job, 'done', '晨报已生成', 100)

      if (job.trigger === 'schedule' && task.schedule.autoSend) {
        await sendDigest({
          digestId: digest.id,
          target: task.schedule.target || 'group',
          mode: 'auto',
          confirmed: true
        }).catch((error) => logRun({ type: 'send', status: 'failed', taskId: task.id, digestId: digest.id, message: errorInfo(error).message, errorCode: errorInfo(error).code }))
      }

      const headline = analysis && analysis.headline ? analysis.headline : '点击查看晨报'
      await notify({
        title: `晨报已生成 · ${task.groupName || task.name}`,
        body: `${headline}（${stats.total} 条消息 / ${stats.activeMembers} 位成员${rendered.split ? ` / ${rendered.parts.length} 段` : ''}）`,
        level: 'success',
        dedupeKey: `digest:${digest.id}:generated`,
        pageId: 'preview'
      })
      const removed = await store.applyRetention({ ...retention, now: now() }).catch(() => [])
      if (removed.length > 0) await logRun({ type: 'retention', status: 'success', message: `按保留策略清理 ${removed.length} 条历史晨报` })
      await logRun({
        type: 'generate',
        status: 'success',
        taskId: task.id,
        taskName: task.name,
        digestId: digest.id,
        elapsedMs: digest.timing.elapsedMs,
        message: `${stats.total} 条消息，媒体 ${coverage.mediaSucceeded} 成功 / ${coverage.mediaFailed} 失败 / ${coverage.voicePending} 待完成${coverage.truncated ? '，数据已截断' : ''}`
      })
      job.digestId = digest.id
      job.result = summaryOf(digest)
      job.status = 'done'
      job.finishedAt = now()
      return digest
    } catch (error) {
      const cancelled = error && error.code === 'CANCELLED'
      job.status = cancelled ? 'cancelled' : 'failed'
      job.error = errorInfo(error)
      job.message = cancelled ? '任务已取消' : `生成失败：${job.error.message}`
      job.finishedAt = now()
      await logRun({
        type: 'generate',
        status: cancelled ? 'cancelled' : 'failed',
        taskId: task.id,
        taskName: task.name,
        stage: job.stage,
        errorCode: job.error.code,
        message: job.error.message
      })
      if (!cancelled) {
        await notify({
          title: `晨报生成失败 · ${task.groupName || task.name}`,
          body: job.error.message,
          level: 'error',
          pageId: 'runs'
        })
      }
      return null
    }
  }

  async function startGeneration(input) {
    const taskId = String((input && input.taskId) || '').trim()
    const trigger = ['manual', 'schedule', 'automation'].includes(input && input.trigger) ? input.trigger : 'manual'
    const task = await getTask(taskId)
    if (!task) {
      const error = new Error('任务不存在或已删除')
      error.code = 'TASK_NOT_FOUND'
      throw error
    }
    if (!task.groupId) {
      const error = new Error('请先为任务选择群聊')
      error.code = 'GROUP_NOT_SELECTED'
      throw error
    }
    const running = runningByTask.get(taskId)
    if (running && running.status === 'running') return { jobId: running.id, reused: true }
    const timestamp = now()
    const job = {
      id: `job_${timestamp.toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
      taskId,
      taskName: task.name,
      trigger,
      slotKey: (input && input.slotKey) || null,
      status: 'running',
      stage: 'queued',
      progress: 0,
      message: '排队中',
      startedAt: timestamp,
      abort: { aborted: false }
    }
    jobs.set(job.id, job)
    while (jobs.size > MAX_JOBS) {
      const oldest = Array.from(jobs.values()).find((item) => item.status !== 'running')
      if (!oldest) break
      jobs.delete(oldest.id)
    }
    runningByTask.set(taskId, job)
    const timer = setTimeout(() => {
      job.abort.aborted = true
      job.timeout = true
    }, jobTimeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
    generate(job, task)
      .catch((error) => {
        job.status = 'failed'
        job.error = errorInfo(error)
        job.finishedAt = now()
      })
      .finally(() => {
        clearTimeout(timer)
        if (runningByTask.get(taskId) === job) runningByTask.delete(taskId)
      })
    return { jobId: job.id, reused: false }
  }

  function getJob(jobId) {
    const job = jobs.get(String(jobId || ''))
    return job ? publicJob(job) : null
  }

  function cancelJob(jobId) {
    const job = jobs.get(String(jobId || ''))
    if (!job) return { cancelled: false }
    if (job.status === 'running') {
      job.abort.aborted = true
      job.message = '正在取消…'
      return { cancelled: true }
    }
    return { cancelled: false }
  }

  /** 槽位幂等：同一任务同一周期只允许生成一次；重启、重试或多个触发器都落到同一条账本记录。 */
  async function runScheduledSlot(input) {
    const taskId = String((input && input.taskId) || '').trim()
    const slot = String((input && input.slotKey) || '').trim()
    if (!slot) {
      const error = new Error('缺少周期槽位')
      error.code = 'SLOT_REQUIRED'
      throw error
    }
    const task = await getTask(taskId)
    if (!task) {
      const error = new Error('任务不存在或已删除')
      error.code = 'TASK_NOT_FOUND'
      throw error
    }
    if (!task.schedule.enabled) return { skipped: 'schedule_disabled' }
    const existing = await store.getSlot(taskId, slot)
    if (existing) {
      await logRun({ type: 'schedule', status: 'success', taskId, message: `周期 ${slot} 已处理（${existing.status}），本次跳过` })
      return { skipped: 'already_processed', digestId: existing.digestId || null }
    }
    await store.setSlot(taskId, slot, { status: 'claimed', at: now() })
    return startGeneration({ taskId, trigger: 'schedule', slotKey: slot })
  }

  async function previewSend(input) {
    const digest = await store.getDigest(String((input && input.digestId) || ''))
    if (!digest) {
      const error = new Error('晨报不存在')
      error.code = 'DIGEST_NOT_FOUND'
      throw error
    }
    const capabilities = await tm.capabilities.get().catch(() => null)
    const capability = checkSendCapability(capabilities)
    const target = resolveTarget(String((input && input.target) || 'none'), digest, capabilities)
    return {
      capability: { ...capability, ...(capabilities && capabilities.send ? { message: capabilities.send.message } : {}) },
      target,
      parts: digest.render.parts.map((part) => ({ bytes: part.bytes, width: part.width, height: part.height })),
      digest: { id: digest.id, groupName: digest.groupName, rangeLabel: digest.range.label, send: digest.send }
    }
  }

  async function sendDigest(input) {
    if (!input || input.confirmed !== true) {
      const error = new Error('发送前需要用户明确确认')
      error.code = 'CONFIRMATION_REQUIRED'
      throw error
    }
    const digest = await store.getDigest(String(input.digestId || ''))
    if (!digest) {
      const error = new Error('晨报不存在')
      error.code = 'DIGEST_NOT_FOUND'
      throw error
    }
    const capabilities = await tm.capabilities.get().catch(() => null)
    const capability = checkSendCapability(capabilities)
    if (!capability.ok) {
      const error = new Error(capability.reason)
      error.code = capability.code
      throw error
    }
    const target = resolveTarget(String(input.target || 'none'), digest, capabilities)
    if (target.unavailable) {
      const error = new Error(target.reason)
      error.code = target.unavailable
      throw error
    }
    const mode = input.mode === 'auto' ? 'auto' : input.mode === 'test' ? 'test' : 'manual'
    const result = await sendDigestParts(tm, digest, target, { mode, sendToken: input.sendToken })
    digest.send = {
      status: result.status,
      at: now(),
      target: { type: target.type, label: target.label },
      mode,
      error: result.error || null
    }
    await store.appendDigest(digest, summaryOf(digest))
    const status = result.status === 'sent' ? 'success' : 'failed'
    await logRun({
      type: 'send',
      status,
      taskId: digest.taskId,
      digestId: digest.id,
      target: target.label,
      mode,
      message: result.status === 'sent' ? `已发送 ${result.sentParts.length} 张到 ${target.label}` : result.error
    })
    await notify({
      title: result.status === 'sent' ? `晨报已发送到 ${target.label}` : `晨报发送失败 · ${target.label}`,
      body: result.status === 'sent' ? digest.groupName : result.error,
      level: result.status === 'sent' ? 'success' : 'error',
      pageId: 'history'
    })
    return { status: result.status, target: { type: target.type, label: target.label }, sentParts: result.sentParts, error: result.error || null }
  }

  async function exportDigest(digestId) {
    const digest = await store.getDigest(String(digestId || ''))
    if (!digest) {
      const error = new Error('晨报不存在')
      error.code = 'DIGEST_NOT_FOUND'
      throw error
    }
    const files = await store.exportDigest(digest)
    await logRun({ type: 'export', status: 'success', taskId: digest.taskId, digestId: digest.id, message: `导出 ${files.length} 个文件` })
    return { files }
  }

  async function deleteDigest(digestId) {
    const digest = await store.getDigest(String(digestId || ''))
    const removed = await store.removeDigest(String(digestId || ''))
    if (removed && digest) await logRun({ type: 'delete', status: 'success', taskId: digest.taskId, digestId: digest.id })
    return { removed }
  }

  async function overview() {
    const [state, history, runs, diskBytes, lastDigestId, capabilities] = await Promise.all([
      loadTaskStore(),
      store.listDigests({ limit: 1 }),
      store.listRuns({ limit: 1 }),
      store.diskUsageBytes().catch(() => 0),
      tm.storage.get(LAST_DIGEST_KEY).catch(() => null),
      tm.capabilities.get().catch(() => null)
    ])
    const sendCapability = checkSendCapability(capabilities)
    return {
      tasks: state.tasks.length,
      activeTaskId: state.activeTaskId,
      digestCount: history.total,
      runCount: runs.total,
      diskUsageBytes: diskBytes,
      lastDigestId: lastDigestId || null,
      capabilities: {
        databaseReady: Boolean(capabilities && capabilities.databaseReady),
        aiConfigured: Boolean(capabilities && capabilities.ai && capabilities.ai.configured),
        aiModel: (capabilities && capabilities.ai && capabilities.ai.modelName) || '',
        send: sendCapability,
        selfIdentityAvailable: Boolean(capabilities && capabilities.self && capabilities.self.wxid),
        grantedPermissions: granted()
      },
      retention,
      runningJobs: Array.from(jobs.values()).filter((job) => job.status === 'running').map(publicJob)
    }
  }

  return {
    TASKS_KEY,
    LAST_DIGEST_KEY,
    RETENTION,
    loadTaskStore,
    saveTaskStore,
    getTask,
    startGeneration,
    getJob,
    cancelJob,
    runScheduledSlot,
    previewSend,
    sendDigest,
    exportDigest,
    deleteDigest,
    overview,
    listDigests: (filter) => store.listDigests(filter),
    getDigest: (id) => store.getDigest(id),
    listRuns: (filter) => store.listRuns(filter),
    computeNextRunAt
  }
}

module.exports = {
  createDigestService,
  summaryOf,
  buildCoverage,
  newDigestId,
  RETENTION,
  TASKS_KEY,
  LAST_DIGEST_KEY
}
