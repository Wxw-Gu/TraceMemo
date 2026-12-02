import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { createDigestService } = require('../lib/digest-service.js')
const { normalizeTask } = require('../lib/config.js')

const GROUP_ID = 'fixture-group@chatroom'
const FILE_HELPER = 'filehelper'
const SELF_PERMISSIONS = ['messages.query', 'media.ocr', 'media.transcribe', 'ai.chat', 'ai.vision', 'render.html', 'notifications.create', 'wechat.send.image']

function makeMessages(count) {
  const base = Date.parse('2026-12-01T08:00:00+08:00')
  return Array.from({ length: count }, (_, index) => ({
    messageId: `m${index}`,
    messageRef: `ref-${index}`,
    conversationId: GROUP_ID,
    senderId: `wxid_member_${index % 4}`,
    senderName: ['张三', '李四', '王五', '测试成员'][index % 4],
    isSelf: false,
    type: index % 9 === 0 ? 'image' : index % 9 === 4 ? 'voice' : 'text',
    text: index % 11 === 0 ? '通知：明天上午 10 点开会 https://example.com/doc' : `消息 ${index}`,
    timestamp: base + index * 1000
  }))
}

function createMockTm(options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-tm-'))
  const storage = new Map()
  const record = { sends: [], notifications: [], aiCalls: [], renders: [] }
  const messages = options.messages || makeMessages(600)
  const tm = {
    record,
    extension: { id: 'com.example.morning-digest', dataDir, permissions: options.permissions || SELF_PERMISSIONS },
    log: { info() {}, warn() {}, error() {} },
    storage: {
      async get(key) { return storage.has(key) ? storage.get(key) : null },
      async set(key, value) { storage.set(key, JSON.parse(JSON.stringify(value))) },
      async remove(key) { return storage.delete(key) },
      async list() { return Array.from(storage.entries()).map(([key, value]) => ({ key, value })) }
    },
    messages: {
      async query(request) {
        if (options.queryDelay) await options.queryDelay(request)
        const offset = Number(request.cursor || 0)
        const page = messages.slice(offset, offset + request.limit)
        const next = offset + page.length
        return { messages: page, hasMore: next < messages.length, nextCursor: next < messages.length ? String(next) : undefined }
      }
    },
    media: {
      async batch(request) {
        let imageSeen = false
        let voiceSeen = false
        return {
          results: request.items.map((item, index) => {
            if (item.op === 'transcribeVoice') {
              voiceSeen = voiceSeen || true
              const pending = voiceSeen && !tm.record.voicePendingIssued
              if (pending) tm.record.voicePendingIssued = true
              return { index, op: item.op, messageRef: item.messageRef, ok: true, result: { state: pending ? 'pending' : 'transcribed', transcript: pending ? '' : `语音 ${item.messageRef}` } }
            }
            imageSeen = true
            if (imageSeen && !tm.record.imageFailIssued) {
              tm.record.imageFailIssued = true
              return { index, op: item.op, messageRef: item.messageRef, ok: false, error: { code: 'MEDIA_NOT_FOUND', message: 'missing' } }
            }
            return { index, op: item.op, messageRef: item.messageRef, ok: true, result: item.op === 'analyzeImage' ? { description: '截图' } : { text: `OCR ${item.messageRef}` } }
          })
        }
      }
    },
    ai: {
      async chat(messages) {
        record.aiCalls.push(messages)
        if (options.aiResponse) return options.aiResponse(messages)
        return { text: JSON.stringify({ headline: '今日要闻', summary: '总结', hotTopics: [{ title: '开会', detail: '明早十点' }], links: [{ url: 'https://example.com/doc', title: '文档' }], todos: [{ task: '准备材料' }] }) }
      }
    },
    render: {
      async htmlToImage(request) {
        record.renders.push(request)
        const height = options.renderHeight ? options.renderHeight(request) : 1200
        fs.mkdirSync(path.join(dataDir, 'rendered'), { recursive: true })
        fs.writeFileSync(path.join(dataDir, 'rendered', request.fileName), 'png')
        return {
          path: path.join(dataDir, 'rendered', request.fileName),
          previewUrl: `tm-extension://com.example.morning-digest/_data/rendered/${request.fileName}`,
          width: request.width,
          height,
          pixelWidth: request.width * 2,
          pixelHeight: height * 2,
          deviceScaleFactor: 2,
          bytes: 2048,
          sha256: 'abc'
        }
      }
    },
    notifications: {
      async create(input) { record.notifications.push(input); return { id: `n${record.notifications.length}`, deduped: false, createdAt: Date.now() } },
      async list() { return [] },
      async markRead() { return { changed: 0 } }
    },
    wechat: {
      async send(request) { record.sends.push(request); return { actionId: `a${record.sends.length}`, status: 'sent' } }
    },
    capabilities: {
      async get() {
        return {
          extensionId: 'com.example.morning-digest',
          permissions: tm.extension.permissions,
          databaseReady: true,
          send: { supported: true, ready: true, canSendText: false, canSendImage: true, licensed: options.licensed !== false, message: 'ok' },
          ai: { configured: true, modelName: 'fixture-model' },
          ...(options.self ? { self: options.self } : {})
        }
      }
    }
  }
  return tm
}

async function saveTask(service, overrides = {}) {
  const state = await service.loadTaskStore()
  const task = normalizeTask({ name: '产品测试群晨报', groupId: GROUP_ID, groupName: '产品测试群', range: { preset: 'last24h' }, ...overrides })
  state.tasks.push(task)
  state.activeTaskId = task.id
  await service.saveTaskStore(state)
  return task
}

async function waitForJob(service, jobId) {
  for (let index = 0; index < 200; index += 1) {
    const job = service.getJob(jobId)
    if (job && job.status !== 'running') return job
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('job 未在预期时间内结束')
}

test('手动测试生成：分页读全、媒体记账、AI 结构化、渲染落盘，全程不发送微信', async () => {
  const tm = createMockTm()
  const service = createDigestService({ tm })
  const task = await saveTask(service, { analysis: { maxImages: 20, maxVoices: 5 } })
  const startedAt = Date.now()
  const started = await service.startGeneration({ taskId: task.id })
  assert.ok(Date.now() - startedAt < 1000, 'start 必须立即返回')
  const job = await waitForJob(service, started.jobId)
  assert.equal(job.status, 'done')
  assert.equal(tm.record.sends.length, 0)
  const digest = await service.getDigest(job.digestId)
  assert.equal(digest.stats.total, 600)
  assert.equal(digest.stats.activeMembers, 4)
  assert.equal(digest.analysis.headline, '今日要闻')
  assert.equal(digest.ai.model, 'fixture-model')
  assert.equal(digest.media.images.failed >= 1, true)
  assert.equal(digest.media.voices.pending >= 1, true)
  assert.equal(digest.coverage.truncated, false)
  assert.equal(digest.coverage.totalMessages, 600)
  assert.ok(digest.timing.elapsedMs >= 0)
  assert.equal(digest.render.parts.length, 1)
  assert.equal((await service.listDigests({})).total, 1)
  assert.equal(tm.record.notifications.length, 1)
  assert.equal(tm.record.notifications[0].pageId, 'preview')
  const runs = await service.listRuns({})
  assert.equal(runs.items[0].type, 'generate')
  assert.equal(runs.items[0].status, 'success')
  assert.ok(!JSON.stringify(runs.items).includes('消息 1'), '运行记录不含聊天正文')
  const again = await service.startGeneration({ taskId: task.id })
  assert.notEqual(again.jobId, started.jobId)
})

test('同一任务同时只跑一个 job；取消后状态为 cancelled', async () => {
  let release
  const tm = createMockTm({ queryDelay: () => new Promise((resolve) => { release = resolve }) })
  const service = createDigestService({ tm })
  const task = await saveTask(service)
  const first = await service.startGeneration({ taskId: task.id })
  const second = await service.startGeneration({ taskId: task.id })
  assert.equal(second.reused, true)
  assert.equal(service.cancelJob(first.jobId).cancelled, true)
  release()
  const job = await waitForJob(service, first.jobId)
  assert.equal(job.status, 'cancelled')
  assert.equal(tm.record.sends.length, 0)
  assert.equal((await service.listRuns({})).items[0].status, 'cancelled')
})

test('AI 不可用时降级为规则识别并如实记录原因', async () => {
  const tm = createMockTm({ aiResponse: async () => { throw Object.assign(new Error('provider down'), { code: 'CAPABILITY_UNAVAILABLE' }) } })
  const service = createDigestService({ tm })
  const task = await saveTask(service)
  const job = await waitForJob(service, (await service.startGeneration({ taskId: task.id })).jobId)
  assert.equal(job.status, 'done')
  const digest = await service.getDigest(job.digestId)
  assert.equal(digest.analysis, null)
  assert.match(digest.analysisNote, /CAPABILITY_UNAVAILABLE/)
  assert.equal(digest.ai.configured, false)
  assert.equal(digest.stats.total, 600)
})

test('定时槽位幂等：第二次跳过；自动发送只在 schedule 触发且开启时发生一次', async () => {
  const tm = createMockTm()
  const service = createDigestService({ tm })
  const task = await saveTask(service, { schedule: { enabled: true, autoSend: true, target: 'group' } })
  const first = await service.runScheduledSlot({ taskId: task.id, slotKey: '2026-12-01' })
  const job = await waitForJob(service, first.jobId)
  assert.equal(job.status, 'done')
  assert.equal(tm.record.sends.length, 1)
  assert.equal(tm.record.sends[0].to, GROUP_ID)
  assert.equal(tm.record.sends[0].dedupeKey, `morning-digest:v2:${job.digestId}:group:${GROUP_ID}:auto:0`)
  const second = await service.runScheduledSlot({ taskId: task.id, slotKey: '2026-12-01' })
  assert.equal(second.skipped, 'already_processed')
  assert.equal(tm.record.sends.length, 1)
  const runs = await service.listRuns({})
  assert.ok(runs.items.some((item) => item.type === 'schedule'))
  assert.equal((await saveTask(service, { name: 'b' })).id !== task.id, true)
})

test('发送门禁：未确认拒绝、能力不足拒绝、三种目标与测试目标隔离', async () => {
  const tm = createMockTm()
  const service = createDigestService({ tm })
  const task = await saveTask(service, { sendTarget: { type: 'group' } })
  const job = await waitForJob(service, (await service.startGeneration({ taskId: task.id })).jobId)
  const digestId = job.digestId
  await assert.rejects(service.sendDigest({ digestId, target: 'filehelper', mode: 'test' }), (error) => error.code === 'CONFIRMATION_REQUIRED')
  assert.equal(tm.record.sends.length, 0)
  await assert.rejects(service.sendDigest({ digestId, target: 'self', mode: 'test', confirmed: true }), (error) => error.code === 'SELF_IDENTITY_UNAVAILABLE')
  const preview = await service.previewSend({ digestId, target: 'filehelper' })
  assert.equal(preview.capability.ok, true)
  assert.equal(preview.target.to, FILE_HELPER)
  assert.equal(preview.parts.length, 1)
  const helper = await service.sendDigest({ digestId, target: 'filehelper', mode: 'test', confirmed: true, sendToken: 't1' })
  assert.equal(helper.status, 'sent')
  assert.equal(tm.record.sends[0].to, FILE_HELPER)
  const group = await service.sendDigest({ digestId, target: 'group', mode: 'manual', confirmed: true, sendToken: 't2' })
  assert.equal(group.status, 'sent')
  assert.equal(tm.record.sends[1].to, GROUP_ID)
  const state = await service.loadTaskStore()
  assert.equal(state.tasks[0].sendTarget.type, 'group', '测试发送不覆盖正式目标')
  assert.equal((await service.getDigest(digestId)).send.status, 'sent')
  assert.ok((await service.listRuns({})).items.some((item) => item.type === 'send' && item.status === 'success'))
})

test('宿主提供账号身份时 self 目标可用；无发送权限时能力预检失败', async () => {
  const tm = createMockTm({ self: { wxid: 'wxid_self', nickname: '我' } })
  const service = createDigestService({ tm })
  const task = await saveTask(service)
  const job = await waitForJob(service, (await service.startGeneration({ taskId: task.id })).jobId)
  const sent = await service.sendDigest({ digestId: job.digestId, target: 'self', mode: 'test', confirmed: true, sendToken: 't' })
  assert.equal(sent.status, 'sent')
  assert.equal(tm.record.sends[0].to, 'wxid_self')

  const noPerm = createMockTm({ permissions: ['messages.query', 'render.html'] })
  const service2 = createDigestService({ tm: noPerm })
  const task2 = await saveTask(service2)
  const job2 = await waitForJob(service2, (await service2.startGeneration({ taskId: task2.id })).jobId)
  assert.equal(job2.status, 'done')
  await assert.rejects(service2.sendDigest({ digestId: job2.digestId, target: 'group', confirmed: true }), (error) => error.code === 'PERMISSION_DENIED')
  assert.equal((await service2.getDigest(job2.digestId)).ai.configured, false)
  assert.equal(noPerm.record.notifications.length, 0)
})

test('超长内容分段渲染且历史保留策略生效', async () => {
  const tm = createMockTm({ renderHeight: (request) => (request.html.match(/md-section/g) || []).length * 6_000 })
  const service = createDigestService({ tm, retention: { maxDigests: 1 } })
  const task = await saveTask(service)
  const job = await waitForJob(service, (await service.startGeneration({ taskId: task.id })).jobId)
  const digest = await service.getDigest(job.digestId)
  assert.equal(digest.render.split, true)
  assert.ok(digest.render.parts.length > 1)
  assert.equal(digest.render.unresolvedOverflow, false)
  const second = await waitForJob(service, (await service.startGeneration({ taskId: task.id })).jobId)
  assert.equal((await service.listDigests({})).total, 1)
  assert.equal(await service.getDigest(digest.id), null)
  assert.ok((await service.getDigest(second.digestId)).id)
  const overview = await service.overview()
  assert.equal(overview.digestCount, 1)
  assert.equal(overview.capabilities.selfIdentityAvailable, false)
  const secondDigest = await service.getDigest(second.digestId)
  const exported = await service.exportDigest(second.digestId)
  assert.equal(exported.files.length, secondDigest.render.parts.length)
  assert.ok(exported.files.every((file) => fs.existsSync(file) && file.includes('自定义AI晨报-产品测试群')))
  assert.equal((await service.deleteDigest(second.digestId)).removed, true)
})
