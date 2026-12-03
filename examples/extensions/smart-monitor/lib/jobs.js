'use strict'

/**
 * 页面单次请求有 90 秒超时与 64KB 响应上限，耗时任务只能先返回 jobId 再轮询。
 * 任务只存在于内存：后台进程重启即失效，页面必须重新发起。
 */

const crypto = require('node:crypto')

class JobRegistry {
  constructor(options = {}) {
    this.ttlMs = Math.max(60_000, options.ttlMs || 30 * 60 * 1000)
    this.jobs = new Map()
  }

  create(kind, params = {}, now = Date.now()) {
    this.prune(now)
    const job = {
      id: `job-${crypto.randomBytes(6).toString('hex')}`,
      kind,
      status: 'running',
      progress: 0,
      startedAt: now,
      params: { ...params }
    }
    this.jobs.set(job.id, job)
    return job
  }

  get(id) {
    const job = this.jobs.get(String(id || ''))
    return job ? { ...job } : null
  }

  update(id, patch) {
    const job = this.jobs.get(String(id || ''))
    if (!job) return null
    Object.assign(job, patch)
    return { ...job }
  }

  finish(id, result, now = Date.now()) {
    return this.update(id, { status: 'done', result, finishedAt: now })
  }

  fail(id, error, now = Date.now()) {
    return this.update(id, {
      status: 'failed',
      error: error instanceof Error ? error.message : String(error),
      finishedAt: now
    })
  }

  prune(now = Date.now()) {
    for (const [id, job] of this.jobs) {
      if (job.status !== 'running' && now - (job.finishedAt || job.startedAt) > this.ttlMs) {
        this.jobs.delete(id)
      }
    }
  }
}

module.exports = { JobRegistry }
