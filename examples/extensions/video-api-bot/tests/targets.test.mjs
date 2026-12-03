import test from 'node:test'
import assert from 'node:assert/strict'

import { require } from './helpers/fixture.mjs'

const {
  FILE_HELPER_USERNAME,
  normalizeSelfWxid,
  resolveTestTarget,
  resolvePendingTarget,
  isChatroomId
} = require('../lib/targets.js')

const GROUP_ID = 'fixture-room@chatroom'

function config(overrides = {}) {
  return { groups: [GROUP_ID], ...overrides }
}

test('文件传输助手是固定 username', () => {
  const target = resolveTestTarget({ kind: 'filehelper', config: config() })
  assert.equal(target.ok, true)
  assert.equal(target.to, FILE_HELPER_USERNAME)
  assert.equal(target.to, 'filehelper')
})

test('没有账号身份时「自己」明确不可用', () => {
  const target = resolveTestTarget({ kind: 'self', selfWxid: '', config: config() })
  assert.equal(target.ok, false)
  assert.match(target.reason, /账号/)
})

test('提供了 wxid 才能发送给自己', () => {
  const target = resolveTestTarget({ kind: 'self', selfWxid: 'wxid_fixture', config: config() })
  assert.equal(target.ok, true)
  assert.equal(target.to, 'wxid_fixture')
})

test('非 wxid 形态的账号标识不被当成自己', () => {
  assert.equal(normalizeSelfWxid('12345'), '')
  assert.equal(normalizeSelfWxid('wxid_fixture'), 'wxid_fixture')
  assert.equal(resolveTestTarget({ kind: 'self', selfWxid: '12345', config: config() }).ok, false)
})

test('群聊必须是已配置的群', () => {
  const missing = resolveTestTarget({ kind: 'group', groupId: 'other@chatroom', config: config() })
  assert.equal(missing.ok, false)
  const ok = resolveTestTarget({ kind: 'group', groupId: GROUP_ID, config: config() })
  assert.equal(ok.ok, true)
  assert.equal(ok.to, GROUP_ID)
})

test('群 id 必须是 chatroom 形态', () => {
  assert.equal(isChatroomId('fixture-room@chatroom'), true)
  assert.equal(isChatroomId('wxid_fixture'), false)
  assert.equal(isChatroomId('@chatroom'), false)
})

test('未知目标一律拒绝', () => {
  assert.equal(resolveTestTarget({ kind: 'anything', config: config() }).ok, false)
  assert.equal(resolveTestTarget({ kind: '', config: config() }).ok, false)
})

test('待确认目标只认记录里的原会话', () => {
  const target = resolvePendingTarget({ conversationId: GROUP_ID })
  assert.equal(target.ok, true)
  assert.equal(target.to, GROUP_ID)
  assert.equal(resolvePendingTarget({}).ok, false)
  assert.equal(resolvePendingTarget(null).ok, false)
})
