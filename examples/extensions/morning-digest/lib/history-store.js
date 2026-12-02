'use strict'

/** 文件型历史存储：历史索引与运行记录只追加，账本按任务分段，全部落在扩展私有目录。 */

const fs = require('node:fs')
const path = require('node:path')

const HISTORY_FILE = 'history.jsonl'
const RUNS_FILE = 'runs.jsonl'
const LEDGER_FILE = 'ledger.json'
const DIGESTS_DIR = 'digests'
const EXPORTS_DIR = 'exports'
const MAX_RUNS_LINES = 2_000
const MAX_HISTORY_LINES = 1_000

function safeId(value) {
  return /^[A-Za-z0-9_-]{1,64}$/.test(String(value || ''))
}

function safeFileName(value, fallback = 'digest') {
  const cleaned = String(value || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
  return cleaned || fallback
}

function ensureJson(value, fallback) {
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

async function readJsonl(filePath) {
  try {
    const text = await fs.promises.readFile(filePath, 'utf8')
    const lines = []
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      const parsed = ensureJson(line, null)
      if (parsed && typeof parsed === 'object') lines.push(parsed)
    }
    return lines
  } catch {
    return []
  }
}

async function appendJsonl(filePath, entry, maxLines) {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true })
  await fs.promises.appendFile(filePath, `${JSON.stringify(entry)}\n`, 'utf8')
  if (maxLines) {
    const lines = await readJsonl(filePath)
    if (lines.length > maxLines) {
      const keep = lines.slice(-maxLines)
      const tmp = `${filePath}.tmp`
      await fs.promises.writeFile(tmp, keep.map((item) => JSON.stringify(item)).join('\n') + '\n', 'utf8')
      await fs.promises.rename(tmp, filePath)
    }
  }
}

function createHistoryStore(options) {
  const root = path.join(options.dataDir, 'morning-digest')
  const historyPath = path.join(root, HISTORY_FILE)
  const runsPath = path.join(root, RUNS_FILE)
  const ledgerPath = path.join(root, LEDGER_FILE)
  const digestsDir = path.join(root, DIGESTS_DIR)

  async function appendDigest(record, summary) {
    await fs.promises.mkdir(digestsDir, { recursive: true })
    await fs.promises.writeFile(
      path.join(digestsDir, `${record.id}.json`),
      JSON.stringify(record),
      'utf8'
    )
    await appendJsonl(historyPath, summary, MAX_HISTORY_LINES)
  }

  async function listDigests(filter = {}) {
    const offset = Math.max(0, Number(filter.offset) || 0)
    const limit = Math.max(1, Math.min(Number(filter.limit) || 20, 100))
    const lines = await readJsonl(historyPath)
    const seen = new Set()
    const unique = []
    for (const entry of lines.slice().reverse()) {
      if (seen.has(entry.id)) continue
      seen.add(entry.id)
      unique.push(entry)
    }
    const filtered = filter.taskId ? unique.filter((entry) => entry.taskId === filter.taskId) : unique
    return { items: filtered.slice(offset, offset + limit), total: filtered.length, offset, limit }
  }

  async function getDigest(id) {
    if (!safeId(id)) return null
    try {
      return ensureJson(await fs.promises.readFile(path.join(digestsDir, `${id}.json`), 'utf8'), null)
    } catch {
      return null
    }
  }

  async function unlinkQuiet(filePath) {
    if (!filePath || !path.isAbsolute(filePath)) return
    const resolved = path.resolve(filePath)
    if (!resolved.startsWith(path.resolve(options.dataDir) + path.sep)) return
    await fs.promises.unlink(resolved).catch(() => undefined)
  }

  async function removeDigest(id) {
    const record = await getDigest(id)
    if (!record) return false
    for (const part of (record.render && record.render.parts) || []) await unlinkQuiet(part.path)
    await fs.promises.unlink(path.join(digestsDir, `${id}.json`)).catch(() => undefined)
    const lines = await readJsonl(historyPath)
    const keep = lines.filter((entry) => entry.id !== id)
    const tmp = `${historyPath}.tmp`
    await fs.promises.writeFile(tmp, keep.map((item) => JSON.stringify(item)).join('\n') + (keep.length ? '\n' : ''), 'utf8')
    await fs.promises.rename(tmp, historyPath)
    return true
  }

  async function appendRun(entry) {
    await appendJsonl(runsPath, entry, MAX_RUNS_LINES)
  }

  async function listRuns(filter = {}) {
    const offset = Math.max(0, Number(filter.offset) || 0)
    const limit = Math.max(1, Math.min(Number(filter.limit) || 30, 200))
    const lines = await readJsonl(runsPath)
    const newest = lines.slice().reverse()
    return { items: newest.slice(offset, offset + limit), total: lines.length, offset, limit }
  }

  async function readLedger() {
    try {
      const parsed = ensureJson(await fs.promises.readFile(ledgerPath, 'utf8'), null)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }

  async function writeLedger(ledger) {
    await fs.promises.mkdir(root, { recursive: true })
    const tmp = `${ledgerPath}.tmp`
    await fs.promises.writeFile(tmp, JSON.stringify(ledger), 'utf8')
    await fs.promises.rename(tmp, ledgerPath)
  }

  async function getSlot(taskId, slotKey) {
    const ledger = await readLedger()
    return (ledger[taskId] && ledger[taskId][slotKey]) || null
  }

  async function setSlot(taskId, slotKey, value) {
    const ledger = await readLedger()
    ledger[taskId] = ledger[taskId] || {}
    ledger[taskId][slotKey] = value
    const keys = Object.keys(ledger[taskId]).sort()
    while (keys.length > 60) {
      delete ledger[taskId][keys.shift()]
    }
    await writeLedger(ledger)
  }

  /** 按数量与天数保留；返回被清理的晨报 id，调用方据此记运行记录。 */
  async function applyRetention(policy = {}) {
    const maxDigests = Math.max(1, Number(policy.maxDigests) || 60)
    const maxAgeDays = Math.max(1, Number(policy.maxAgeDays) || 30)
    const cutoff = (Number(policy.now) || Date.now()) - maxAgeDays * 24 * 60 * 60 * 1000
    const lines = await readJsonl(historyPath)
    const seen = new Set()
    const unique = []
    for (const entry of lines.slice().reverse()) {
      if (seen.has(entry.id)) continue
      seen.add(entry.id)
      unique.push(entry)
    }
    const victims = unique.filter((entry, index) => index >= maxDigests || entry.generatedAt < cutoff)
    for (const entry of victims) await removeDigest(entry.id)
    return victims.map((entry) => entry.id)
  }

  async function diskUsageBytes() {
    let total = 0
    const rendered = path.join(options.dataDir, 'rendered')
    try {
      const names = await fs.promises.readdir(rendered)
      for (const name of names) {
        if (!name.startsWith('md-') || !name.endsWith('.png')) continue
        const stat = await fs.promises.stat(path.join(rendered, name)).catch(() => null)
        if (stat) total += stat.size
      }
    } catch {
      total = 0
    }
    return total
  }

  async function exportDigest(record) {
    const targetDir = path.join(root, EXPORTS_DIR, record.id)
    await fs.promises.mkdir(targetDir, { recursive: true })
    const base = `自定义AI晨报-${safeFileName(record.groupName)}-${safeFileName(record.range.dateLabel)}`
    const written = []
    const parts = (record.render && record.render.parts) || []
    for (let index = 0; index < parts.length; index += 1) {
      const suffix = parts.length > 1 ? `-第${index + 1}部分` : ''
      const dest = path.join(targetDir, `${base}${suffix}.png`)
      await fs.promises.copyFile(parts[index].path, dest)
      written.push(dest)
    }
    return written
  }

  return {
    root,
    appendDigest,
    listDigests,
    getDigest,
    removeDigest,
    appendRun,
    listRuns,
    getSlot,
    setSlot,
    applyRetention,
    diskUsageBytes,
    exportDigest
  }
}

module.exports = {
  createHistoryStore,
  safeId,
  safeFileName,
  HISTORY_FILE,
  RUNS_FILE,
  LEDGER_FILE
}
