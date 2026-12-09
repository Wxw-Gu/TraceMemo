import test from 'node:test'
import assert from 'node:assert/strict'

import mapper from '../lib/mapper.js'

const { uuidV5, fingerprintOf, toShanghaiIso, contentOf, toIngestRecord, buildPayload } = mapper

const MESSAGE = {
  messageId: '42',
  messageRef: 'ref-42',
  conversationId: 'fixture@chatroom',
  senderName: 'Alice',
  isSelf: false,
  type: 'text',
  text: ' 今天关注 600519 ',
  timestamp: Date.UTC(2026, 11, 8, 2, 30, 5, 678)
}

test('uuidV5 符合 RFC 4122 版本位，并与已知向量一致', () => {
  // Python: uuid.uuid5(uuid.NAMESPACE_DNS, 'python.org') == 886313e1-3b8a-5372-9b90-0c9aee199e5d
  assert.equal(
    uuidV5('python.org', '6ba7b810-9dad-11d1-80b4-00c04fd430c8'),
    '886313e1-3b8a-5372-9b90-0c9aee199e5d'
  )
  assert.match(uuidV5('x'), /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})

test('id 与 fingerprint 只由消息身份决定，与正文、发送者无关', () => {
  const a = toIngestRecord(MESSAGE, { id: MESSAGE.conversationId, name: '群 A' })
  const b = toIngestRecord({ ...MESSAGE, text: '改过的', senderName: 'Bob' }, { name: '改名后' })
  assert.equal(a.id, b.id)
  assert.equal(a.fingerprint, b.fingerprint)
  assert.match(a.fingerprint, /^tm:[0-9a-f]{40}$/)
})

test('同 localId 不同时间（跨分片）得到不同身份；同秒内毫秒差不影响', () => {
  const other = { ...MESSAGE, timestamp: MESSAGE.timestamp + 60_000 }
  assert.notEqual(fingerprintOf(MESSAGE), fingerprintOf(other))
  assert.equal(
    fingerprintOf(MESSAGE),
    fingerprintOf({ ...MESSAGE, timestamp: MESSAGE.timestamp + 100 })
  )
})

test('时间戳转为东八区 ISO，去掉毫秒', () => {
  assert.equal(toShanghaiIso(MESSAGE.timestamp), '2026-12-08T10:30:05+08:00')
  assert.equal(toShanghaiIso(Date.UTC(2026, 11, 31, 16, 0, 0)), '2027-01-01T00:00:00+08:00')
})

test('正文：文字去空白；媒体用占位符并可拼接识别结果', () => {
  assert.equal(contentOf(MESSAGE), '今天关注 600519')
  assert.equal(contentOf({ type: 'image' }), '[图片]')
  assert.equal(contentOf({ type: 'image', text: '[图片]' }), '[图片]')
  assert.equal(
    contentOf({ type: 'image' }, { label: 'OCR', text: ' 停牌公告 ' }),
    '[图片] OCR：停牌公告'
  )
  assert.equal(contentOf({ type: 'link', text: '研报标题' }), '[链接] 研报标题')
  assert.equal(contentOf({ type: 'weird' }), '[其他消息]')
})

test('记录字段与入库接口契约一致', () => {
  const record = toIngestRecord(MESSAGE, { id: MESSAGE.conversationId, name: '实盘群' })
  assert.deepEqual(Object.keys(record).sort(), [
    'content',
    'content_type',
    'fingerprint',
    'group',
    'id',
    'sender',
    'source',
    'timestamp',
    'uploaded'
  ])
  assert.equal(record.group, '实盘群')
  assert.equal(record.sender, 'Alice')
  assert.equal(record.source, 'tracememo')
  assert.equal(record.content_type, 'text')
  // 没有群名时退回会话 id；没有昵称时退回 wxid；自己发的兜底为「我」。
  const bare = toIngestRecord({ ...MESSAGE, senderName: '', senderId: 'wxid_x' }, null)
  assert.equal(bare.group, MESSAGE.conversationId)
  assert.equal(bare.sender, 'wxid_x')
  assert.equal(toIngestRecord({ ...MESSAGE, senderName: '', isSelf: true }, null).sender, '我')
})

test('payload 的 count 与 messages 长度一致', () => {
  const payload = buildPayload([toIngestRecord(MESSAGE, null)], MESSAGE.timestamp)
  assert.equal(payload.source, 'tracememo')
  assert.equal(payload.count, 1)
  assert.equal(payload.uploaded_at, '2026-12-08T10:30:05+08:00')
})
