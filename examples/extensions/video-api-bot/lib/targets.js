'use strict'

/**
 * 触发产生的任务只能发回「触发它的那个会话」；测试发送只允许文件传输助手、
 * 当前登录账号与已配置群聊，页面传什么都不会变成任意 wxid。
 */

/** 微信协议层的固定 username，不随语言与昵称变化。 */
const FILE_HELPER_USERNAME = 'filehelper'
const SELF_WXID_PATTERN = /^wxid_[A-Za-z0-9_-]{2,64}$/

function isChatroomId(value) {
  return /^[A-Za-z0-9@._-]{4,128}@chatroom$/.test(String(value || ''))
}

function normalizeSelfWxid(value) {
  const wxid = String(value || '').trim()
  return SELF_WXID_PATTERN.test(wxid) ? wxid : ''
}

function resolveTestTarget({ kind, groupId, groupName, selfWxid, config }) {
  if (kind === 'filehelper') {
    return { ok: true, kind, to: FILE_HELPER_USERNAME, label: '文件传输助手', reason: '' }
  }
  if (kind === 'self') {
    const wxid = normalizeSelfWxid(selfWxid)
    if (!wxid) {
      return {
        ok: false,
        kind,
        to: '',
        label: '自己',
        reason: '还没有识别到当前登录账号，收到一条群消息后可用'
      }
    }
    return { ok: true, kind, to: wxid, label: '自己', reason: '' }
  }
  if (kind === 'group') {
    const id = String(groupId || '').trim()
    const configured = Array.isArray(config && config.groups) ? config.groups : []
    if (!isChatroomId(id) || !configured.includes(id)) {
      return { ok: false, kind, to: '', label: groupName || id, reason: '只能选择已加入监听列表的群聊' }
    }
    return { ok: true, kind, to: id, label: String(groupName || '').trim() || id, reason: '' }
  }
  return { ok: false, kind: String(kind || ''), to: '', label: '', reason: '未知的发送目标' }
}

/** 待确认任务的目标在创建时写死；确认接口只接受 id，页面的任何 to 都被忽略。 */
function resolvePendingTarget(entry) {
  const conversationId = String((entry && entry.conversationId) || '').trim()
  if (!conversationId) return { ok: false, to: '', reason: '这条任务没有记录原会话' }
  return { ok: true, to: conversationId, reason: '' }
}

module.exports = {
  FILE_HELPER_USERNAME,
  SELF_WXID_PATTERN,
  isChatroomId,
  normalizeSelfWxid,
  resolveTestTarget,
  resolvePendingTarget
}
