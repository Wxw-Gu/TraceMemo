'use strict'

/**
 * 已处理事件台账：JSONL 追加写入，重启后仍能拦住补投的同一条消息。
 *
 * 只记事件 id 与时间，不记正文、发送者与来源链接。
 */

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

const DEFAULT_MAX_ENTRIES = 2_000
const MAX_LINE_LENGTH = 200

function createLedger(options = {}) {
  const file = options.file
  const maxEntries = Math.max(10, Math.trunc(Number(options.maxEntries) || DEFAULT_MAX_ENTRIES))
  if (!file) throw new Error('台账需要文件路径')
  const seen = new Set()
  let order = []
  let lineCount = 0
  let writeChain = Promise.resolve()

  function load() {
    try {
      const content = fs.readFileSync(file, 'utf8')
      const lines = content.split('\n')
      const entries = []
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed || trimmed.length > MAX_LINE_LENGTH) continue
        try {
          const parsed = JSON.parse(trimmed)
          const id = String(parsed && parsed.id ? parsed.id : '')
          if (!id) continue
          entries.push({ id, at: Number(parsed.at) || 0 })
        } catch {
          // 半行写入或人为损坏的行直接跳过，不影响其余记录。
        }
      }
      lineCount = entries.length
      const kept = entries.slice(-maxEntries)
      seen.clear()
      for (const entry of kept) seen.add(entry.id)
      order = kept.map((entry) => entry.id)
      return { loaded: kept.length, total: entries.length, compacted: entries.length > maxEntries }
    } catch (error) {
      if (error && error.code !== 'ENOENT') throw error
      return { loaded: 0, total: 0, compacted: false }
    }
  }

  async function compact() {
    const lines = order
      .slice(-maxEntries)
      .map((id) => JSON.stringify({ id, at: 0 }))
    order = order.slice(-maxEntries)
    lineCount = order.length
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, lines.length ? `${lines.join('\n')}\n` : '')
  }

  function has(id) {
    return seen.has(String(id || ''))
  }

  function remember(id, at) {
    const key = String(id || '').trim()
    if (!key) return Promise.resolve(false)
    if (seen.has(key)) return Promise.resolve(false)
    seen.add(key)
    order.push(key)
    lineCount += 1
    const line = `${JSON.stringify({ id: key, at: Number(at) || Date.now() })}\n`
    writeChain = writeChain
      .then(async () => {
        await fsp.mkdir(path.dirname(file), { recursive: true })
        await fsp.appendFile(file, line)
        if (lineCount > maxEntries * 2) await compact()
      })
      .catch(() => undefined)
    return writeChain.then(() => true)
  }

  return {
    load,
    has,
    remember,
    size: () => seen.size,
    flush: () => writeChain
  }
}

module.exports = { DEFAULT_MAX_ENTRIES, createLedger }
