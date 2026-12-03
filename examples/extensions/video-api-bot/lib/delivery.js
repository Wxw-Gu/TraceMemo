'use strict'

/**
 * 只做纯判断，真正调用 `tm.wechat.send` 仍在后台；把判断抽出来是为了
 * 让「未审核不自动发送」「结果不确定不重试」能被离线测试锁住。
 */

const RECOVERABLE_SEND_CODES = new Set(['CAPABILITY_UNAVAILABLE', 'HOURLY_LIMIT'])

function decideDelivery({ category, config }) {
  if (!category || category.reviewed !== true) {
    return { mode: 'pending', reason: 'UNREVIEWED', message: '分类未审核，需要人工确认' }
  }
  if (!config || config.autoSendReviewed !== true) {
    return { mode: 'pending', reason: 'AUTO_DISABLED', message: '未开启自动发送' }
  }
  return { mode: 'send', reason: 'AUTO', message: '' }
}

/** 超时与未知状态一律视为「结果不确定」：不能自动重试，否则可能重复发送。 */
function classifySendError(error) {
  const code = String((error && error.code) || '')
  const message = String((error && error.message) || '')
  if (/TIMEOUT|UNKNOWN|UNCERTAIN|ACTION_TIMEOUT/i.test(code) || /超时|不确定/.test(message)) {
    return { status: 'uncertain', code: code || 'UNCERTAIN', message: '发送结果未确认', retryable: false }
  }
  return {
    status: 'failed',
    code: code || 'SEND_FAILED',
    message: message.slice(0, 80) || '发送失败',
    retryable: false
  }
}

function shouldDeferAfterSendFailure(code) {
  return RECOVERABLE_SEND_CODES.has(String(code || ''))
}

module.exports = { RECOVERABLE_SEND_CODES, decideDelivery, classifySendError, shouldDeferAfterSendFailure }
