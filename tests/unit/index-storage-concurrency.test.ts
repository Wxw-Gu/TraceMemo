import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { IndexStorageMigration } from '../../src/main/index-storage/index-storage-migration'
import { IndexLease } from '../../src/main/index-storage/index-lease'
import { IndexStorageService } from '../../src/main/index-storage/index-storage-service'
import {
  describeFilesystem,
  parseNetUseDrives,
  readIndexRootMarker
} from '../../src/main/index-storage/index-storage-paths'

/**
 * 并发与崩溃恢复用例：用真实子进程验证 O_EXCL / rename 的竞态。
 */

let sandbox: string
let bundlePath: string
let runnerPath: string

const CHILD = `
const fs = require('node:fs')
const { IndexStorageMigration } = require(process.argv[2])
const userData = process.argv[3]
const configFile = process.argv[4]
const targetParent = process.argv[5]
const mode = process.argv[6]
const rounds = Number(process.argv[7] || '1')
const crashAt = process.argv[8] || ''
const read = () => JSON.parse(fs.readFileSync(configFile, 'utf8'))
const migration = new IndexStorageMigration({
  userDataPath: userData,
  getConfiguredRoot: () => read().root,
  getStoredInstanceId: () => read().instanceId || '',
  setConfiguredRoot: (root, instanceId) => {
    const next = read(); next.root = root; next.instanceId = instanceId
    fs.writeFileSync(configFile, JSON.stringify(next))
    return { ok: true }
  },
  listRunningTasks: () => [],
  log: () => undefined,
  protectedRoots: []
})
if (crashAt) process.env.TRACEMEMO_MIGRATION_CRASH_AT = crashAt
if (mode === 'prepare') {
  const results = []
  for (let i = 0; i < rounds; i += 1) {
    const target = targetParent + '-' + process.pid + '-' + i
    fs.mkdirSync(target, { recursive: true })
    const outcome = migration.prepare({ parentDirectory: target })
    results.push(outcome.ok ? 'ok' : (outcome.code || 'fail'))
  }
  console.log(JSON.stringify(results))
} else {
  migration.runPendingPlan({}).then((result) => {
    console.log(JSON.stringify({ error: result.error || null }))
  })
}
`

interface Harness {
  userData: string
  configFile: string
  migration: IndexStorageMigration
  setRoot: (root: string, instanceId: string) => void
}

function createHarness(): Harness {
  const userData = path.join(sandbox, `ud-${Math.random().toString(16).slice(2)}`)
  fs.mkdirSync(userData, { recursive: true })
  const configFile = path.join(userData, 'config.json')
  fs.writeFileSync(configFile, JSON.stringify({ root: '', instanceId: '' }))
  const read = (): { root: string; instanceId: string } =>
    JSON.parse(fs.readFileSync(configFile, 'utf8')) as { root: string; instanceId: string }
  const write = (next: { root: string; instanceId: string }): void => {
    fs.writeFileSync(configFile, JSON.stringify(next))
  }
  const migration = new IndexStorageMigration({
    userDataPath: userData,
    getConfiguredRoot: () => read().root,
    getStoredInstanceId: () => read().instanceId,
    setConfiguredRoot: (root, instanceId) => {
      write({ root, instanceId })
      return { ok: true }
    },
    log: () => undefined,
    protectedRoots: []
  })
  return {
    userData,
    configFile,
    migration,
    setRoot: (root, instanceId) => write({ root, instanceId })
  }
}

/** 目标父目录必须先存在：校验层会拒绝"盘符都没挂上"的路径。 */
function mkTarget(name: string): string {
  const dir = path.join(sandbox, name)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function seed(root: string, rows = 20): void {
  for (const [relative, table] of [
    [path.join('knowledge', 'a'.repeat(32), 'knowledge.sqlite'), 'knowledge_chunks'],
    [path.join('image-text-index', 'b'.repeat(32), 'image-text-index.sqlite'), 'image_ocr_artifacts']
  ] as const) {
    const file = path.join(root, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const db = new DatabaseSync(file)
    db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;')
    db.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, t TEXT);`)
    const insert = db.prepare(`INSERT INTO ${table} (id, t) VALUES (?, ?);`)
    for (let i = 1; i <= rows; i += 1) insert.run(i, `x${i}`)
    db.close()
  }
}

function spawnPrepare(args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [runnerPath, bundlePath, ...args], {
      env: { ...process.env, TRACEMEMO_MIGRATION_CRASH_AT: '' }
    })
    let out = ''
    child.stdout.on('data', (chunk) => {
      out += String(chunk)
    })
    child.on('exit', (code) => resolve({ code, out: out.trim() }))
  })
}

beforeAll(async () => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-conc-'))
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
  fs.writeFileSync(runnerPath, CHILD)
}, 60_000)

afterAll(() => {
  fs.rmSync(sandbox, { recursive: true, force: true })
})

describe('并发 prepare（真实多进程）', () => {
  // 4 个真实子进程 + 全量并行测试时机器很忙，超时给足，避免测成"机器慢就红"。

  it('4 个进程各 prepare 8 次：计划始终可解析、无 .tmp 残留、无进程崩溃', async () => {
    const harness = createHarness()
    seed(harness.userData)
    const targetParent = path.join(sandbox, 'race-target')
    fs.mkdirSync(targetParent, { recursive: true })

    const runs = await Promise.all(
      [0, 1, 2, 3].map(() =>
        spawnPrepare([harness.userData, harness.configFile, targetParent, 'prepare', '8'])
      )
    )
    for (const run of runs) {
      expect(run.code).toBe(0)
      const results = JSON.parse(run.out) as string[]
      expect(results).toHaveLength(8)
      // 每个结果都必须是明确结论，不能是崩溃/异常。
      for (const result of results) expect(['ok', 'MIGRATION_IN_PROGRESS']).toContain(result)
    }
    // 计划文件必须完整可解析：并发写同名临时文件会留下半截 JSON。
    const plan = JSON.parse(
      fs.readFileSync(path.join(harness.userData, 'index-storage-migration.json'), 'utf8')
    )
    expect(plan.version).toBe(1)
    // 只断言没有半截 .tmp；陈旧锁的 .stale-* 中转文件允许残留。
    const temporary = fs
      .readdirSync(harness.userData)
      .filter((name) => name.endsWith('.tmp'))
    expect(temporary).toEqual([])
  }, 180_000)

  it('另一个存活实例持锁时，prepare 明确拒绝而不是崩溃', async () => {
    const harness = createHarness()
    seed(harness.userData)
    const lockPath = path.join(harness.userData, 'index-storage-migration.json.lock')
    // 用父进程 pid 冒充"另一个活着的实例"，token 故意不是自己的。
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: process.ppid, token: 'other-instance', startedAt: Date.now() })
    )
    const result = harness.migration.prepare({ parentDirectory: path.join(sandbox, 'held-target') })
    expect(result.ok).toBe(false)
    if (result.ok === false) {
      expect(result.code).toBe('MIGRATION_IN_PROGRESS')
      expect(result.error).toContain(String(process.ppid))
    }
    // 别人的锁不能被我们删掉。
    expect(fs.existsSync(lockPath)).toBe(true)
  })
})

describe('索引生命周期租约', () => {
  it('有普通实例在写时，迁移拒绝执行且不改动计划', async () => {
    const harness = createHarness()
    seed(harness.userData)
    const prepared = harness.migration.prepare({
      parentDirectory: mkTarget('lease-target')
    })
    expect(prepared.ok).toBe(true)

    // 另一个"活着的写者"（用父进程 pid 冒充）声明自己在用这份索引。
    const leaseDir = path.join(harness.userData, '.tracememo-lease')
    fs.mkdirSync(leaseDir, { recursive: true })
    fs.writeFileSync(
      path.join(leaseDir, `writer-${process.ppid}.json`),
      JSON.stringify({ pid: process.ppid, startedAt: Date.now() })
    )

    const outcome = await harness.migration.runPendingPlan({})
    expect(outcome.error).toContain('正在被其他 TraceMemo 实例使用')
    // 状态保持 pending：别的实例只是在用，重启后还要继续迁移，不能判失败。
    expect(harness.migration.readPlan()?.phase).toBe('pending')
    expect(fs.existsSync(path.join(harness.userData, 'knowledge'))).toBe(true)
  })

  it('迁移独占期间，普通实例拿不到写租约（必须放弃打开索引）', () => {
    const root = mkTarget('exclusive-root')
    const dir = path.join(root, '.tracememo-lease')
    fs.mkdirSync(dir, { recursive: true })
    // 用另一个 pid + 注入"存活"来模拟跨进程，避免同 pid 被当成自己人。
    fs.writeFileSync(
      path.join(dir, 'exclusive.json'),
      JSON.stringify({ pid: 424242, startedAt: Date.now() })
    )
    const lease = new IndexLease({
      root,
      isProcessAlive: (pid) => pid === 424242,
      now: () => Date.now()
    })
    const refused = lease.acquireWriter()
    expect(refused.ok).toBe(false)
    if (refused.ok === false) {
      expect(refused.reason).toBe('exclusive')
      expect(refused.holders).toEqual([424242])
    }

    // 独占释放后立刻可以当写者。
    fs.rmSync(path.join(dir, 'exclusive.json'), { force: true })
    expect(lease.acquireWriter().ok).toBe(true)
  })

  it('陈旧 pid 的写者不阻塞迁移，陈旧独占可被接管', () => {
    const root = path.join(sandbox, 'stale-lease-root')
    const dir = path.join(root, '.tracememo-lease')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'writer-999999999.json'),
      JSON.stringify({ pid: 999_999_999, startedAt: 0 })
    )
    fs.writeFileSync(
      path.join(dir, 'exclusive.json'),
      JSON.stringify({ pid: 999_999_999, startedAt: 0 })
    )
    const lease = new IndexLease({ root })
    expect(lease.liveWriters()).toEqual([])
    expect(lease.exclusiveHolder()).toBeNull()
    expect(lease.acquireExclusive().ok).toBe(true)
  })
})

describe('提交顺序与身份一致性', () => {
  const crashRun = (harness: Harness, targetParent: string, crashAt: string): void => {
    const result = require('node:child_process').spawnSync(
      process.execPath,
      [runnerPath, bundlePath, harness.userData, harness.configFile, targetParent, 'run', '1', crashAt],
      { encoding: 'utf8', env: { ...process.env, TRACEMEMO_MIGRATION_CRASH_AT: crashAt } }
    )
    expect(result.status).toBe(86)
  }

  it('配置写完后崩溃：重启复用同一 instanceId，marker 与配置一致', async () => {
    const harness = createHarness()
    seed(harness.userData)
    const targetParent = path.join(sandbox, 'id-target')
    fs.mkdirSync(targetParent, { recursive: true })
    expect(harness.migration.prepare({ parentDirectory: targetParent }).ok).toBe(true)

    crashRun(harness, targetParent, 'after-config')
    const before = JSON.parse(fs.readFileSync(harness.configFile, 'utf8')) as {
      root: string
      instanceId: string
    }
    expect(before.root).toContain('TraceMemo-Indexes')
    expect(before.instanceId).not.toBe('')
    const markerBefore = readIndexRootMarker(before.root)
    expect(markerBefore?.instanceId).toBe(before.instanceId)

    // 重启：必须复用原身份，不能重新生成。
    const outcome = await harness.migration.runPendingPlan({})
    expect(outcome.error).toBeUndefined()
    const after = JSON.parse(fs.readFileSync(harness.configFile, 'utf8')) as {
      root: string
      instanceId: string
    }
    expect(after.instanceId).toBe(before.instanceId)
    expect(readIndexRootMarker(after.root)?.instanceId).toBe(before.instanceId)
  }, 60_000)

  it('健康检查前崩溃：重启必须补做检查后才进入 cleanup-pending', async () => {
    const harness = createHarness()
    seed(harness.userData)
    const targetParent = path.join(sandbox, 'health-target')
    fs.mkdirSync(targetParent, { recursive: true })
    harness.migration.prepare({ parentDirectory: targetParent })
    crashRun(harness, targetParent, 'after-config')

    // 崩溃现场：卡在 committing，绝不能自称成功。
    expect(harness.migration.readPlanFromDisk()?.phase).toBe('committing')

    const outcome = await harness.migration.runPendingPlan({})
    expect(outcome.error).toBeUndefined()
    expect(harness.migration.readPlan()?.phase).toBe('cleanup-pending')
  }, 60_000)

  it('未完成校验时不提供清理入口', async () => {
    const harness = createHarness()
    seed(harness.userData)
    const targetParent = path.join(sandbox, 'guarded-cleanup')
    fs.mkdirSync(targetParent, { recursive: true })
    harness.migration.prepare({ parentDirectory: targetParent })
    crashRun(harness, targetParent, 'after-config')

    // 构造"配置已写、健康检查未跑完"的现场。
    const planPath = harness.migration.planPath
    const raw = JSON.parse(fs.readFileSync(planPath, 'utf8'))
    expect(raw.phase).toBe('committing')
    raw.cleanup = { sourceRoot: raw.sourceRoot, bytes: 1, done: false }
    fs.writeFileSync(planPath, JSON.stringify(raw, null, 2))
    harness.migration.readPlanFromDisk()

    const result = await harness.migration.cleanupSource()
    expect(result.ok).toBe(false)
    if (result.ok === false) expect(result.error).toContain('尚未完成校验')
    // 旧索引必须还在。
    expect(fs.existsSync(path.join(harness.userData, 'knowledge'))).toBe(true)
  }, 60_000)
})

describe('平台闸门（仅 Windows 提供迁移）', () => {
  it('supported:false 时拒绝全部迁移操作，summary 标记 supported:false', () => {
    const userData = path.join(sandbox, 'unsupported-ud')
    fs.mkdirSync(userData, { recursive: true })
    const service = new IndexStorageService({
      userDataPath: userData,
      supported: false,
      getConfiguredRoot: () => 'D:\\TraceMemo-Indexes',
      getStoredInstanceId: () => 'x',
      setConfiguredRoot: () => ({ ok: true }),
      log: () => undefined
    })
    for (const result of [
      service.prepareMigration(path.join(sandbox, 'unsupported-target')),
      service.prepareRestoreDefault(),
      service.discardPlan(),
      service.rebindStorage()
    ]) {
      expect(result.ok).toBe(false)
      if (result.ok === false) expect(result.code).toBe('UNSUPPORTED')
    }
    const summary = service.getSummary()
    expect(summary.supported).toBe(false)
    // 非 Windows 不干预索引可用性判断。
    expect(service.getAvailabilityGuard().ok).toBe(true)
  })
})

describe('本轮收窄确认', () => {
  it('rebindStorage 与迁移共用互斥：锁被占用时拒绝且不改 marker', () => {
    const harness = createHarness()
    const root = mkTarget('rebind-root')
    seed(root)
    const lockPath = path.join(harness.userData, 'index-storage-migration.json.lock')
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: process.ppid, token: 'other', startedAt: Date.now() })
    )
    const service = new IndexStorageService({
      userDataPath: harness.userData,
      getConfiguredRoot: () => root,
      getStoredInstanceId: () => '',
      setConfiguredRoot: () => ({ ok: true }),
      log: () => undefined
    })
    const result = service.rebindStorage()
    expect(result.ok).toBe(false)
    if (result.ok === false) expect(result.code).toBe('MIGRATION_IN_PROGRESS')
    // 锁持有者没被释放，也没被我们写入新的归属标记。
    expect(fs.existsSync(lockPath)).toBe(true)
    expect(fs.existsSync(path.join(root, '.tracememo-index-root.json'))).toBe(false)
  })

  it('目标目录被独占时，迁移拒绝（源、目标双向保护）', async () => {
    const harness = createHarness()
    seed(harness.userData)
    const targetParent = mkTarget('target-exclusive')
    expect(harness.migration.prepare({ parentDirectory: targetParent }).ok).toBe(true)
    const plan = harness.migration.readPlan()
    expect(plan).not.toBeNull()

    // 在 userData 旁路租约目录里放一份"别的进程"的独占声明。
    const key = require('node:crypto').createHash('sha256')
      .update((plan as { targetRoot: string }).targetRoot)
      .digest('hex')
      .slice(0, 16)
    const dir = path.join(harness.userData, '.tracememo-target-lease', key)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'exclusive.json'),
      // 用真实存活的父进程 pid 冒充别的实例：陈旧 pid 会被安全地当作无人持有。
      JSON.stringify({ pid: process.ppid, startedAt: Date.now() })
    )
    const outcome = await harness.migration.runPendingPlan({})
    expect(outcome.error).toContain('目标索引目录')
    expect(harness.migration.readPlan()?.phase).toBe('pending')
  })

  it('旧副本身份与迁移记录不符时拒绝清理', async () => {
    const harness = createHarness()
    seed(harness.userData)
    const targetParent = mkTarget('source-identity')
    harness.migration.prepare({ parentDirectory: targetParent })
    const outcome = await harness.migration.runPendingPlan({})
    expect(outcome.error).toBeUndefined()

    // 源根是默认 userData（无 marker）；人为给它写一份"别的实例"的标记。
    fs.writeFileSync(
      path.join(harness.userData, '.tracememo-index-root.json'),
      JSON.stringify({
        app: 'TraceMemo',
        owner: 'index-storage',
        schema: 1,
        createdAt: 1,
        instanceId: 'another-install',
        deviceId: '0'
      })
    )
    const result = await harness.migration.cleanupSource()
    expect(result.ok).toBe(false)
    if (result.ok === false) expect(result.error).toContain('归属身份')
    expect(fs.existsSync(path.join(harness.userData, 'knowledge'))).toBe(true)
  })

  it('Windows 网络盘识别有第二判据：net use 输出可解析且普通本地盘不误判', () => {
    const text = [
      'Status       Local     Remote                                 Network',
      '-------------------------------------------------------------------------------',
      'OK           Z:        \\\\nas\\share\\indexes   Microsoft Windows Network',
      'Unavailable  Y:        \\\\old\\share            Microsoft Windows Network',
      'OK           C:        C://path'
    ].join('\n')
    expect(parseNetUseDrives(text)).toEqual(['Z:', 'Y:'])
    if (process.platform === 'win32') {
      const normal = describeFilesystem(mkTarget('netdrive-check'))
      expect(normal.network).toBe(false)
    }
  })
})
