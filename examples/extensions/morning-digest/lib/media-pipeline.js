'use strict'

/** 媒体管线：按上限选取最近的图片与语音，经宿主批量接口做 OCR / 转写 / 视觉理解，并逐项记账。 */

const { throwIfAborted } = require('./message-fetcher')

/** tm.media.batch 单次最多 20 项，这是宿主硬限制。 */
const BATCH_SIZE = 20
const TRANSCRIBE_WAIT_MS = 20_000

function selectMediaTargets(messages, analysis) {
  const images = []
  const voices = []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    const messageRef = String((message && message.messageRef) || '').trim()
    if (!messageRef) continue
    if (message.type === 'image') images.push(messageRef)
    else if (message.type === 'voice') voices.push(messageRef)
  }
  const imageLimit = Number(analysis.maxImages) || 0
  const voiceLimit = Number(analysis.maxVoices) || 0
  return {
    images: images.slice(0, imageLimit),
    voices: voices.slice(0, voiceLimit),
    imagesSkipped: Math.max(0, images.length - imageLimit),
    voicesSkipped: Math.max(0, voices.length - voiceLimit)
  }
}

function buildBatches(targets, analysis, granted) {
  const items = []
  const expect = new Map()
  for (const messageRef of targets.images) {
    const plan = []
    if (analysis.imageVision && granted.has('ai.vision')) plan.push('analyzeImage')
    if (analysis.imageOcr && granted.has('media.ocr')) plan.push('ocrImage')
    if (plan.length === 0) continue
    expect.set(messageRef, { kind: 'image', ops: plan, texts: [], ok: false })
    for (const op of plan) items.push({ op, messageRef })
  }
  for (const messageRef of targets.voices) {
    if (!analysis.voiceTranscribe || !granted.has('media.transcribe')) continue
    expect.set(messageRef, { kind: 'voice', ops: ['transcribeVoice'], texts: [], ok: false, pending: false })
    items.push({ op: 'transcribeVoice', messageRef, options: { waitMs: TRANSCRIBE_WAIT_MS } })
  }
  const batches = []
  for (let index = 0; index < items.length; index += BATCH_SIZE) {
    batches.push(items.slice(index, index + BATCH_SIZE))
  }
  return { batches, expect }
}

function emptyStats(targets) {
  return {
    images: {
      total: targets.images.length,
      skipped: targets.imagesSkipped,
      attempted: 0,
      succeeded: 0,
      failed: 0
    },
    voices: {
      total: targets.voices.length,
      skipped: targets.voicesSkipped,
      attempted: 0,
      transcribed: 0,
      pending: 0,
      failed: 0
    },
    vision: { enabled: false, attempted: 0, succeeded: 0, failed: 0 },
    ocr: { attempted: 0, succeeded: 0, failed: 0 }
  }
}

function applyResult(entry, result) {
  if (!result) return
  if (entry.kind === 'image') {
    if (result.text) entry.texts.push(`[图片文字] ${String(result.text).trim()}`)
    if (result.description) {
      entry.texts.push(`[图片描述] ${String(result.description).trim()}`)
    }
    return
  }
  if (result.state === 'transcribed' && result.transcript) {
    entry.texts.push(`[语音转文字] ${String(result.transcript).trim()}`)
  }
}

/**
 * 处理媒体并返回逐项计数。
 * 失败项不会中断；转写 pending 单独计数，不当成成功也不当成失败。
 */
async function processMedia(tm, messages, analysis, options = {}) {
  const granted = new Set(options.grantedPermissions || [])
  const signal = options.signal
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {}
  const targets = selectMediaTargets(messages, analysis)
  const stats = emptyStats(targets)
  stats.vision.enabled = Boolean(analysis.imageVision && granted.has('ai.vision'))
  const annotations = new Map()
  const { batches, expect } = buildBatches(targets, analysis, granted)
  const imageRefs = new Set(targets.images)
  const voiceRefs = new Set(targets.voices)
  for (const messageRef of imageRefs) {
    if (!expect.has(messageRef)) annotations.set(messageRef, { kind: 'image', text: '', status: 'skipped' })
  }
  for (const messageRef of voiceRefs) {
    if (!expect.has(messageRef)) annotations.set(messageRef, { kind: 'voice', text: '', status: 'skipped' })
  }

  let processed = 0
  const totalItems = batches.reduce((sum, batch) => sum + batch.length, 0)
  for (const batch of batches) {
    throwIfAborted(signal)
    let results = []
    let batchError = null
    try {
      const response = await tm.media.batch({ items: batch, concurrency: 2 })
      results = Array.isArray(response && response.results) ? response.results : []
    } catch (error) {
      batchError = error
    }
    if (batchError) {
      for (const item of batch) {
        const entry = expect.get(item.messageRef)
        if (!entry) continue
        if (item.op === 'transcribeVoice') {
          stats.voices.attempted += 1
          stats.voices.failed += 1
        } else if (item.op === 'analyzeImage') {
          stats.vision.attempted += 1
          stats.vision.failed += 1
        } else {
          stats.ocr.attempted += 1
          stats.ocr.failed += 1
        }
        entry.error = batchError instanceof Error ? batchError.message : String(batchError)
      }
    } else {
      for (const result of results) {
        const item = batch[result && result.index]
        const entry = item ? expect.get(item.messageRef) : null
        if (!entry) continue
        if (result.ok && result.result) {
          if (item.op === 'transcribeVoice') {
            stats.voices.attempted += 1
            if (result.result.state === 'transcribed') {
              stats.voices.transcribed += 1
              entry.ok = true
            } else if (result.result.state === 'pending') {
              stats.voices.pending += 1
              entry.pending = true
            } else {
              stats.voices.failed += 1
            }
          } else if (item.op === 'analyzeImage') {
            stats.vision.attempted += 1
            stats.vision.succeeded += 1
            entry.ok = true
          } else {
            stats.ocr.attempted += 1
            stats.ocr.succeeded += 1
            entry.ok = true
          }
          applyResult(entry, result.result)
        } else {
          const code = result && result.error && result.error.code
          const message = (result && result.error && result.error.message) || '媒体处理失败'
          if (item.op === 'transcribeVoice') {
            stats.voices.attempted += 1
            stats.voices.failed += 1
          } else if (item.op === 'analyzeImage') {
            stats.vision.attempted += 1
            stats.vision.failed += 1
          } else {
            stats.ocr.attempted += 1
            stats.ocr.failed += 1
          }
          entry.error = code ? `${code}: ${message}` : message
        }
      }
    }
    processed += batch.length
    onProgress({ processed, total: totalItems })
  }

  for (const [messageRef, entry] of expect.entries()) {
    const text = entry.texts.join('；').slice(0, 800)
    let status = 'failed'
    if (entry.kind === 'voice') status = entry.ok ? 'ok' : entry.pending ? 'pending' : 'failed'
    else if (entry.ok) status = 'ok'
    annotations.set(messageRef, {
      kind: entry.kind,
      text,
      status,
      ...(entry.error ? { error: String(entry.error).slice(0, 200) } : {})
    })
  }
  // 图片计数按「条」而不是按「操作」：一张图可能同时走 OCR 与视觉理解。
  let imageEntries = 0
  let imageOk = 0
  for (const entry of expect.values()) {
    if (entry.kind !== 'image') continue
    imageEntries += 1
    if (entry.ok) imageOk += 1
  }
  stats.images.attempted = imageEntries
  stats.images.succeeded = imageOk
  stats.images.failed = imageEntries - imageOk
  return { annotations, stats }
}

module.exports = {
  BATCH_SIZE,
  TRANSCRIBE_WAIT_MS,
  selectMediaTargets,
  buildBatches,
  processMedia
}
