'use strict'

/** 离线渲染：超长内容自动分段成多张 PNG，任何一段触顶都视为溢出而不是静默裁剪。 */

/** 宿主对扩展渲染高度的硬上限，超过即被裁剪，所以必须按它分段。 */
const MAX_HEIGHT = 16_000
const SAFETY_PX = 8
const RENDER_TIMEOUT_MS = 30_000
const MAX_PARTS = 24

function partFileName(stem, index) {
  return `md-${stem}-p${index}.png`
}

/**
 * 先整份渲染；触顶时二分区块直到每段都在上限内，列表区块单独溢出时再切小。
 * 列表切小会改变区块索引，solve 把新增数量向上返回，调用方据此平移后续区间。
 */
async function renderDigestImages(tm, options) {
  const plan = options.plan
  const width = options.width
  const stem = options.stem
  const maxHeight = Math.min(options.maxHeight || MAX_HEIGHT, MAX_HEIGHT)
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {}
  const memo = new Map()
  const ranges = []
  const unresolved = []
  let renderCount = 0

  const renderRange = async (from, to, label) => {
    const key = `${from}:${to}:${label || ''}`
    if (memo.has(key)) return memo.get(key)
    renderCount += 1
    onProgress({ renderCount })
    const rendered = await tm.render.htmlToImage({
      html: plan.renderPart(from, to, label),
      css: plan.css,
      fileName: partFileName(stem, renderCount),
      width,
      maxHeight,
      backgroundColor: options.backgroundColor || '#ffffff',
      timeoutMs: RENDER_TIMEOUT_MS
    })
    const result = {
      from,
      to,
      label: label || '',
      path: rendered.path,
      previewUrl: rendered.previewUrl || '',
      width: rendered.width,
      height: rendered.height,
      pixelWidth: rendered.pixelWidth || rendered.width,
      pixelHeight: rendered.pixelHeight || rendered.height,
      deviceScaleFactor: rendered.deviceScaleFactor || 1,
      bytes: rendered.bytes,
      sha256: rendered.sha256 || ''
    }
    memo.set(key, result)
    return result
  }

  const fits = (result) => result.height < maxHeight - SAFETY_PX
  const total = Math.max(1, plan.sectionCount)

  const solve = async (from, to) => {
    if (ranges.length >= MAX_PARTS - 1) {
      ranges.push({ from, to, unresolved: true })
      return 0
    }
    const result = await renderRange(from, to, '')
    if (fits(result)) {
      ranges.push({ from, to, unresolved: false })
      return 0
    }
    if (to - from > 1) {
      const mid = Math.floor((from + to) / 2)
      const leftAdded = await solve(from, mid)
      const rightAdded = await solve(mid + leftAdded, to + leftAdded)
      return leftAdded + rightAdded
    }
    const inserted = plan.rechunk(from)
    if (inserted > 0) {
      memo.clear()
      const inner = await solve(from, to + inserted)
      return inserted + inner
    }
    unresolved.push(plan.sectionName ? plan.sectionName(from) : String(from))
    ranges.push({ from, to, unresolved: true })
    return 0
  }

  const full = await renderRange(0, total, '')
  if (fits(full)) {
    return { parts: [full], split: false, unresolvedOverflow: false, renderCount, warnings: plan.warnings }
  }

  await solve(0, total)

  // 分段数确定后再补一次带「第 k/n 部分」标记的正式渲染，探测用的无标记版本不作为成品。
  const parts = []
  for (let index = 0; index < ranges.length; index += 1) {
    const range = ranges[index]
    const label = `第 ${index + 1}/${ranges.length} 部分`
    const part = await renderRange(range.from, range.to, label)
    parts.push({ ...part, unresolved: range.unresolved === true })
  }
  return {
    parts,
    split: parts.length > 1,
    unresolvedOverflow: unresolved.length > 0 || parts.some((part) => part.unresolved),
    unresolved,
    renderCount,
    warnings: plan.warnings
  }
}

module.exports = {
  MAX_HEIGHT,
  MAX_PARTS,
  RENDER_TIMEOUT_MS,
  partFileName,
  renderDigestImages
}
