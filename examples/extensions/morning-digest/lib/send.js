'use strict'

/** 微信发送：目标解析、能力预检与幂等键；所有发送只经 tm.wechat.send。 */

/** 微信协议层固定 username，不随语言、昵称变化。 */
const FILE_HELPER_USERNAME = 'filehelper'
const SEND_MODES = Object.freeze(['test', 'manual', 'auto'])

function hasPermission(capabilities, permission) {
  return Boolean(capabilities && Array.isArray(capabilities.permissions) && capabilities.permissions.includes(permission))
}

/** 发送前预检：权限 → 平台支持 → 就绪 → 图片类型 → 授权，任何一步不通过都给出用户可读原因。 */
function checkSendCapability(capabilities) {
  const send = (capabilities && capabilities.send) || {}
  if (!hasPermission(capabilities, 'wechat.send.image')) {
    return { ok: false, code: 'PERMISSION_DENIED', reason: '扩展未获得微信图片发送权限' }
  }
  if (!send.supported) return { ok: false, code: 'SEND_NOT_SUPPORTED', reason: '当前平台或环境不支持微信发送' }
  if (!send.canSendImage) return { ok: false, code: 'SEND_NOT_SUPPORTED', reason: '当前微信发送通道不支持图片' }
  if (!send.ready) return { ok: false, code: 'CAPABILITY_UNAVAILABLE', reason: send.message || '微信发送组件未就绪' }
  if (!send.licensed) return { ok: false, code: 'LICENSE_REQUIRED', reason: '微信发送需要有效的 Pro 授权' }
  return { ok: true, code: '', reason: send.message || '' }
}

/**
 * self 只认宿主提供的账号身份（capabilities.self.wxid），拿不到就明确返回不可用，不猜测；
 * group 始终绑定晨报所属任务的群，不读取任何页面当前浏览状态。
 */
function resolveTarget(type, digest, capabilities) {
  if (type === 'filehelper') {
    return { type, to: FILE_HELPER_USERNAME, label: '文件传输助手', key: 'filehelper' }
  }
  if (type === 'self') {
    const self = capabilities && capabilities.self
    const wxid = self && typeof self.wxid === 'string' ? self.wxid.trim() : ''
    if (!wxid) {
      return {
        type,
        to: '',
        label: '自己（当前登录账号）',
        key: 'self',
        unavailable: 'SELF_IDENTITY_UNAVAILABLE',
        reason: '宿主 SDK 暂未向扩展提供当前登录账号身份，无法可靠解析「发送给自己」'
      }
    }
    return { type, to: wxid, label: (self.nickname && String(self.nickname).trim()) || '自己', key: 'self' }
  }
  if (type === 'group') {
    if (!digest || !digest.groupId) {
      return { type, to: '', label: '本任务群聊', key: 'group', unavailable: 'GROUP_NOT_BOUND', reason: '这条晨报没有绑定群聊' }
    }
    return { type, to: digest.groupId, label: digest.groupName || digest.groupId, key: `group:${digest.groupId}` }
  }
  return { type: 'none', to: '', label: '不发送', key: 'none', unavailable: 'NO_TARGET', reason: '未选择发送目标' }
}

/**
 * 自动模式用确定性幂等键（同晨报同目标同周期只发一次），人工模式带 sendToken 允许重发；
 * 任一分段结果不确定就停止后续分段并返回 unknown，不自动重试。
 */
async function sendDigestParts(tm, digest, target, options = {}) {
  const mode = SEND_MODES.includes(options.mode) ? options.mode : 'manual'
  const parts = (digest && digest.render && digest.render.parts) || []
  if (parts.length === 0) {
    return { status: 'failed', error: '晨报没有可发送的图片', sentParts: [] }
  }
  const sentParts = []
  for (let index = 0; index < parts.length; index += 1) {
    const nonce = mode === 'auto' ? '' : `:${options.sendToken || ''}`
    const dedupeKey = `morning-digest:v2:${digest.id}:${target.key}:${mode}:${index}${nonce}`
    try {
      const result = await tm.wechat.send({ type: 'image', to: target.to, path: parts[index].path, dedupeKey })
      sentParts.push({ index, actionId: result && result.actionId, status: 'sent' })
    } catch (error) {
      const code = error && error.code ? String(error.code) : ''
      const message = error instanceof Error ? error.message : String(error)
      const unknown = /TIMEOUT|UNKNOWN|ambiguous/i.test(code) || /超时|不确定/i.test(message)
      return {
        status: sentParts.length > 0 ? 'partial' : 'failed',
        ...(unknown ? { uncertain: true } : {}),
        error: code ? `${code}: ${message}` : message,
        sentParts
      }
    }
  }
  return { status: 'sent', sentParts }
}

module.exports = {
  FILE_HELPER_USERNAME,
  SEND_MODES,
  checkSendCapability,
  resolveTarget,
  sendDigestParts
}
