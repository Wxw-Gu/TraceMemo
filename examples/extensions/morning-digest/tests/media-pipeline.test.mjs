import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { processMedia, selectMediaTargets, BATCH_SIZE } = require('../lib/media-pipeline.js')
const { normalizeAnalysis } = require('../lib/config.js')

function messagesWithMedia(images, voices) {
  const list = []
  for (let index = 0; index < images; index += 1) list.push({ type: 'image', messageRef: `img-${index}` })
  for (let index = 0; index < voices; index += 1) list.push({ type: 'voice', messageRef: `voice-${index}` })
  return list
}

function batchTm(respond, calls) {
  return {
    media: {
      async batch(request) {
        calls.push(request)
        return { results: request.items.map((item, index) => respond(item, index)) }
      }
    }
  }
}

const ok = (item, result) => ({ index: 0, op: item.op, messageRef: item.messageRef, ok: true, result })

test('按上限选取最近的图片与语音并统计未处理数量', () => {
  const targets = selectMediaTargets(messagesWithMedia(25, 12), normalizeAnalysis({ maxImages: 20, maxVoices: 10 }))
  assert.equal(targets.images.length, 20)
  assert.equal(targets.images[0], 'img-24')
  assert.equal(targets.voices.length, 10)
  assert.equal(targets.imagesSkipped, 5)
  assert.equal(targets.voicesSkipped, 2)
})

test('逐项记账：成功 / 失败 / pending 分开计数，失败不中断', async () => {
  const calls = []
  const tm = batchTm((item, index) => {
    if (item.messageRef === 'img-1') return { index, op: item.op, messageRef: item.messageRef, ok: false, error: { code: 'MEDIA_NOT_FOUND', message: 'missing' } }
    if (item.messageRef === 'voice-0') return { ...ok(item), index, result: { state: 'pending' } }
    if (item.op === 'transcribeVoice') return { ...ok(item), index, result: { state: 'transcribed', transcript: '语音正文' } }
    if (item.op === 'analyzeImage') return { ...ok(item), index, result: { description: '一张公告截图' } }
    return { ...ok(item), index, result: { text: '公告正文' } }
  }, calls)
  const result = await processMedia(tm, messagesWithMedia(3, 2), normalizeAnalysis({ imageOcr: true, imageVision: true, maxImages: 10, maxVoices: 10 }), { grantedPermissions: ['media.ocr', 'ai.vision', 'media.transcribe'] })
  assert.equal(result.stats.images.attempted, 3)
  assert.equal(result.stats.images.succeeded, 2)
  assert.equal(result.stats.images.failed, 1)
  assert.equal(result.stats.vision.attempted, 3)
  assert.equal(result.stats.ocr.attempted, 3)
  assert.equal(result.stats.voices.transcribed, 1)
  assert.equal(result.stats.voices.pending, 1)
  assert.equal(result.stats.voices.failed, 0)
  assert.equal(result.annotations.get('img-2').status, 'ok')
  assert.match(result.annotations.get('img-2').text, /公告正文/)
  assert.match(result.annotations.get('img-2').text, /一张公告截图/)
  assert.match(result.annotations.get('voice-1').text, /语音正文/)
  assert.equal(result.annotations.get('img-1').status, 'failed')
  assert.equal(result.annotations.get('voice-0').status, 'pending')
})

test('批量调用整体失败时全部计为失败且不抛出', async () => {
  const tm = { media: { async batch() { throw new Error('CONCURRENCY_LIMITED') } } }
  const result = await processMedia(tm, messagesWithMedia(2, 1), normalizeAnalysis({}), { grantedPermissions: ['media.ocr', 'media.transcribe'] })
  assert.equal(result.stats.images.failed, 2)
  assert.equal(result.stats.voices.failed, 1)
})

test('权限不足时不发起对应操作；每批不超过 20 项', async () => {
  const calls = []
  const tm = batchTm((item) => ({ ...ok(item), result: item.op === 'ocrImage' ? { text: 't' } : { state: 'transcribed', transcript: 'v' } }), calls)
  await processMedia(tm, messagesWithMedia(45, 10), normalizeAnalysis({ maxImages: 45, maxVoices: 10, imageVision: true }), { grantedPermissions: ['media.ocr'] })
  assert.ok(calls.length > 0)
  assert.ok(calls.every((call) => call.items.length <= BATCH_SIZE))
  assert.ok(calls.flatMap((call) => call.items).every((item) => item.op === 'ocrImage'))
})
