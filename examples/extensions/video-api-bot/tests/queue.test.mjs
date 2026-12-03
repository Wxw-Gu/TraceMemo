import test from 'node:test'
import assert from 'node:assert/strict'

import { require } from './helpers/fixture.mjs'

const { createJobQueue, createSemaphore } = require('../lib/queue.js')

function deferred() {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { promise, resolve }
}

test('队列按并发上限执行', async () => {
  let running = 0
  let peak = 0
  const gates = []
  const queue = createJobQueue({
    concurrency: 2,
    limit: 10,
    worker: async () => {
      running += 1
      peak = Math.max(peak, running)
      const gate = deferred()
      gates.push(gate)
      await gate.promise
      running -= 1
    }
  })
  queue.push({ id: 1 }, { key: 'a' })
  queue.push({ id: 2 }, { key: 'b' })
  queue.push({ id: 3 }, { key: 'c' })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(queue.activeCount(), 2)
  assert.equal(queue.pendingCount(), 1)
  gates[0].resolve()
  await new Promise((resolve) => setTimeout(resolve, 10))
  gates[1].resolve()
  gates[2].resolve()
  await queue.drain()
  assert.equal(peak, 2)
})

test('超过队列上限直接拒绝', () => {
  const queue = createJobQueue({ concurrency: 1, limit: 2, worker: () => new Promise(() => {}) })
  assert.equal(queue.push({ id: 1 }, { key: 'a' }).accepted, true)
  assert.equal(queue.push({ id: 2 }, { key: 'b' }).accepted, true)
  const third = queue.push({ id: 3 }, { key: 'c' })
  assert.equal(third.accepted, false)
  assert.equal(third.reason, 'QUEUE_FULL')
  queue.reset()
})

test('同 key 在完成前不会重复入队', async () => {
  const gate = deferred()
  const queue = createJobQueue({ concurrency: 1, limit: 5, worker: () => gate.promise })
  assert.equal(queue.push({ id: 1 }, { key: 'same' }).accepted, true)
  const duplicate = queue.push({ id: 2 }, { key: 'same' })
  assert.equal(duplicate.accepted, false)
  assert.equal(duplicate.reason, 'DUPLICATE')
  gate.resolve()
  await queue.drain()
  assert.equal(queue.push({ id: 3 }, { key: 'same' }).accepted, true)
  await queue.drain()
})

test('worker 抛错不会打断队列', async () => {
  const errors = []
  let handled = 0
  const queue = createJobQueue({
    concurrency: 1,
    limit: 5,
    worker: async () => {
      handled += 1
      throw new Error('fixture failure')
    },
    onError: (error) => errors.push(error.message)
  })
  queue.push({ id: 1 }, { key: 'a' })
  queue.push({ id: 2 }, { key: 'b' })
  await queue.drain()
  assert.equal(handled, 2)
  assert.deepEqual(errors, ['fixture failure', 'fixture failure'])
})

test('drain 在空队列时立即完成', async () => {
  const queue = createJobQueue({ concurrency: 1, limit: 1, worker: async () => undefined })
  await queue.drain()
  assert.equal(queue.size(), 0)
})

test('信号量按动态上限放行', async () => {
  let limit = 1
  const gate = deferred()
  const semaphore = createSemaphore(() => limit)
  const releaseFirst = await semaphore.acquire()
  let second = false
  const pending = semaphore.acquire().then((release) => {
    second = true
    return release
  })
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(second, false)
  limit = 2
  releaseFirst()
  const releaseSecond = await pending
  assert.equal(second, true)
  releaseSecond()
  gate.resolve()
})
