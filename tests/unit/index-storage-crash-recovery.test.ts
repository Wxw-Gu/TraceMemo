import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { build } from 'esbuild'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { IndexStorageMigration } from '../../src/main/index-storage/index-storage-migration'

/**
 * 崩溃恢复：**真进程退出**，不是抛异常。
 *
 * 为什么必须用子进程：`runPendingPlan` 里所有阶段都在 try/catch 内。在同一个
 * 进程里抛异常，测到的是"错误处理路径"；只有 process.exit 才能证明
 * "断电之后重新启动"能不能恢复。注入点是 `TRACEMEMO_MIGRATION_CRASH_AT`，
 * 生产环境不设置就没有任何影响。
 */

let sandbox: string
let bundlePath: string
let runnerPath: string

const CHILD_SOURCE = `
const fs = require('node:fs')
const { IndexStorageMigration } = require(process.argv[2])
const userData = process.argv[3]
const configFile = process.argv[4]
const mode = process.argv[5]
const targetParent = process.argv[6]
const crashAt = process.argv[7] || ''
const state = JSON.parse(fs.readFileSync(configFile, 'utf8'))
const persist = () => fs.writeFileSync(configFile, JSON.stringify(state))
const migration = new IndexStorageMigration({
  userDataPath: userData,
  getConfiguredRoot: () => state.root,
  getStoredInstanceId: () => state.instanceId || '',
  getStoredInstanceId: () => state.instanceId || '',
  setConfiguredRoot: (root, instanceId) => { state.root = root; state.instanceId = instanceId; persist(); return { ok: true } },
  listRunningTasks: () => [],
  log: () => undefined,
  protectedRoots: []
})
if (crashAt) process.env.TRACEMEMO_MIGRATION_CRASH_AT = crashAt
if (mode === 'prepare') {
  const result = migration.prepare({ parentDirectory: targetParent })
  console.log(JSON.stringify({ ok: result.ok }))
  process.exit(result.ok ? 0 : 2)
}
if (mode === 'run') {
  migration.runPendingPlan({}).then((result) => {
    console.log(JSON.stringify({ phase: migration.readPlan() && migration.readPlan().phase, error: result.error || null }))
  })
  return
}
if (mode === 'cleanup') {
  migration.cleanupSource().then((result) => console.log(JSON.stringify(result)))
}
`

function child(args: string[], env: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, [runnerPath, bundlePath, ...args], {
    encoding: 'utf8',
    env: { ...process.env, TRACEMEMO_MIGRATION_CRASH_AT: '', ...env }
  })
  return {
    status: result.status,
    stdout: result.stdout.trim(),
    stderr: result.stderr.trim()
  }
}

interface Harness {
  userData: string
  configFile: string
  state: { root: string; instanceId: string }
  migration: IndexStorageMigration
}

function createHarness(): Harness {
  const userData = path.join(sandbox, `ud-${Math.random().toString(16).slice(2)}`)
  fs.mkdirSync(userData, { recursive: true })
  const configFile = path.join(userData, 'config.json')
  const state = { root: '', instanceId: '' }
  fs.writeFileSync(configFile, JSON.stringify(state))
  const migration = new IndexStorageMigration({
    userDataPath: userData,
    getConfiguredRoot: () => {
      // 每次都从磁盘读：子进程改过配置后，父进程必须看到最新值。
      const current = JSON.parse(fs.readFileSync(configFile, 'utf8')) as {
        root: string
        instanceId: string
      }
      state.root = current.root
      state.instanceId = current.instanceId
      return current.root
    },
    getStoredInstanceId: () => {
      const current = JSON.parse(fs.readFileSync(configFile, 'utf8')) as { instanceId: string }
      return current.instanceId
    },
    setConfiguredRoot: (root, instanceId) => {
      state.root = root
      state.instanceId = instanceId
      fs.writeFileSync(configFile, JSON.stringify(state))
      return { ok: true }
    },
    log: () => undefined,
    protectedRoots: []
  })
  return { userData, configFile, state, migration }
}

function seed(root: string, rows = 40): void {
  const targets: Array<[string, string]> = [
    [path.join(root, 'knowledge', 'a'.repeat(32), 'knowledge.sqlite'), 'knowledge_chunks'],
    [path.join(root, 'image-text-index', 'b'.repeat(32), 'image-text-index.sqlite'), 'image_ocr_artifacts']
  ]
  for (const [file, table] of targets) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const db = new DatabaseSync(file)
    db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;')
    db.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, t TEXT);`)
    const insert = db.prepare(`INSERT INTO ${table} (id, t) VALUES (?, ?);`)
    db.exec('BEGIN;')
    for (let i = 1; i <= rows; i += 1) insert.run(i, `x${i}`)
    db.exec('COMMIT;')
    db.close()
  }
}

function countRows(file: string, table: string): number {
  const db = new DatabaseSync(file)
  try {
    return Number((db.prepare(`SELECT COUNT(*) c FROM ${table};`).get() as { c: number }).c)
  } finally {
    db.close()
  }
}

function stagingDirs(targetRoot: string): string[] {
  try {
    return fs.readdirSync(targetRoot).filter((name) => name.startsWith('.migration-'))
  } catch {
    return []
  }
}

beforeAll(async () => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-crash-'))
  bundlePath = path.join(sandbox, 'migration.bundle.cjs')
  await build({
    entryPoints: [path.resolve('src/main/index-storage/index-storage-migration.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: bundlePath,
    external: ['electron'],
    logLevel: 'silent'
  })
  runnerPath = path.join(sandbox, 'runner.cjs')
  fs.writeFileSync(runnerPath, CHILD_SOURCE)
}, 60_000)

afterAll(() => {
  fs.rmSync(sandbox, { recursive: true, force: true })
})

beforeEach(() => {
  // 每个用例独立的临时候选目录由 createHarness 负责。
})

describe('崩溃恢复（真实进程退出）', () => {
  it('copying 阶段被杀：源不动，重启后重来并成功', async () => {
    const harness = createHarness()
    seed(harness.userData)
    const targetParent = path.join(sandbox, 'target-copying')
    fs.mkdirSync(targetParent, { recursive: true })

    expect(
      child([harness.userData, harness.configFile, 'prepare', targetParent]).status
    ).toBe(0)
    const crashed = child([harness.userData, harness.configFile, 'run', targetParent], {
      TRACEMEMO_MIGRATION_CRASH_AT: 'copying'
    })
    expect(crashed.status).toBe(86)

    // 崩溃后：计划停在 copying（或 copying 之后的阶段），源数据一条不少。
    const plan = harness.migration.readPlan()
    expect(['copying', 'verifying']).toContain(plan?.phase)
    expect(countRows(
      path.join(harness.userData, 'knowledge', 'a'.repeat(32), 'knowledge.sqlite'),
      'knowledge_chunks'
    )).toBe(40)
    expect(harness.migration.readPlan()?.previousRoot).toBe('')

    // 重启：同一份 journal 继续。
    const outcome = await harness.migration.runPendingPlan({})
    expect(outcome.error).toBeUndefined()
    expect(harness.migration.readPlan()?.phase).toBe('cleanup-pending')
    const targetRoot = JSON.parse(fs.readFileSync(harness.configFile, 'utf8')).root as string
    expect(countRows(path.join(targetRoot, 'knowledge', 'a'.repeat(32), 'knowledge.sqlite'), 'knowledge_chunks')).toBe(40)
    expect(stagingDirs(targetRoot)).toEqual([])
  }, 60_000)

  it('verifying 阶段被杀：重启后重跑校验并完成', async () => {
    const harness = createHarness()
    seed(harness.userData)
    const targetParent = path.join(sandbox, 'target-verifying')
    fs.mkdirSync(targetParent, { recursive: true })
    child([harness.userData, harness.configFile, 'prepare', targetParent])
    const crashed = child([harness.userData, harness.configFile, 'run', targetParent], {
      TRACEMEMO_MIGRATION_CRASH_AT: 'verifying'
    })
    expect(crashed.status).toBe(86)
    expect(harness.migration.readPlan()?.phase).toBe('verifying')

    const outcome = await harness.migration.runPendingPlan({})
    expect(outcome.error).toBeUndefined()
    expect(harness.migration.readPlan()?.phase).toBe('cleanup-pending')
  }, 60_000)

  it('rename 完成但配置未写：重启后不会重复搬运，也不会把旧路径当新路径', async () => {
    const harness = createHarness()
    seed(harness.userData)
    const targetParent = path.join(sandbox, 'target-rename')
    fs.mkdirSync(targetParent, { recursive: true })
    child([harness.userData, harness.configFile, 'prepare', targetParent])
    const crashed = child([harness.userData, harness.configFile, 'run', targetParent], {
      TRACEMEMO_MIGRATION_CRASH_AT: 'after-rename'
    })
    expect(crashed.status).toBe(86)

    // 目标目录已就位，但配置还没提交 —— 这是最容易出现"两套路径都自称当前"的窗口。
    const before = JSON.parse(fs.readFileSync(harness.configFile, 'utf8'))
    expect(before.root).toBe('')
    const plan = harness.migration.readPlan()
    expect(plan?.phase).toBe('committing')

    const outcome = await harness.migration.runPendingPlan({})
    expect(outcome.error).toBeUndefined()
    const after = JSON.parse(fs.readFileSync(harness.configFile, 'utf8'))
    expect(after.root).toContain('TraceMemo-Indexes')
    expect(after.instanceId).not.toBe('')
    // 只有一份目标数据，没有被复制两遍。
    const targetRoot = after.root as string
    expect(fs.readdirSync(targetRoot).filter((n) => n.startsWith('.migration-'))).toEqual([])
    expect(
      countRows(path.join(targetRoot, 'knowledge', 'a'.repeat(32), 'knowledge.sqlite'), 'knowledge_chunks')
    ).toBe(40)
  }, 60_000)

  it('配置已写但状态未更新：重启后只补状态，不重新搬运', async () => {
    const harness = createHarness()
    seed(harness.userData)
    const targetParent = path.join(sandbox, 'target-config')
    fs.mkdirSync(targetParent, { recursive: true })
    child([harness.userData, harness.configFile, 'prepare', targetParent])
    const crashed = child([harness.userData, harness.configFile, 'run', targetParent], {
      TRACEMEMO_MIGRATION_CRASH_AT: 'after-config'
    })
    expect(crashed.status).toBe(86)

    const configured = JSON.parse(fs.readFileSync(harness.configFile, 'utf8'))
    expect(configured.root).toContain('TraceMemo-Indexes')
    const plan = harness.migration.readPlan()
    expect(plan?.phase).toBe('committing')

    const outcome = await harness.migration.runPendingPlan({})
    expect(outcome.error).toBeUndefined()
    expect(harness.migration.readPlan()?.phase).toBe('cleanup-pending')
    // 源索引仍在（清理要用户确认），数据没有被搬第二遍。
    expect(
      countRows(
        path.join(harness.userData, 'knowledge', 'a'.repeat(32), 'knowledge.sqlite'),
        'knowledge_chunks'
      )
    ).toBe(40)
  }, 60_000)

  it('清理旧副本中途被杀：重启后可继续清理', async () => {
    const harness = createHarness()
    seed(harness.userData)
    const targetParent = path.join(sandbox, 'target-cleanup')
    fs.mkdirSync(targetParent, { recursive: true })
    child([harness.userData, harness.configFile, 'prepare', targetParent])
    const migrated = child([harness.userData, harness.configFile, 'run', targetParent])
    expect(migrated.stdout).toContain('cleanup-pending')

    const crashed = child([harness.userData, harness.configFile, 'cleanup', targetParent], {
      TRACEMEMO_MIGRATION_CRASH_AT: 'cleanup-mid'
    })
    expect(crashed.status).toBe(86)

    const result = await harness.migration.cleanupSource()
    expect(result.ok).toBe(true)
    expect(fs.existsSync(path.join(harness.userData, 'knowledge'))).toBe(false)
    expect(fs.existsSync(path.join(harness.userData, 'image-text-index'))).toBe(false)
    expect(harness.migration.readPlan()?.phase).toBe('completed')
  }, 60_000)

  it('新索引首次读取失败：精确回退到原路径，两份数据都保留', async () => {
    const harness = createHarness()
    seed(harness.userData)
    const targetParent = path.join(sandbox, 'target-health')
    fs.mkdirSync(targetParent, { recursive: true })

    // 构造"崩溃在 committing 之后、配置已提交"的现场：目标数据已就位但内容坏了。
    const targetRoot = path.join(targetParent, 'TraceMemo-Indexes')
    const brokenDb = path.join(targetRoot, 'knowledge', 'a'.repeat(32), 'knowledge.sqlite')
    fs.mkdirSync(path.dirname(brokenDb), { recursive: true })
    fs.writeFileSync(brokenDb, 'this is not a sqlite database')

    const plan = {
      version: 1,
      phase: 'committing',
      sourceRoot: harness.userData,
      targetRoot,
      previousRoot: '',
      previousInstanceId: '',
      knowledgeAccounts: ['a'.repeat(32)],
      imageTextAccounts: ['b'.repeat(32)],
      totalBytes: 1024,
      copiedBytes: 1024,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      cleanup: null
    }
    fs.writeFileSync(harness.migration.planPath, JSON.stringify(plan))

    const outcome = await harness.migration.runPendingPlan({})
    expect(outcome.error).toContain('新索引无法读取')
    const stored = JSON.parse(fs.readFileSync(harness.configFile, 'utf8'))
    // 精确回退：配置回到迁移前（默认位置 = 空串），而不是留在一个打不开的新路径上。
    expect(stored.root).toBe('')
    expect(harness.migration.readPlan()?.phase).toBe('failed')
    // 源索引一条不少，坏掉的目标也没有被当成当前索引。
    expect(
      countRows(
        path.join(harness.userData, 'knowledge', 'a'.repeat(32), 'knowledge.sqlite'),
        'knowledge_chunks'
      )
    ).toBe(40)
  }, 60_000)
})
