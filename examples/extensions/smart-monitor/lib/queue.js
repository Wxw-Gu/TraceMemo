'use strict'

/**
 * 有界异步队列：任务数达到上限后拒绝新任务，而不是无限堆积拖垮后台进程。
 *
 * 任务函数必须返回 Promise；被拒绝时 `push` 返回 false，由调用方决定是否回收占位。
 */

class BoundedQueue {
  constructor(options = {}) {
    this.capacity = Math.max(1, Math.floor(options.capacity) || 200)
    this.concurrency = Math.max(1, Math.floor(options.concurrency) || 3)
    this.pending = []
    this.running = 0
    this.idleWaiters = []
    this.onIdle = typeof options.onIdle === 'function' ? options.onIdle : null
  }

  get size() {
    return this.pending.length
  }

  get active() {
    return this.running
  }

  push(task) {
    if (typeof task !== 'function') return false
    if (this.pending.length + this.running >= this.capacity) return false
    this.pending.push(task)
    this.drain()
    return true
  }

  /** 等待队列清空；没有任务时立即返回。 */
  idle() {
    if (this.running === 0 && this.pending.length === 0) return Promise.resolve()
    return new Promise((resolve) => this.idleWaiters.push(resolve))
  }

  drain() {
    while (this.running < this.concurrency && this.pending.length > 0) {
      const task = this.pending.shift()
      this.running += 1
      Promise.resolve()
        .then(task)
        .catch(() => undefined)
        .then(() => {
          this.running -= 1
          this.drain()
          if (this.running === 0 && this.pending.length === 0) {
            const waiters = this.idleWaiters.splice(0)
            for (const resolve of waiters) resolve()
            if (this.onIdle) this.onIdle()
          }
        })
    }
  }
}

module.exports = { BoundedQueue }
