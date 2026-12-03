import test from 'node:test'
import assert from 'node:assert/strict'

import { require } from './helpers/fixture.mjs'

const { createLedger } = require('../lib/ledger.js')

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

async function tempLedger(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tm-vb-ledger-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  return path.join(dir, 'nested', 'seen.jsonl')
}

test('台账写入后可查询且重启后仍在', async (t) => {
  const file = await tempLedger(t)
  const first = createLedger({ file })
  first.load()
  await first.remember('message:a', 1)
  await first.remember('message:b', 2)
  assert.equal(first.has('message:a'), true)

  const second = createLedger({ file })
  second.load()
  assert.equal(second.has('message:a'), true)
  assert.equal(second.has('message:b'), true)
  assert.equal(second.size(), 2)
})

test('重复 id 只写一次', async (t) => {
  const file = await tempLedger(t)
  const ledger = createLedger({ file })
  ledger.load()
  assert.equal(await ledger.remember('message:a', 1), true)
  assert.equal(await ledger.remember('message:a', 2), false)
  assert.equal(ledger.size(), 1)
})

test('损坏行被跳过', async (t) => {
  const file = await tempLedger(t)
  await fsp.mkdir(path.dirname(file), { recursive: true })
  await fsp.writeFile(file, '{"id":"message:a","at":1}\nnot json\n{"id":""}\n')
  const ledger = createLedger({ file })
  const result = ledger.load()
  assert.equal(result.loaded, 1)
  assert.equal(ledger.has('message:a'), true)
})

test('台账文件不存在时从空开始', async (t) => {
  const file = await tempLedger(t)
  const ledger = createLedger({ file })
  assert.deepEqual(ledger.load(), { loaded: 0, total: 0, compacted: false })
  assert.equal(ledger.has('anything'), false)
})

test('超过两倍上限后压缩到上限条数', async (t) => {
  const file = await tempLedger(t)
  const ledger = createLedger({ file, maxEntries: 10 })
  ledger.load()
  for (let index = 0; index < 25; index += 1) {
    // eslint-disable-next-line no-await-in-loop
    await ledger.remember(`message:${index}`, index)
  }
  await ledger.flush()
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
  assert.ok(lines.length <= 20)
  const reloaded = createLedger({ file, maxEntries: 10 })
  reloaded.load()
  assert.equal(reloaded.has('message:24'), true)
})

test('空 id 不写入', async (t) => {
  const file = await tempLedger(t)
  const ledger = createLedger({ file })
  ledger.load()
  assert.equal(await ledger.remember('', 1), false)
  assert.equal(ledger.size(), 0)
})
