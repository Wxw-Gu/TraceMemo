#!/usr/bin/env node
/**
 * 索引迁移压测工具（Issue #86）。
 *
 * 用**真实数据**跑「生成 → 准备 → 复制 → 校验 → 提交 → 清理」全流程，输出可复现的数字：
 * 复制字节数、耗时、平均速度、主进程峰值 RSS、进度事件数、清理前后磁盘占用。
 *
 * 用法（路径全部由参数给出，脚本内不写死任何本机路径）：
 *
 *   node scripts/index-storage-migration-bench.cjs --size-mb 1500 --target-parent "<目标父目录>"
 *
 * 可选：
 *   --source-dir <dir>      源 userData（默认系统临时目录下新建）
 *   --rows-mb <n>           每 MB 数据对应的行数密度（默认 128，行越大越接近真实 blob）
 *   --keep                  保留源与目标（默认保留目标、删除源）
 *   --cancel-at <ratio>     0~1，复制到该比例时取消（验证中断恢复）
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')

const ROOT = path.resolve(__dirname, '..')

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  if (index === -1) return fallback
  const value = process.argv[index + 1]
  return value && !value.startsWith('--') ? value : true
}

async function compileBundle() {
  const esbuild = require(path.join(ROOT, 'node_modules/esbuild'))
  const outfile = path.join(os.tmpdir(), `tm-migration-bench-${process.pid}.cjs`)
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/main/index-storage/index-storage-migration.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    external: ['electron'],
    logLevel: 'silent'
  })
  return outfile
}

/** 生成真实体量的 SQLite（随机内容 + WAL 里留一段未合并事务），不是稀疏文件。 */
function seed(sourceDir, sizeMb, rowsPerMb) {
  const targets = [
    {
      file: path.join(sourceDir, 'knowledge', 'a'.repeat(32), 'knowledge.sqlite'),
      table: 'knowledge_chunks',
      share: 0.75
    },
    {
      file: path.join(sourceDir, 'image-text-index', 'b'.repeat(32), 'image-text-index.sqlite'),
      table: 'image_ocr_artifacts',
      share: 0.25
    }
  ]
  let writtenBytes = 0
  const startedAt = Date.now()
  for (const target of targets) {
    fs.mkdirSync(path.dirname(target.file), { recursive: true })
    const db = new DatabaseSync(target.file)
    db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; PRAGMA synchronous = OFF;')
    db.exec(`CREATE TABLE ${target.table} (id INTEGER PRIMARY KEY, payload BLOB NOT NULL);`)
    const insert = db.prepare(`INSERT INTO ${target.table} (id, payload) VALUES (?, ?);`)
    const targetBytes = Math.floor(sizeMb * 1024 * 1024 * target.share)
    const rowBytes = 4096
    const rows = Math.max(1, Math.floor(targetBytes / rowBytes))
    db.exec('BEGIN;')
    for (let i = 1; i <= rows; i += 1) {
      insert.run(i, crypto.randomBytes(rowBytes))
      writtenBytes += rowBytes
    }
    db.exec('COMMIT;')
    // 故意留 200 行只在 WAL 里：迁移必须把 WAL 一起搬走。
    db.exec('BEGIN;')
    for (let i = rows + 1; i <= rows + 200; i += 1) insert.run(i, crypto.randomBytes(rowBytes))
    db.exec('COMMIT;')
    db.close()
  }
  return { writtenBytes, seedMs: Date.now() - startedAt }
}

function dirSize(directory) {
  let total = 0
  const walk = (current) => {
    let entries
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const target = path.join(current, entry.name)
      if (entry.isDirectory()) walk(target)
      else if (entry.isFile()) {
        try {
          total += fs.statSync(target).size
        } catch {
          // 文件在扫描中消失（清理），忽略。
        }
      }
    }
  }
  walk(directory)
  return total
}

function freeBytes(targetPath) {
  const stats = fs.statfsSync(targetPath)
  return stats.bavail * stats.bsize
}

async function main() {
  const sizeMb = Number(arg('size-mb', 1500))
  const rowsPerMb = Number(arg('rows-mb', 128))
  const keep = Boolean(arg('keep', false))
  const cancelAt = arg('cancel-at', null)
  const targetParent =
    String(arg('target-parent', path.join(os.tmpdir(), 'tracememo-bench-target'))) || ''
  const sourceDir = String(
    arg('source-dir', fs.mkdtempSync(path.join(os.tmpdir(), 'tracememo-bench-src-')))
  )

  fs.mkdirSync(sourceDir, { recursive: true })
  fs.mkdirSync(targetParent, { recursive: true })

  console.log(`[bench] source=${sourceDir}`)
  console.log(`[bench] target parent=${targetParent}`)
  const seeded = seed(sourceDir, sizeMb, rowsPerMb)
  const sourceBytes = dirSize(sourceDir)
  console.log(
    `[bench] 生成完成：${(sourceBytes / 1048576).toFixed(1)} MB（${seeded.seedMs} ms，含未合并 WAL）`
  )

  const bundle = await compileBundle()
  const { IndexStorageMigration } = require(bundle)

  const state = { root: '', instanceId: '' }
  const configFile = path.join(sourceDir, 'bench-config.json')
  fs.writeFileSync(configFile, JSON.stringify(state))
  const migration = new IndexStorageMigration({
    userDataPath: sourceDir,
    getConfiguredRoot: () => state.root,
    getStoredInstanceId: () => state.instanceId,
    setConfiguredRoot: (root, instanceId) => {
      state.root = root
      state.instanceId = instanceId
      fs.writeFileSync(configFile, JSON.stringify(state))
      return { ok: true }
    },
    log: () => undefined,
    listRunningTasks: () => [],
    protectedRoots: []
  })

  const prepared = migration.prepare({ parentDirectory: targetParent })
  if (prepared.ok !== true) {
    console.error('[bench] 规划失败', prepared)
    process.exit(2)
  }
  const targetRoot = prepared.plan.targetRoot
  console.log(`[bench] 计划：${sourceBytes} bytes → ${targetRoot}`)

  let peakRss = 0
  const rssTimer = setInterval(() => {
    peakRss = Math.max(peakRss, process.memoryUsage().rss)
  }, 50)

  const marks = {}
  let progressEvents = 0
  const controller = new AbortController()
  const startedAt = Date.now()
  let cancelled = false
  const outcome = await migration.runPendingPlan({
    signal: controller.signal,
    onProgress: (progress) => {
      progressEvents += 1
      if (!marks[progress.phase]) marks[progress.phase] = Date.now() - startedAt
      if (cancelAt && progress.phase === 'copying') {
        const ratio = progress.totalBytes ? progress.copiedBytes / progress.totalBytes : 0
        if (ratio >= Number(cancelAt) && !cancelled) {
          cancelled = true
          controller.abort()
        }
      }
    }
  })
  const totalMs = Date.now() - startedAt
  clearInterval(rssTimer)

  const plan = migration.readPlan()
  const copiedBytes = plan ? plan.copiedBytes : 0
  const copyMs = (marks.verifying || marks.committing || totalMs) - (marks.copying || 0)
  const verifyMs =
    marks.committing !== undefined ? marks.committing - (marks.verifying || marks.committing) : 0

  console.log(
    JSON.stringify(
      {
        sizeMb,
        copiedBytes,
        totalMs,
        copyMs,
        verifyMs,
        throughputMBps: copyMs > 0 ? Number((copiedBytes / 1048576 / (copyMs / 1000)).toFixed(1)) : 0,
        peakRssMb: Number((peakRss / 1048576).toFixed(1)),
        progressEvents,
        phase: plan ? plan.phase : null,
        error: outcome.error || null,
        cancelled
      },
      null,
      2
    )
  )

  if (!cancelled && outcome.error == null) {
    // 旧副本在源盘（通常是系统盘），释放的也是源盘空间；目标盘清理前后不变。
    const sourceDiskBefore = freeBytes(path.dirname(sourceDir))
    const cleanup = await migration.cleanupSource()
    const sourceDiskAfter = freeBytes(path.dirname(sourceDir))
    console.log(
      JSON.stringify(
        {
          cleanupOk: cleanup.ok,
          freedBytes: cleanup.freedBytes || 0,
          sourceStillExists: fs.existsSync(path.join(sourceDir, 'knowledge')),
          targetDirBytes: dirSize(targetRoot),
          sourceDiskFreedBytes: sourceDiskAfter - sourceDiskBefore
        },
        null,
        2
      )
    )
  }

  if (!keep) {
    fs.rmSync(sourceDir, { recursive: true, force: true })
    fs.rmSync(targetParent, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error('[bench] 失败：', error && error.stack ? error.stack : error)
  process.exit(1)
})
