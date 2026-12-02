'use strict'

/**
 * `limit` 统计的是「未完成任务」总数（排队 + 运行中），只统计排队会让
 * 慢下载堆出远超上限的并发。
 */

function createJobQueue(options = {}) {
  const concurrency = Math.max(1, Math.trunc(Number(options.concurrency) || 1))
  const limit = Math.max(1, Math.trunc(Number(options.limit) || 1))
  const worker = options.worker
  const onError = options.onError || (() => undefined)
  const pending = []
  const keys = new Set()
  let active = 0
  let idleResolvers = []

  function outstanding() {
    return pending.length + active
  }

  function maybeIdle() {
    if (outstanding() > 0) return
    const resolvers = idleResolvers
    idleResolvers = []
    for (const resolve of resolvers) resolve()
  }

  function pump() {
    while (active < concurrency && pending.length > 0) {
      const entry = pending.shift()
      active += 1
      Promise.resolve()
        .then(() => worker(entry.job))
        .catch((error) => onError(error, entry.job))
        .finally(() => {
          active -= 1
          keys.delete(entry.key)
          pump()
          maybeIdle()
        })
    }
    maybeIdle()
  }

  function push(job, pushOptions = {}) {
    const key = String(pushOptions.key || '')
    if (key && keys.has(key)) return { accepted: false, reason: 'DUPLICATE' }
    if (outstanding() >= limit) return { accepted: false, reason: 'QUEUE_FULL' }
    if (key) keys.add(key)
    pending.push({ job, key })
    pump()
    return { accepted: true, reason: '' }
  }

  function size() {
    return outstanding()
  }

  function drain() {
    if (outstanding() === 0) return Promise.resolve()
    return new Promise((resolve) => idleResolvers.push(resolve))
  }

  function reset() {
    pending.length = 0
    keys.clear()
    maybeIdle()
  }

  return { push, size, drain, reset, activeCount: () => active, pendingCount: () => pending.length }
}

function createSemaphore(getLimit) {
  let active = 0
  const waiting = []

  function limit() {
    return Math.max(1, Math.trunc(Number(getLimit()) || 1))
  }

  function grant() {
    active += 1
    let released = false
    return () => {
      if (released) return
      released = true
      active -= 1
      const next = waiting.shift()
      if (next) next()
    }
  }

  function acquire() {
    if (active < limit()) return Promise.resolve(grant())
    return new Promise((resolve) => {
      waiting.push(() => resolve(grant()))
    })
  }

  return { acquire, activeCount: () => active, waitingCount: () => waiting.length }
}

module.exports = { createJobQueue, createSemaphore }
