import test from 'node:test'
import assert from 'node:assert/strict'

import { require } from './helpers/fixture.mjs'

const { decideDelivery, classifySendError, shouldDeferAfterSendFailure } = require('../lib/delivery.js')

function category(reviewed) {
  return { id: 'builtin-hanfu', name: '汉服', reviewed }
}

test('未审核分类永远不自动发送', () => {
  const verdict = decideDelivery({ category: category(false), config: { autoSendReviewed: true } })
  assert.equal(verdict.mode, 'pending')
  assert.equal(verdict.reason, 'UNREVIEWED')
})

test('未开启自动发送时已审核分类也进待确认', () => {
  const verdict = decideDelivery({ category: category(true), config: { autoSendReviewed: false } })
  assert.equal(verdict.mode, 'pending')
  assert.equal(verdict.reason, 'AUTO_DISABLED')
})

test('已审核且开启自动发送才走发送', () => {
  const verdict = decideDelivery({ category: category(true), config: { autoSendReviewed: true } })
  assert.equal(verdict.mode, 'send')
})

test('分类或配置缺失时不发送', () => {
  assert.equal(decideDelivery({ category: null, config: { autoSendReviewed: true } }).mode, 'pending')
  assert.equal(decideDelivery({ category: category(true), config: null }).mode, 'pending')
})

test('发送超时归类为结果不确定', () => {
  const result = classifySendError(Object.assign(new Error('请求超时'), { code: 'ACTION_TIMEOUT' }))
  assert.equal(result.status, 'uncertain')
  assert.equal(result.retryable, false)
})

test('未知状态即使没有超时字样也按不确定处理', () => {
  assert.equal(classifySendError(Object.assign(new Error('unknown'), { code: 'UNKNOWN_STATE' })).status, 'uncertain')
})

test('普通发送错误归类为失败', () => {
  const result = classifySendError(Object.assign(new Error('发送失败'), { code: 'SEND_FAILED' }))
  assert.equal(result.status, 'failed')
  assert.equal(result.retryable, false)
})

test('没有错误码时给出稳定默认值', () => {
  assert.equal(classifySendError(new Error('')).code, 'SEND_FAILED')
})

test('能力与每小时上限失败转待确认，其余失败直接记录', () => {
  assert.equal(shouldDeferAfterSendFailure('CAPABILITY_UNAVAILABLE'), true)
  assert.equal(shouldDeferAfterSendFailure('HOURLY_LIMIT'), true)
  assert.equal(shouldDeferAfterSendFailure('SEND_FAILED'), false)
  assert.equal(shouldDeferAfterSendFailure(''), false)
})
