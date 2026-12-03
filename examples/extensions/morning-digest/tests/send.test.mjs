import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { checkSendCapability, resolveTarget, sendDigestParts, FILE_HELPER_USERNAME } = require('../lib/send.js')

const caps = (overrides = {}) => ({
  permissions: ['wechat.send.image'],
  send: { supported: true, ready: true, canSendImage: true, licensed: true, message: 'ok' },
  ...overrides
})

test('发送能力预检按权限 → 支持 → 图片类型 → 就绪 → 授权顺序给出原因', () => {
  assert.equal(checkSendCapability(caps()).ok, true)
  assert.equal(checkSendCapability(caps({ permissions: [] })).code, 'PERMISSION_DENIED')
  assert.equal(checkSendCapability(caps({ send: { supported: false } })).code, 'SEND_NOT_SUPPORTED')
  assert.equal(checkSendCapability(caps({ send: { supported: true, canSendImage: false } })).code, 'SEND_NOT_SUPPORTED')
  assert.equal(checkSendCapability(caps({ send: { supported: true, canSendImage: true, ready: false } })).code, 'CAPABILITY_UNAVAILABLE')
  assert.equal(checkSendCapability(caps({ send: { supported: true, canSendImage: true, ready: true, licensed: false } })).code, 'LICENSE_REQUIRED')
  assert.equal(checkSendCapability(null).ok, false)
})

test('目标解析：文件传输助手用协议固定 username，群聊绑定晨报所属任务，自己只接受宿主身份', () => {
  const digest = { groupId: 'fixture-group@chatroom', groupName: '产品测试群' }
  const helper = resolveTarget('filehelper', digest, caps())
  assert.equal(helper.to, FILE_HELPER_USERNAME)
  const group = resolveTarget('group', digest, caps())
  assert.equal(group.to, 'fixture-group@chatroom')
  assert.equal(group.label, '产品测试群')
  const selfMissing = resolveTarget('self', digest, caps())
  assert.equal(selfMissing.unavailable, 'SELF_IDENTITY_UNAVAILABLE')
  const selfProvided = resolveTarget('self', digest, caps({ self: { wxid: 'wxid_self', nickname: '我' } }))
  assert.equal(selfProvided.to, 'wxid_self')
  assert.equal(resolveTarget('none', digest, caps()).unavailable, 'NO_TARGET')
  assert.equal(resolveTarget('group', null, caps()).unavailable, 'GROUP_NOT_BOUND')
})

test('自动模式用确定性幂等键；人工模式带 token 允许确认后重发', async () => {
  const sent = []
  const tm = { wechat: { async send(request) { sent.push(request); return { actionId: `a${sent.length}`, status: 'sent' } } } }
  const digest = { id: 'dg_1', render: { parts: [{ path: '/a/1.png' }, { path: '/a/2.png' }] } }
  const target = { type: 'group', to: 'g@chatroom', label: 'g', key: 'group:g@chatroom' }
  const auto = await sendDigestParts(tm, digest, target, { mode: 'auto' })
  assert.equal(auto.status, 'sent')
  assert.deepEqual(sent.map((item) => item.dedupeKey), ['morning-digest:v2:dg_1:group:g@chatroom:auto:0', 'morning-digest:v2:dg_1:group:g@chatroom:auto:1'])
  await sendDigestParts(tm, digest, target, { mode: 'test', sendToken: 't1' })
  await sendDigestParts(tm, digest, target, { mode: 'manual', sendToken: 't2' })
  assert.equal(sent[2].dedupeKey.includes(':test:'), true)
  assert.ok(sent[4].dedupeKey.includes(':manual:') && sent[4].dedupeKey.endsWith(':t2'))
  assert.equal(new Set(sent.map((item) => item.dedupeKey)).size, sent.length)
})

test('第二段失败时返回 partial 且不重发第一段；超时类错误标记不确定', async () => {
  let calls = 0
  const tm = { wechat: { async send() { calls += 1; if (calls === 2) throw Object.assign(new Error('操作超时'), { code: 'ACTION_TIMEOUT' }); return { actionId: 'x', status: 'sent' } } } }
  const digest = { id: 'dg_2', render: { parts: [{ path: '/a/1.png' }, { path: '/a/2.png' }] } }
  const result = await sendDigestParts(tm, digest, { type: 'group', to: 'g', key: 'group:g' }, { mode: 'auto' })
  assert.equal(result.status, 'partial')
  assert.equal(result.uncertain, true)
  assert.equal(result.sentParts.length, 1)
  assert.equal(calls, 2)
  assert.equal((await sendDigestParts(tm, { id: 'e', render: { parts: [] } }, { key: 'k', to: 'g' }, {})).status, 'failed')
})

test('历史存储：追加、分页、删除与账本', async () => {
  const { createHistoryStore } = require('../lib/history-store.js')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-store-'))
  const store = createHistoryStore({ dataDir: dir })
  const record = { id: 'dg_a', range: { dateLabel: '2026-12-01' }, groupName: '产品测试群', render: { parts: [{ path: path.join(dir, 'rendered', 'md-a-p1.png') }] } }
  fs.mkdirSync(path.join(dir, 'rendered'))
  fs.writeFileSync(record.render.parts[0].path, 'png')
  await store.appendDigest(record, { id: 'dg_a', taskId: 'task_1', generatedAt: 1 })
  await store.appendDigest(record, { id: 'dg_a', taskId: 'task_1', generatedAt: 1 })
  await store.appendDigest({ ...record, id: 'dg_b' }, { id: 'dg_b', taskId: 'task_2', generatedAt: 2 })
  assert.equal((await store.listDigests({})).total, 2)
  assert.equal((await store.listDigests({ taskId: 'task_1' })).total, 1)
  assert.ok(await store.getDigest('dg_a'))
  await store.setSlot('task_1', '2026-12-01', { status: 'claimed' })
  assert.equal((await store.getSlot('task_1', '2026-12-01')).status, 'claimed')
  assert.equal(await store.removeDigest('dg_a'), true)
  assert.equal(fs.existsSync(record.render.parts[0].path), false)
  assert.equal(await store.getDigest('dg_a'), null)
  const secondFile = path.join(dir, 'rendered', 'md-b-p1.png')
  fs.writeFileSync(secondFile, 'png')
  const exported = await store.exportDigest({ ...record, id: 'dg_b', render: { parts: [{ path: secondFile }] } })
  assert.equal(exported.length, 1)
  assert.ok(fs.existsSync(exported[0]))
})
