import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import { pipeline } from 'stream/promises'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  INDEX_STORAGE_IMAGE_TEXT_DIR,
  INDEX_STORAGE_KNOWLEDGE_DIR,
  INDEX_STORAGE_MARKER_FILE,
  type IndexStorageActionResult,
  type IndexStorageFailure,
  type IndexStorageMigrationPhase,
  type IndexStorageMigrationPlan,
  type IndexStorageDiskSpace,
  type IndexStorageMigrationProgress,
  type IndexStoragePrepareOutcome
} from '../../shared/index-storage'
import { IndexLease } from './index-lease'
import {
  assertOwnedIndexDirectory,
  getDiskSpace as defaultGetDiskSpace,
  imageTextRootOf,
  isInsideRealPath,
  isSamePath,
  knowledgeRootOf,
  measureDirectory,
  probeWritable,
  readIndexRootMarker,
  resolveIndexStorageLayout,
  validateIndexStorageTarget,
  writeIndexRootMarker
} from './index-storage-paths'

/**
 * 索引迁移状态机（Issue #86）。
 *
 * 设计底线，任何改动都不能破坏：
 * 1. **源数据在新索引验证通过且路径配置可靠落盘之前绝不被删除。**
 * 2. 迁移只在重启后、索引服务初始化**之前**执行 —— 不在运行中热切 SQLite 句柄。
 * 3. 所有阶段都可中断：中断后源索引完好，重跑会从 staging 重来，不做"半截提交"。
 */

const PLAN_FILE = 'index-storage-migration.json'
const STAGING_PREFIX = '.migration-'
const ACCOUNT_SEGMENT = /^[a-f0-9]{32}$/
const FSYNC_CHUNK = 1024 * 1024
const PROGRESS_INTERVAL_MS = 120

export interface MigrationLogger {
  (level: 'info' | 'warn' | 'error', message: string, details?: Record<string, unknown>): void
}

export interface IndexStorageMigrationDeps {
  userDataPath: string
  /** 读取当前配置的 indexStorageRoot（空串 = 默认位置）。 */
  getConfiguredRoot: () => string
  /** 原子写 settings（路径 + 存储实例身份），并回读确认。失败必须如实返回。 */
  setConfiguredRoot: (root: string, instanceId: string) => { ok: true } | { ok: false; error: string }
  log: MigrationLogger
  now?: () => number
  /** 当前配置里绑定的实例身份（提交前置记录，回退用）。 */
  getStoredInstanceId?: () => string
  /** 当前是否有索引任务在跑（迁移计划阶段用于拦截）。 */
  listRunningTasks?: () => string[]
  /** 仅测试注入：覆盖系统保护目录列表。 */
  protectedRoots?: string[]
  /** 仅测试注入：替换磁盘空间探测（真实实现走 fs.statfs）。 */
  diskSpace?: (targetPath: string) => IndexStorageDiskSpace | null
}

export interface RunMigrationOptions {
  signal?: AbortSignal
  onProgress?: (progress: IndexStorageMigrationProgress) => void
}

export interface RunMigrationOutcome {
  ran: boolean
  plan: IndexStorageMigrationPlan | null
  error?: string
}

function emptyPlan(now: number, sourceRoot: string, targetRoot: string): IndexStorageMigrationPlan {
  return {
    version: 1,
    phase: 'pending',
    sourceRoot,
    targetRoot,
    knowledgeAccounts: [],
    imageTextAccounts: [],
    totalBytes: 0,
    copiedBytes: 0,
    createdAt: now,
    updatedAt: now,
    cleanup: null
  }
}

function accountDirectories(root: string): string[] {
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && ACCOUNT_SEGMENT.test(entry.name))
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

/**
 * 故障注入点（仅测试用，生产环境无副作用）。
 *
 * `TRACEMEMO_MIGRATION_CRASH_AT=<point>` 时在该点**真进程退出**（exit code 86），
 * 用来验证"半途断电"之后状态机能不能安全恢复。刻意用 process.exit 而不是抛异常：
 * 抛异常会被 try/catch 接住，测出来的是"错误处理"，不是"崩溃恢复"。
 */
function crashPoint(point: string): void {
  if (process.env.TRACEMEMO_MIGRATION_CRASH_AT !== point) return
  // 先确保状态已经落盘，模拟"刚写完 journal 就断电"。
  process.exit(86)
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const error = new Error('migration-aborted')
    error.name = 'AbortError'
    throw error
  }
}

async function fsyncFile(filePath: string): Promise<void> {
  const handle = await fsp.open(filePath, 'r+')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/**
 * 流式复制（跨磁盘必须复制，不能 rename）。
 *
 * 一律走 stream：一个 8GB 的 knowledge.sqlite `readFileSync` 会直接把主进程 OOM，
 * 而迁移本来就是"用户 C 盘满了"的场景，最不能接受的就是再吃一份内存。
 */
async function copyFileStreaming(
  source: string,
  destination: string,
  onBytes: (bytes: number) => void,
  signal?: AbortSignal
): Promise<void> {
  await fsp.mkdir(path.dirname(destination), { recursive: true })
  const readStream = fs.createReadStream(source, { highWaterMark: FSYNC_CHUNK })
  readStream.on('data', (chunk) => onBytes(chunk.length))
  const writeStream = fs.createWriteStream(destination)
  await pipeline(readStream, writeStream, { signal })
  const sourceStat = await fsp.stat(source)
  await fsp.utimes(destination, sourceStat.atime, sourceStat.mtime).catch(() => undefined)
  await fsyncFile(destination)
}

async function copyTree(
  sourceRoot: string,
  destinationRoot: string,
  onBytes: (bytes: number) => void,
  signal?: AbortSignal
): Promise<void> {
  if (!fs.existsSync(sourceRoot)) {
    await fsp.mkdir(destinationRoot, { recursive: true })
    return
  }
  await fsp.mkdir(destinationRoot, { recursive: true })
  const entries = await fsp.readdir(sourceRoot, { withFileTypes: true })
  for (const entry of entries) {
    assertNotAborted(signal)
    const source = path.join(sourceRoot, entry.name)
    const destination = path.join(destinationRoot, entry.name)
    if (entry.isDirectory()) {
      await copyTree(source, destination, onBytes, signal)
    } else if (entry.isSymbolicLink()) {
      // 索引目录里不该出现链接；出现说明有人在里面做了手工映射，直接拒绝而不是跟着跑。
      throw new Error(`索引目录内存在符号链接，已中止迁移：${entry.name}`)
    } else if (entry.isFile()) {
      await copyFileStreaming(source, destination, onBytes, signal)
    }
  }
}

interface DatabaseFingerprint {
  file: string
  tables: Record<string, number>
  /** 每张表的「行数:内容摘要」，用来抓"行数一致但内容不同"。 */
  digests: Record<string, string>
  integrity: string
}

/**
 * 打开一个派生库：合并 WAL、跑 integrity_check、数出每张表的行数。
 *
 * 这是「迁移前后数量一致」的唯一证据来源 —— 只比文件大小等于什么都没验证，
 * SQLite 复制出错时文件大小经常照样一致。
 */
/** 每张表的「行数 + 内容摘要」：行数一致但内容被写坏，是这个摘要要抓的情况。 */
function tableDigest(db: DatabaseSync, table: string): { rows: number; digest: string } {
  const quoted = table.replace(/"/g, '""')
  const countRow = db.prepare(`SELECT COUNT(*) AS c FROM "${quoted}";`).get() as
    | { c?: number }
    | undefined
  const rows = Number(countRow?.c ?? 0)
  const hash = createHash('sha256')
  const sample = (sql: string): void => {
    try {
      const batch = db.prepare(sql).all() as Array<Record<string, unknown>>
      for (const row of batch) hash.update(JSON.stringify(row))
    } catch {
      // WITHOUT ROWID 表没有 rowid：退化为不排序取样，摘要仍能反映内容。
      const fallback = sql.replace(/ORDER BY rowid DESC? ?/i, '')
      try {
        const batch = db.prepare(fallback).all() as Array<Record<string, unknown>>
        for (const row of batch) hash.update(JSON.stringify(row))
      } catch {
        // 表读不出来：交给 integrity_check 与行数去暴露。
      }
    }
  }
  // 头尾各取 200 行：既覆盖"刚写入的最新内容"，也覆盖历史起点，成本与库大小无关。
  sample(`SELECT * FROM "${quoted}" ORDER BY rowid LIMIT 200;`)
  sample(`SELECT * FROM "${quoted}" ORDER BY rowid DESC LIMIT 200;`)
  return { rows, digest: `${rows}:${hash.digest('hex').slice(0, 32)}` }
}

/**
 * 合并 WAL 并**检查返回值**。
 *
 * `PRAGMA wal_checkpoint(TRUNCATE)` 的第 1 列是 busy：为 1 表示还有别的连接
 * 持有读锁，WAL 没能完全折进主库。忽略它就会出现"复制成功，但主库少了最后
 * 几个事务"的静默数据丢失 —— 而那恰恰是最难被发现的一类。
 */
function checkpointOrThrow(db: DatabaseSync, databasePath: string): { log: number; checkpointed: number } {
  const row = db.prepare('PRAGMA wal_checkpoint(TRUNCATE);').get() as
    | { busy?: number; log?: number; checkpointed?: number }
    | undefined
  const busy = Number(row?.busy ?? 0)
  if (busy !== 0) {
    throw new Error(
      `WAL 未能合并（数据库仍被占用）：${path.basename(databasePath)}`
    )
  }
  return { log: Number(row?.log ?? 0), checkpointed: Number(row?.checkpointed ?? 0) }
}

function fingerprintDatabase(databasePath: string, options: { checkpoint: boolean }): DatabaseFingerprint {
  const db = new DatabaseSync(databasePath)
  try {
    if (options.checkpoint) checkpointOrThrow(db, databasePath)
    const integrityRows = db.prepare('PRAGMA integrity_check;').all() as Array<Record<string, unknown>>
    const integrity = integrityRows
      .map((row) => String(Object.values(row)[0] ?? ''))
      .join(';')
    const tableRows = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;")
      .all() as Array<{ name: string }>
    const tables: Record<string, number> = {}
    const digests: Record<string, string> = {}
    for (const { name } of tableRows) {
      const result = tableDigest(db, name)
      tables[name] = result.rows
      digests[name] = result.digest
    }
    return { file: path.basename(databasePath), tables, digests, integrity }
  } finally {
    db.close()
  }
}

/** 文件级 sha256（流式）：证明"复制出来的字节就是源字节"，含 -wal / -shm。 */
async function hashFile(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of fs.createReadStream(filePath, { highWaterMark: FSYNC_CHUNK })) {
    hash.update(chunk as Buffer)
  }
  return hash.digest('hex')
}

async function hashTree(root: string): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  const walk = async (current: string, depth: number): Promise<void> => {
    if (depth > 8) return
    const entries = await fsp.readdir(current, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const target = path.join(current, entry.name)
      if (entry.isDirectory()) await walk(target, depth + 1)
      else if (entry.isFile()) {
        result.set(path.relative(root, target), await hashFile(target))
      }
    }
  }
  await walk(root, 0)
  return result
}

function databaseFilesUnder(root: string): string[] {
  const result: string[] = []
  const walk = (current: string, depth: number): void => {
    if (depth > 3) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const target = path.join(current, entry.name)
      if (entry.isDirectory()) walk(target, depth + 1)
      else if (entry.isFile() && entry.name.endsWith('.sqlite')) result.push(target)
    }
  }
  walk(root, 0)
  return result.sort()
}

function fileSizeOrNull(filePath: string): number | null {
  try {
    return fs.statSync(filePath).size
  } catch {
    return null
  }
}

function compareTrees(sourceRoot: string, stagedRoot: string): string | null {
  const walk = (relative: string): string | null => {
    const source = path.join(sourceRoot, relative)
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(source, { withFileTypes: true })
    } catch (error) {
      // 顶层源索引目录尚未创建时（如仅建了图片文字索引），与 copyTree 保持一致，核验暂存侧为空目录即放行。
      if (relative === '' && (error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        try {
          const stagedEntries = fs.readdirSync(stagedRoot)
          if (stagedEntries.length === 0) return null
          return `源目录不存在但目标目录非空：${stagedRoot}`
        } catch (stagedError) {
          if ((stagedError as NodeJS.ErrnoException)?.code === 'ENOENT') return null
          return `无法读取目标目录：${stagedRoot}（${stagedError instanceof Error ? stagedError.message : String(stagedError)}）`
        }
      }
      // 源目录读不到 = 校验无法完成，绝不能当成"通过"。
      return `无法读取源目录：${source}（${error instanceof Error ? error.message : String(error)}）`
    }
    for (const entry of entries) {
      const childRelative = path.join(relative, entry.name)
      if (entry.isDirectory()) {
        const nested = walk(childRelative)
        if (nested) return nested
      } else if (entry.isFile()) {
        const sourceSize = fileSizeOrNull(path.join(sourceRoot, childRelative))
        const stagedSize = fileSizeOrNull(path.join(stagedRoot, childRelative))
        if (sourceSize === null) continue
        if (stagedSize === null) return `目标缺少文件：${childRelative}`
        if (sourceSize !== stagedSize) {
          return `文件大小不一致：${childRelative}（${sourceSize} → ${stagedSize}）`
        }
      }
    }
    return null
  }
  return walk('')
}

export class IndexStorageMigration {
  /**
   * 迁移互斥锁。
   *
   * 应用本身没有进程级单实例锁，所以两个实例完全可能同时打开
   * 同一份派生库。迁移必须自己保证互斥：一个实例在搬运时，另一个实例既不能
   * 发起迁移，也不该被"另一个进程正在写库"搞成半个状态。
   *
   * 文件里是 pid；持有者已经死掉（崩溃/被杀）时视为陈旧锁直接接管 —— 否则一次
   * 断电就会让用户永远无法再迁移。
   */
  private readonly lockPath: string
  /** 本进程本次持有锁的身份；用于"只释放自己的锁"。 */
  private readonly lockToken = randomUUID()

  private readonly now: () => number
  private readonly statePath: string
  private cache: IndexStorageMigrationPlan | null = null

  constructor(private readonly deps: IndexStorageMigrationDeps) {
    this.now = deps.now ?? (() => Date.now())
    this.statePath = path.join(deps.userDataPath, PLAN_FILE)
    this.lockPath = path.join(deps.userDataPath, `${PLAN_FILE}.lock`)
  }

  get planPath(): string {
    return this.statePath
  }

  private isProcessAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      // EPERM = 进程存在但没权限；ESRCH = 不存在。
      return (error as NodeJS.ErrnoException).code === 'EPERM'
    }
  }

  private readLockFile(): { pid: number; token: string } | null {
    try {
      const raw = JSON.parse(fs.readFileSync(this.lockPath, 'utf8')) as {
        pid?: number
        token?: string
      }
      return { pid: Number(raw?.pid ?? 0), token: String(raw?.token ?? '') }
    } catch {
      return null
    }
  }

  /** 用 O_EXCL 创建锁；陈旧锁用 rename 原子抢占。 */
  private tryAcquireLock(): { ok: true } | { ok: false; holder: number } {
    const payload = JSON.stringify({
      pid: process.pid,
      token: this.lockToken,
      startedAt: this.now()
    })
    fs.mkdirSync(path.dirname(this.lockPath), { recursive: true })

    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const fd = fs.openSync(this.lockPath, 'wx')
        try {
          fs.writeFileSync(fd, payload, 'utf8')
          fs.fsyncSync(fd)
        } finally {
          fs.closeSync(fd)
        }
        return { ok: true }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        const holder = this.readLockFile()
        if (holder && holder.pid !== process.pid && this.isProcessAlive(holder.pid)) {
          return { ok: false, holder: holder.pid }
        }
        // 陈旧锁（持有者已死）或读不出来 → 原子挪走后再抢。
        const graveyard = `${this.lockPath}.stale-${process.pid}-${randomUUID().slice(0, 8)}`
        try {
          fs.renameSync(this.lockPath, graveyard)
          fs.rmSync(graveyard, { force: true })
        } catch {
          // 别的进程先挪走了：下一轮重试即可。
        }
      }
    }
    return { ok: false, holder: this.readLockFile()?.pid ?? -1 }
  }

  /** 只释放自己持有的锁：token 不匹配说明锁已被别人接管，不能替别人删。 */
  private releaseLock(): void {
    const holder = this.readLockFile()
    if (!holder || holder.token !== this.lockToken) return
    try {
      fs.rmSync(this.lockPath, { force: true })
    } catch {
      // 已经不在了：正常。
    }
  }

  /** 与 prepare / commit / cleanup 共用迁移锁。 */
  runExclusive<T>(action: () => T): { ok: true; value: T } | { ok: false; holder: number } {
    const locked = this.enterLockedSection()
    if (!locked.ok) return locked
    try {
      return { ok: true, value: action() }
    } finally {
      this.releaseLock()
    }
  }

  /** 拿锁后重读磁盘状态，避免用过期的内存缓存。 */
  private enterLockedSection(): { ok: true } | { ok: false; holder: number } {
    const acquired = this.tryAcquireLock()
    if (!acquired.ok) return acquired
    this.cache = null
    return { ok: true }
  }

  /** 供服务层在共享同一把锁时构造一致的并发提示。 */
  lockBusyFailure(holder: number): IndexStorageFailure {
    return {
      ok: false,
      code: 'MIGRATION_IN_PROGRESS',
      error:
        holder > 0
          ? `另一个 TraceMemo 实例正在处理索引迁移（pid ${holder}）`
          : '另一个 TraceMemo 实例正在处理索引迁移',
      hint: '请关闭其他 TraceMemo 窗口后再试；索引数据没有被改动。'
    }
  }

  private diskSpace(targetPath: string): IndexStorageDiskSpace | null {
    return (this.deps.diskSpace ?? defaultGetDiskSpace)(targetPath)
  }

  readPlan(): IndexStorageMigrationPlan | null {
    if (this.cache) return this.cache
    for (const candidate of [this.statePath, `${this.statePath}.bak`]) {
      try {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as IndexStorageMigrationPlan
        if (parsed?.version === 1 && typeof parsed.targetRoot === 'string') {
          this.cache = parsed
          return parsed
        }
      } catch {
        // 主文件坏了就读 .bak：断电正好发生在 rename 之间是可能发生的。
      }
    }
    return null
  }

  /** 绕过内存缓存重新读盘：拿到锁之后必须看到别的进程写进去的最新状态。 */
  readPlanFromDisk(): IndexStorageMigrationPlan | null {
    this.cache = null
    return this.readPlan()
  }

  /** 健康检查通过后才允许进入 cleanup-pending。 */
  private finishMigration(plan: IndexStorageMigrationPlan): void {
    this.setPhase(plan, 'cleanup-pending')
    this.deps.log('info', '索引存储位置切换完成', {
      sourceRoot: plan.sourceRoot,
      targetRoot: plan.targetRoot,
      instanceId: plan.committedInstanceId ?? ''
    })
  }

  /**
   * 原子写状态：先写 `.tmp` 并 fsync，再把旧文件备份成 `.bak`，最后 rename 替换。
   *
   * 只 rename 不 fsync 在断电时会得到 0 字节文件 —— 迁移状态丢了就等于
   * 应用不知道自己在搬运，下一次启动会拿旧根继续跑，新根的数据成了孤儿。
   */
  private persist(plan: IndexStorageMigrationPlan): void {
    plan.updatedAt = this.now()
    const payload = `${JSON.stringify(plan, null, 2)}\n`
    // 固定 .tmp 会被并发进程互相覆盖；必须用 pid + 随机后缀。
    const temp = `${this.statePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true })
    const fd = fs.openSync(temp, 'w')
    try {
      fs.writeFileSync(fd, payload, 'utf8')
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    try {
      if (fs.existsSync(this.statePath)) fs.copyFileSync(this.statePath, `${this.statePath}.bak`)
    } catch {
      // 备份失败不影响主流程：主文件仍是权威。
    }
    fs.renameSync(temp, this.statePath)
    this.cache = plan
  }

  private setPhase(plan: IndexStorageMigrationPlan, phase: IndexStorageMigrationPhase, error?: string): void {
    plan.phase = phase
    if (phase === 'copying' && !plan.startedAt) plan.startedAt = this.now()
    if (phase === 'completed' || phase === 'cleanup-pending') {
      if (!plan.completedAt) plan.completedAt = this.now()
    }
    if (error === undefined) delete plan.error
    else plan.error = error
    this.persist(plan)
  }

  private stagingRootOf(plan: IndexStorageMigrationPlan): string {
    return path.join(plan.targetRoot, `${STAGING_PREFIX}${plan.createdAt}`)
  }

  // ------------------------------------------------------------------ 计划

  /**
   * 规划一次迁移：校验目标、算空间、检查运行中任务、持久化计划。
   *
   * 这一步**不动任何数据**，只写计划。真正的复制要等应用重启 —— 用户按了
   * 「立即重启」才发生，这样数据库句柄一定是干净的。
   */
  prepare(input: { parentDirectory: string; wechatRoots?: string[] }): IndexStoragePrepareOutcome {
    const locked = this.enterLockedSection()
    if (locked.ok === false) return this.lockBusyFailure(locked.holder)
    try {
      return this.prepareLocked(input)
    } finally {
      this.releaseLock()
    }
  }

  private prepareLocked(input: {
    parentDirectory: string
    wechatRoots?: string[]
  }): IndexStoragePrepareOutcome {
    const existing = this.readPlan()
    if (existing && ['copying', 'verifying', 'committing'].includes(existing.phase)) {
      return {
        ok: false,
        code: 'MIGRATION_IN_PROGRESS',
        error: '已有迁移正在进行',
        hint: '请完成或等待当前迁移结束后再试。'
      }
    }
    const running = this.deps.listRunningTasks?.() ?? []
    if (running.length > 0) {
      return {
        ok: false,
        code: 'TASKS_RUNNING',
        error: `以下索引任务仍在运行：${running.join('、')}`,
        hint: '请等待任务结束，或取消任务后再更改存储位置。'
      }
    }

    const layout = resolveIndexStorageLayout({
      userDataPath: this.deps.userDataPath,
      configuredRoot: this.deps.getConfiguredRoot()
    })
    if (!layout.usable) {
      return {
        ok: false,
        code: 'TARGET_UNAVAILABLE',
        error: '当前索引存储位置不可用，无法在此状态下迁移',
        hint: '请先把索引存储位置的磁盘接回来，或恢复默认位置。'
      }
    }

    const validated = validateIndexStorageTarget({
      parentDirectory: input.parentDirectory,
      userDataPath: this.deps.userDataPath,
      currentRoot: layout.root,
      wechatRoots: input.wechatRoots ?? [],
      ...(this.deps.protectedRoots ? { protectedRoots: this.deps.protectedRoots } : {})
    })
    if (validated.ok === false) return validated

    const { targetRoot } = validated.value
    const usage = {
      knowledge: measureDirectory(knowledgeRootOf(layout.root)),
      imageText: measureDirectory(imageTextRootOf(layout.root))
    }
    const totalBytes = usage.knowledge.bytes + usage.imageText.bytes

    if (!probeWritable(validated.value.parentDirectory)) {
      return {
        ok: false,
        code: 'NOT_WRITABLE',
        error: '目标位置不可写',
        hint: '请检查磁盘是否为只读，或换一个目录。'
      }
    }
    const disk = this.diskSpace(validated.value.parentDirectory)
    const reserve = 128 * 1024 * 1024
    if (disk && disk.freeBytes < totalBytes + reserve) {
      return {
        ok: false,
        code: 'NO_SPACE',
        error: `目标磁盘剩余空间不足（需要 ${Math.ceil((totalBytes + reserve) / (1024 * 1024))} MB）`,
        hint: '索引会完整复制一份到新位置后再切换，因此目标盘必须能放下整份索引。'
      }
    }

    const plan = emptyPlan(this.now(), layout.root, targetRoot)
    plan.previousRoot = String(this.deps.getConfiguredRoot() ?? '')
    plan.previousInstanceId = String(this.deps.getStoredInstanceId?.() ?? '')
    plan.knowledgeAccounts = accountDirectories(knowledgeRootOf(layout.root))
    plan.imageTextAccounts = accountDirectories(imageTextRootOf(layout.root))
    plan.totalBytes = totalBytes
    this.persist(plan)
    this.deps.log('info', '索引存储位置迁移已规划', {
      sourceRoot: plan.sourceRoot,
      targetRoot: plan.targetRoot,
      totalBytes,
      knowledgeAccounts: plan.knowledgeAccounts.length,
      imageTextAccounts: plan.imageTextAccounts.length
    })

    return {
      ok: true,
      plan,
      requiredBytes: totalBytes,
      freeAfterBytes: Math.max(0, (disk?.freeBytes ?? 0) - totalBytes)
    }
  }

  /**
   * 恢复默认位置（`<userData>`）。
   *
   * 与「换到 D 盘」共用同一条复制 → 校验 → 切换流水线，刻意不做成"改个配置就完事"：
   * 那会让 D 盘那份索引成为孤儿，而默认位置是一份空库。
   */
  prepareRestoreDefault(): IndexStoragePrepareOutcome {
    const locked = this.enterLockedSection()
    if (locked.ok === false) return this.lockBusyFailure(locked.holder)
    try {
      return this.prepareRestoreDefaultLocked()
    } finally {
      this.releaseLock()
    }
  }

  private prepareRestoreDefaultLocked(): IndexStoragePrepareOutcome {
    const existing = this.readPlan()
    if (existing && ['copying', 'verifying', 'committing'].includes(existing.phase)) {
      return {
        ok: false,
        code: 'MIGRATION_IN_PROGRESS',
        error: '已有迁移正在进行',
        hint: '请完成或等待当前迁移结束后再试。'
      }
    }
    const running = this.deps.listRunningTasks?.() ?? []
    if (running.length > 0) {
      return {
        ok: false,
        code: 'TASKS_RUNNING',
        error: `以下索引任务仍在运行：${running.join('、')}`,
        hint: '请等待任务结束，或取消任务后再更改存储位置。'
      }
    }
    const layout = resolveIndexStorageLayout({
      userDataPath: this.deps.userDataPath,
      configuredRoot: this.deps.getConfiguredRoot()
    })
    if (layout.kind === 'default' && layout.usable) {
      return { ok: false, code: 'UNKNOWN', error: '当前已经在默认位置' }
    }
    const defaultRoot = path.resolve(this.deps.userDataPath)
    for (const name of [INDEX_STORAGE_KNOWLEDGE_DIR, INDEX_STORAGE_IMAGE_TEXT_DIR]) {
      const target = path.join(defaultRoot, name)
      if (!fs.existsSync(target)) continue
      let entries: string[] = []
      try {
        entries = fs.readdirSync(target)
      } catch {
        entries = []
      }
      if (entries.length > 0) {
        return {
          ok: false,
          code: 'OCCUPIED',
          error: '默认位置仍留有索引目录',
          hint: '默认位置里还有上次迁移留下的旧副本，请先清理旧索引副本再恢复默认位置。'
        }
      }
    }

    const usage = {
      knowledge: measureDirectory(knowledgeRootOf(layout.root)),
      imageText: measureDirectory(imageTextRootOf(layout.root))
    }
    const totalBytes = usage.knowledge.bytes + usage.imageText.bytes
    const disk = this.diskSpace(defaultRoot)
    const reserve = 128 * 1024 * 1024
    if (disk && disk.freeBytes < totalBytes + reserve) {
      return {
        ok: false,
        code: 'NO_SPACE',
        error: '系统盘剩余空间不足，无法把索引搬回默认位置',
        hint: `需要约 ${Math.ceil((totalBytes + reserve) / (1024 * 1024))} MB 可用空间。`
      }
    }
    if (!probeWritable(defaultRoot)) {
      return { ok: false, code: 'NOT_WRITABLE', error: '默认位置不可写' }
    }

    const plan = emptyPlan(this.now(), layout.root, defaultRoot)
    plan.restoreDefault = true
    plan.previousRoot = String(this.deps.getConfiguredRoot() ?? '')
    plan.previousInstanceId = String(this.deps.getStoredInstanceId?.() ?? '')
    plan.knowledgeAccounts = accountDirectories(knowledgeRootOf(layout.root))
    plan.imageTextAccounts = accountDirectories(imageTextRootOf(layout.root))
    plan.totalBytes = totalBytes
    this.persist(plan)
    this.deps.log('info', '索引存储位置恢复默认已规划', {
      sourceRoot: plan.sourceRoot,
      targetRoot: plan.targetRoot,
      totalBytes
    })
    return { ok: true, plan, requiredBytes: totalBytes, freeAfterBytes: Math.max(0, (disk?.freeBytes ?? 0) - totalBytes) }
  }

  /** 撤销一个**尚未开始**的计划（用户点「取消」）。已经开始的一律走中断恢复逻辑。 */
  discardPendingPlan(): IndexStorageActionResult {
    const locked = this.enterLockedSection()
    if (locked.ok === false) return this.lockBusyFailure(locked.holder)
    try {
      return this.discardPendingPlanLocked()
    } finally {
      this.releaseLock()
    }
  }

  private discardPendingPlanLocked(): IndexStorageActionResult {
    const plan = this.readPlan()
    if (!plan) return { ok: true }
    if (plan.phase !== 'pending' && plan.phase !== 'failed') {
      return {
        ok: false,
        code: 'MIGRATION_IN_PROGRESS',
        error: '迁移已经进入执行阶段，不能直接丢弃计划'
      }
    }
    try {
      fs.rmSync(this.statePath, { force: true })
      fs.rmSync(`${this.statePath}.bak`, { force: true })
    } catch (error) {
      return {
        ok: false,
        code: 'UNKNOWN',
        error: error instanceof Error ? error.message : String(error)
      }
    }
    this.cache = null
    return { ok: true }
  }

  // ------------------------------------------------------------ 启动执行

  /**
   * 启动时执行/恢复迁移。
   *
   * 调用点必须满足：索引服务尚未初始化，两个派生库都没有任何打开的句柄。
   */
  /**
   * 源根防普通实例写入，目标根防被占用；
   * 目标租约放 userData 旁路，避免污染目标根的空目录校验。
   */
  private acquireMigrationLeases(plan: IndexStorageMigrationPlan):
    | { ok: true; release: () => void }
    | { ok: false; error: string } {
    const source = new IndexLease({ root: plan.sourceRoot })
    const targetKey = createHash('sha256').update(plan.targetRoot).digest('hex').slice(0, 16)
    const target = new IndexLease({
      root: plan.targetRoot,
      leaseDir: path.join(this.deps.userDataPath, '.tracememo-target-lease', targetKey)
    })
    const first = source.acquireExclusive()
    if (!first.ok) {
      const who = first.holders.join('、') || '未知'
      return {
        ok: false,
        error:
          first.reason === 'exclusive'
            ? `索引正在被另一个迁移实例独占（pid ${who}）`
            : `索引正在被其他 TraceMemo 实例使用（pid ${who}）`
      }
    }
    const second = target.acquireExclusive()
    if (!second.ok) {
      source.releaseExclusive()
      const who = second.holders.join('、') || '未知'
      return {
        ok: false,
        error:
          second.reason === 'exclusive'
            ? `目标索引目录正在被另一个迁移实例独占（pid ${who}）`
            : `目标索引目录正在被其他实例使用（pid ${who}）`
      }
    }
    return {
      ok: true,
      release: () => {
        target.releaseExclusive()
        source.releaseExclusive()
      }
    }
  }

  async runPendingPlan(options: RunMigrationOptions = {}): Promise<RunMigrationOutcome> {
    const locked = this.enterLockedSection()
    if (locked.ok === false) {
      // 锁被占用不是错误，也不是崩溃：如实返回"这次没跑"，让调用方照常启动。
      return {
        ran: false,
        plan: this.readPlanFromDisk(),
        error: `另一个 TraceMemo 实例正在处理索引迁移（pid ${locked.holder}），本次跳过`
      }
    }
    /* 迁移锁不覆盖"实例正在写库"，需额外独占。 */
    const planForLease = this.readPlanFromDisk()
    const leases = planForLease ? this.acquireMigrationLeases(planForLease) : null
    if (leases && !leases.ok) {
      this.releaseLock()
      // 刻意**不**把计划标成 failed：别的实例只是在用，重启后还应该继续迁移。
      return { ran: false, plan: planForLease, error: `${leases.error}，本次未执行迁移` }
    }
    try {
      return await this.runPendingPlanLocked(options)
    } finally {
      if (leases?.ok) leases.release()
      this.releaseLock()
    }
  }

  private async runPendingPlanLocked(
    options: RunMigrationOptions
  ): Promise<RunMigrationOutcome> {
    const plan = this.readPlan()
    if (!plan) return { ran: false, plan: null }
    if (['completed', 'failed'].includes(plan.phase)) return { ran: false, plan }
    if (plan.phase === 'cleanup-pending') return { ran: false, plan }

    const report = (phase: IndexStorageMigrationPhase, extra?: { error?: string }): void => {
      options.onProgress?.({
        phase,
        copiedBytes: plan.copiedBytes,
        totalBytes: plan.totalBytes,
        ...(extra?.error ? { error: extra.error } : {})
      })
    }

    try {
      if (plan.phase === 'committing') {
        // 恢复路径同样要过健康检查：崩溃恰好发生在这个窗口时，新库可能根本没读成功过。
        this.completeCommit(plan)
        this.assertCommittedHealthy(plan)
        this.finishMigration(plan)
        report('cleanup-pending')
        return { ran: true, plan }
      }

      if (plan.phase === 'pending' || plan.phase === 'copying') {
        await this.copyStage(plan, options, report)
      }
      if (plan.phase === 'verifying' || plan.phase === 'copying') {
        // copyStage 成功后 phase 已经是 verifying，这里统一走校验。
      }
      if (plan.phase === 'verifying') {
        await this.verifyStage(plan)
      }
      if (plan.phase !== 'verifying') {
        // 尚未到达可提交状态，直接返回（copy/verify 内部已写失败状态）。
        return { ran: true, plan }
      }
      this.setPhase(plan, 'committing')
      report('committing')
      this.completeCommit(plan)
      // 新索引必须真的能读：读不出来就回退，绝不让用户面对一个"迁移成功但打不开"的状态。
      this.assertCommittedHealthy(plan)
      this.finishMigration(plan)
      report('cleanup-pending')
      return { ran: true, plan }
    } catch (error) {
      const aborted = error instanceof Error && error.name === 'AbortError'
      const message = aborted
        ? '迁移已取消，原索引未做任何改动'
        : `迁移失败：${error instanceof Error ? error.message : String(error)}`
      /*
       * 失败后必须清掉 staging。
       *
       * staging 只是**副本**（源索引从未被移动），留着它有两个副作用：
       * 1. 目标根里出现一个带内容的隐藏目录，用户下次再想迁到同一位置会被
       *    "目标目录已有其他内容"拦下来 —— 明明是自己上次的残骸；
       * 2. 那堆半截 SQLite 文件占着用户本来就不够用的空间。
       */
      try {
        await fsp.rm(this.stagingRootOf(plan), { recursive: true, force: true })
      } catch {
        // 清不掉不影响结论：状态已经是 failed，源数据完好。
      }
      this.setPhase(plan, 'failed', message)
      this.deps.log(aborted ? 'warn' : 'error', message, {
        sourceRoot: plan.sourceRoot,
        targetRoot: plan.targetRoot,
        phase: plan.phase
      })
      report('failed', { error: message })
      return { ran: false, plan, error: message }
    }
  }

  /**
   * 提交后的健康检查：新位置里的每个库都必须能打开且通过 integrity_check。
   *
   * 这一步对应"新索引服务首次初始化失败"这个场景。失败时把配置**精确回退**到
   * previousRoot，两份数据都留着 —— 用户会看到失败提示，而不是一个打不开的索引。
   */
  private assertCommittedHealthy(plan: IndexStorageMigrationPlan): void {
    /* 身份不符说明目录不是本次迁移的产物，比库损坏更危险。 */
    if (!plan.restoreDefault) {
      const marker = readIndexRootMarker(plan.targetRoot)
      const expected = plan.committedInstanceId ?? ''
      if (!marker || !expected || marker.instanceId !== expected) {
        this.revertToPrevious(plan, '目标目录的归属身份与本次迁移不一致')
      }
      const configuredInstance = String(this.deps.getStoredInstanceId?.() ?? '')
      if (configuredInstance !== expected) {
        this.revertToPrevious(plan, '配置里的存储身份与目标目录不一致')
      }
    }
    const roots = [knowledgeRootOf(plan.targetRoot), imageTextRootOf(plan.targetRoot)]
    for (const root of roots) {
      for (const databasePath of databaseFilesUnder(root)) {
        try {
          const db = new DatabaseSync(databasePath)
          try {
            const row = db.prepare('PRAGMA integrity_check;').get() as
              | Record<string, unknown>
              | undefined
            const verdict = String(Object.values(row ?? {})[0] ?? '')
            if (verdict !== 'ok') throw new Error(`integrity_check=${verdict}`)
          } finally {
            db.close()
          }
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error)
          this.revertToPrevious(plan, `新索引无法读取：${detail}`)
        }
      }
    }
  }

  /** 检查失败时精确回退配置，两份数据都保留。 */
  private revertToPrevious(plan: IndexStorageMigrationPlan, reason: string): never {
    const reverted = this.deps.setConfiguredRoot(
      plan.previousRoot ?? '',
      plan.previousInstanceId ?? ''
    )
    plan.cleanup = null
    if (!reverted.ok) {
      this.setPhase(
        plan,
        'failed',
        `${reason}，且回退配置写入失败：${reverted.error}。两份索引都已保留，请手动确认位置。`
      )
      throw new Error(`${reason}（回退失败）`)
    }
    this.cleanupRevertedTarget(plan)
    this.setPhase(plan, 'failed', `${reason}，已回退到原位置`)
    throw new Error(reason)
  }

  /** 配置已安全回退时，清理本次迁移写入目标目录的副本，避免原地重试被残留目录阻塞。 */
  private cleanupRevertedTarget(plan: IndexStorageMigrationPlan): void {
    if (plan.restoreDefault || !plan.committedInstanceId) return
    const marker = readIndexRootMarker(plan.targetRoot)
    if (!marker || marker.instanceId !== plan.committedInstanceId) return
    for (const [name, sqliteName] of [
      [INDEX_STORAGE_KNOWLEDGE_DIR, 'knowledge.sqlite'],
      [INDEX_STORAGE_IMAGE_TEXT_DIR, 'image-text-index.sqlite']
    ] as const) {
      const target = path.join(plan.targetRoot, name)
      if (!fs.existsSync(target)) continue
      try {
        if (!assertOwnedIndexDirectory(target, sqliteName).ok) continue
        fs.rmSync(target, { recursive: true, force: true })
      } catch {
        // 清理失败不影响已完成的回退结果，源目录仍保持完好。
      }
    }
    try {
      fs.rmSync(path.join(plan.targetRoot, INDEX_STORAGE_MARKER_FILE), { force: true })
    } catch {
      // 忽略 marker 删除失败。
    }
  }

  private async copyStage(
    plan: IndexStorageMigrationPlan,
    options: RunMigrationOptions,
    report: (phase: IndexStorageMigrationPhase) => void
  ): Promise<void> {
    const staging = this.stagingRootOf(plan)
    // 中断过的复制一律从头来：源数据是完好的，重来比"续传半截文件"可靠得多。
    await fsp.rm(staging, { recursive: true, force: true })
    await fsp.mkdir(staging, { recursive: true })

    plan.copiedBytes = 0
    this.setPhase(plan, 'copying')

    let lastReport = 0
    let halfwayCrashed = false
    const onBytes = (bytes: number): void => {
      plan.copiedBytes += bytes
      const at = this.now()
      if (at - lastReport >= PROGRESS_INTERVAL_MS) {
        lastReport = at
        report('copying')
        if (plan.totalBytes > 0 && plan.copiedBytes >= plan.totalBytes * 0.5) {
          // 一半以上：确保 staging 里已经有真实数据，重启后能看出"重来一遍"而不是"空跑"。
          if (!halfwayCrashed) {
            halfwayCrashed = true
            crashPoint('copying')
          }
        }
        // 进度也落盘：应用被强杀后，UI 至少能看到"卡在哪一步、搬了多少"。
        this.persist(plan)
      }
      // 刻意不在这里抛异常：在 'data' 回调里 throw 只会变成未捕获异常，
      // 真正的中断由 pipeline 的 signal 负责（文件边界另有一道 assertNotAborted）。
    }

    await copyTree(knowledgeRootOf(plan.sourceRoot), knowledgeRootOf(staging), onBytes, options.signal)
    await copyTree(imageTextRootOf(plan.sourceRoot), imageTextRootOf(staging), onBytes, options.signal)

    this.setPhase(plan, 'verifying')
    report('verifying')
  }

  /**
   * 校验 staging：文件树一致 → SQLite 完整性 → 每张表行数一致。
   *
   * 行数比对是「迁移前后检索结果一致」的最小充分证据：Schema 未变，行数一致 +
   * 文件字节一致，就没有任何一条记录能在复制过程中蒸发。
   */
  private async verifyStage(plan: IndexStorageMigrationPlan): Promise<void> {
    crashPoint('verifying')
    const staging = this.stagingRootOf(plan)
    const pairs: Array<[string, string]> = [
      [knowledgeRootOf(plan.sourceRoot), knowledgeRootOf(staging)],
      [imageTextRootOf(plan.sourceRoot), imageTextRootOf(staging)]
    ]

    for (const [sourceRoot, stagedRoot] of pairs) {
      const treeDiff = compareTrees(sourceRoot, stagedRoot)
      if (treeDiff) throw new Error(treeDiff)

      /*
       * 第一层证据：**逐文件 sha256 相等**。
       *
       * 只比大小是自欺欺人 —— SQLite 复制出错时文件大小经常照样一致，
       * 而字节哈希能把"少了一页 / 多写了一段零"直接抓住。这一步必须在打开
       * 任何数据库之前做，否则 checkpoint 会先改掉文件，哈希就失去意义。
       */
      const sourceHashes = await hashTree(sourceRoot)
      const stagedHashes = await hashTree(stagedRoot)
      for (const [relative, hash] of sourceHashes) {
        const stagedHash = stagedHashes.get(relative)
        if (!stagedHash) throw new Error(`复制后缺少文件：${relative}`)
        if (stagedHash !== hash) throw new Error(`复制后文件内容不一致：${relative}`)
      }

      const stagedDatabases = databaseFilesUnder(stagedRoot)
      for (const stagedDatabase of stagedDatabases) {
        const relative = path.relative(stagedRoot, stagedDatabase)
        const sourceDatabase = path.join(sourceRoot, relative)
        if (!fs.existsSync(sourceDatabase)) throw new Error(`源目录中找不到对应数据库：${relative}`)

        // 先把两边 WAL 都折进主库再比对：否则一边 WAL 里躺着未合并的事务，
        // 行数会比另一边少，得到"数据丢了"的假告警。
        const staged = fingerprintDatabase(stagedDatabase, { checkpoint: true })
        const source = fingerprintDatabase(sourceDatabase, { checkpoint: true })
        if (staged.integrity !== 'ok') {
          throw new Error(`复制后的数据库完整性校验失败：${relative}（${staged.integrity}）`)
        }
        if (source.integrity !== 'ok') {
          throw new Error(`源数据库完整性校验失败，已中止迁移：${relative}（${source.integrity}）`)
        }
        const stagedTables = Object.keys(staged.tables).sort()
        const sourceTables = Object.keys(source.tables).sort()
        if (stagedTables.join(',') !== sourceTables.join(',')) {
          throw new Error(`复制后表结构不一致：${relative}`)
        }
        for (const table of stagedTables) {
          if (staged.tables[table] !== source.tables[table]) {
            throw new Error(
              `复制后数据量不一致：${relative} 表 ${table}（${source.tables[table]} → ${staged.tables[table]}）`
            )
          }
          // 第二层证据：行数相同但内容不同（写坏、错位、部分覆盖）在这里暴露。
          if (staged.digests[table] !== source.digests[table]) {
            throw new Error(`复制后数据内容不一致：${relative} 表 ${table}`)
          }
        }
      }
    }
  }

  /**
   * 提交：把 staging 的两棵目录 rename 到目标根，然后**可靠**写配置。
   *
   * 顺序不可颠倒：配置先写而目录没就位 → 下次启动面对一个空根；
   * 目录先就位而配置写失败 → 只是多出一份副本，旧索引仍然可用（可回滚）。
   */
  private completeCommit(plan: IndexStorageMigrationPlan): void {
    const staging = this.stagingRootOf(plan)
    fs.mkdirSync(plan.targetRoot, { recursive: true })
    /* 身份只生成一次并先落盘，崩溃重入必须复用。 */
    if (!plan.committedInstanceId) {
      plan.committedInstanceId = plan.restoreDefault ? '' : randomUUID()
      this.persist(plan)
    }
    const instanceId = plan.committedInstanceId

    const moveOne = (name: string, sqliteName: string): void => {
      const staged = path.join(staging, name)
      const target = path.join(plan.targetRoot, name)
      if (!fs.existsSync(staged)) {
        // 重入路径：数据已经在目标位置上（不重复搬运）。
        if (!fs.existsSync(target)) fs.mkdirSync(target, { recursive: true })
        return
      }
      if (fs.existsSync(target)) {
        const leftovers = fs.readdirSync(target)
        if (leftovers.length > 0) {
          // 仅当目标根为本应用专属目录且子目录不含任何陌生文件时，才替换上次失败回退遗留的副本。
          const canReplaceOwnedLeftover =
            !plan.restoreDefault &&
            Boolean(readIndexRootMarker(plan.targetRoot)) &&
            assertOwnedIndexDirectory(target, sqliteName).ok
          if (!canReplaceOwnedLeftover) {
            throw new Error(`目标目录已存在且非空：${target}`)
          }
          fs.rmSync(target, { recursive: true, force: true })
        } else {
          fs.rmdirSync(target)
        }
      }
      fs.renameSync(staged, target)
    }

    moveOne(INDEX_STORAGE_KNOWLEDGE_DIR, 'knowledge.sqlite')
    moveOne(INDEX_STORAGE_IMAGE_TEXT_DIR, 'image-text-index.sqlite')

    // 目标目录已经就位，但配置还没写 —— 最危险的一个窗口：新盘有数据、应用还认旧路径。
    crashPoint('after-rename')
    // 恢复默认位置时 targetRoot 就是 userData 本身，不能往里塞"可被清理"的归属标记。
    if (!plan.restoreDefault) {
      writeIndexRootMarker(plan.targetRoot, { now: plan.createdAt, instanceId })
    }

    const desired = plan.restoreDefault ? '' : plan.targetRoot
    const configured = String(this.deps.getConfiguredRoot() ?? '')
    const configuredInstance = String(this.deps.getStoredInstanceId?.() ?? '')
    const configMatches = desired
      ? isSamePath(configured, desired) && configuredInstance === instanceId
      : configured === ''
    if (!configMatches) {
      const written = this.deps.setConfiguredRoot(desired, instanceId)
      if (!written.ok) {
        // 配置写不进去 → 回滚目录，保持旧索引可继续使用，并如实报错。
        this.rollbackTarget(plan, staging)
        throw new Error(`索引路径配置写入失败：${written.error}`)
      }
    }

    // 配置已落盘，但 journal 还停在 committing：此时崩溃，重启会补做健康检查。
    crashPoint('after-config')
    const sourceBytes =
      measureDirectory(knowledgeRootOf(plan.sourceRoot)).bytes +
      measureDirectory(imageTextRootOf(plan.sourceRoot)).bytes
    plan.cleanup = {
      sourceRoot: plan.sourceRoot,
      bytes: sourceBytes,
      done: false
    }
    plan.copiedBytes = plan.totalBytes
    fs.rmSync(staging, { recursive: true, force: true })
    // 刻意**不**在这里推进到 cleanup-pending：还没验过新库，不能宣称成功。
    this.persist(plan)
  }

  private rollbackTarget(plan: IndexStorageMigrationPlan, staging: string): void {
    for (const name of [INDEX_STORAGE_KNOWLEDGE_DIR, INDEX_STORAGE_IMAGE_TEXT_DIR]) {
      const target = path.join(plan.targetRoot, name)
      const staged = path.join(staging, name)
      try {
        if (fs.existsSync(target) && !fs.existsSync(staged)) {
          fs.mkdirSync(staging, { recursive: true })
          fs.renameSync(target, staged)
        }
      } catch (error) {
        this.deps.log('error', '迁移回滚时无法恢复目录', {
          target,
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }
  }

  // -------------------------------------------------------------- 清理旧副本

  /**
   * 清理迁移成功后的旧索引副本。
   *
   * 三道闸门，缺一不可：
   * 1. 当前配置的根必须就是这次迁移的目标根（否则删的是还在用的数据）；
   * 2. 待删目录必须**完全**由账号哈希子目录组成（出现任何陌生文件就拒绝）；
   * 3. 只删 `knowledge` / `image-text-index` 两棵子树，绝不递归删父目录。
   */
  async cleanupSource(): Promise<IndexStorageActionResult & { freedBytes?: number }> {
    const locked = this.enterLockedSection()
    if (locked.ok === false) return this.lockBusyFailure(locked.holder)
    try {
      return await this.cleanupSourceLocked()
    } finally {
      this.releaseLock()
    }
  }

  private async cleanupSourceLocked(): Promise<
    IndexStorageActionResult & { freedBytes?: number }
  > {
    const plan = this.readPlan()
    if (!plan || !plan.cleanup || plan.cleanup.done) {
      return { ok: false, code: 'UNKNOWN', error: '没有可清理的旧索引副本' }
    }
    // 整个清理期间独占源与目标：删到一半被别的实例写入，比不清理更糟。
    const leases = this.acquireMigrationLeases(plan)
    if (!leases.ok) {
      return { ok: false, code: 'MIGRATION_IN_PROGRESS', error: leases.error }
    }
    try {
      return await this.cleanupSourceLeased(plan)
    } finally {
      leases.release()
    }
  }

  private async cleanupSourceLeased(
    plan: IndexStorageMigrationPlan
  ): Promise<IndexStorageActionResult & { freedBytes?: number }> {
    const cleanup = plan.cleanup
    if (!cleanup || cleanup.done) {
      return { ok: false, code: 'UNKNOWN', error: '没有可清理的旧索引副本' }
    }
    /* 只有 cleanup-pending（健康检查通过）才允许删旧副本。 */
    if (plan.phase !== 'cleanup-pending') {
      return {
        ok: false,
        code: 'MIGRATION_IN_PROGRESS',
        error: '迁移尚未完成校验，暂不能清理旧索引副本',
        hint: '请重启应用完成校验后再清理。'
      }
    }
    const layout = resolveIndexStorageLayout({
      userDataPath: this.deps.userDataPath,
      configuredRoot: this.deps.getConfiguredRoot()
    })
    if (!isSamePath(layout.root, plan.targetRoot)) {
      return {
        ok: false,
        code: 'MIGRATION_IN_PROGRESS',
        error: '当前索引位置与迁移目标不一致，已阻止清理',
        hint: '请先确认索引位置后再清理旧副本。'
      }
    }
    const sourceRoot = cleanup.sourceRoot
    /* 源根 marker 的 instanceId 必须与迁移记录一致。 */
    if (!isSamePath(sourceRoot, plan.sourceRoot)) {
      return {
        ok: false,
        code: 'PROTECTED_PATH',
        error: '旧副本目录与迁移记录中的源目录不一致，已阻止清理'
      }
    }
    const sourceMarker = readIndexRootMarker(sourceRoot)
    const sourceIdentity = plan.restoreDefault ? '' : plan.previousInstanceId ?? ''
    // 源根原本没有标记时，期望值就是空串：此时凭空出现一个 marker 同样可疑。
    if (sourceMarker && sourceMarker.instanceId !== sourceIdentity) {
      return {
        ok: false,
        code: 'PROTECTED_PATH',
        error: '旧副本目录的归属身份与迁移记录不一致，已阻止清理',
        hint: '可能换了磁盘或目录被替换；请人工确认后再处理。'
      }
    }
    const sourceLease = new IndexLease({ root: sourceRoot })
    const sourceWriters = sourceLease.liveWriters()
    if (sourceWriters.length > 0) {
      return {
        ok: false,
        code: 'MIGRATION_IN_PROGRESS',
        error: `旧索引仍被其他 TraceMemo 实例使用（pid ${sourceWriters.join('、')}），已阻止清理`,
        hint: '请关闭其他窗口后再清理，避免删掉正在使用的数据。'
      }
    }
    if (isSamePath(sourceRoot, plan.targetRoot) || isInsideRealPath(plan.targetRoot, sourceRoot)) {
      return { ok: false, code: 'NESTED_WITH_SOURCE', error: '新旧索引目录存在嵌套关系，已阻止清理' }
    }
    /* marker / settings / 迁移记录三方身份必须一致。 */
    if (!plan.restoreDefault) {
      const marker = readIndexRootMarker(plan.targetRoot)
      const expected = plan.committedInstanceId ?? ''
      if (!marker) {
        return { ok: false, code: 'PROTECTED_PATH', error: '目标目录缺少 TraceMemo 归属标记，已阻止清理' }
      }
      if (!expected || marker.instanceId !== expected) {
        return {
          ok: false,
          code: 'PROTECTED_PATH',
          error: '目标目录的归属身份与本次迁移记录不一致，已阻止清理',
          hint: '请先在设置里重新确认索引位置。'
        }
      }
      if (String(this.deps.getStoredInstanceId?.() ?? '') !== expected) {
        return {
          ok: false,
          code: 'PROTECTED_PATH',
          error: '当前配置的存储身份与目标目录不一致，已阻止清理'
        }
      }
    }

    let freedBytes = 0
    for (const [name, sqliteName] of [
      [INDEX_STORAGE_KNOWLEDGE_DIR, 'knowledge.sqlite'],
      [INDEX_STORAGE_IMAGE_TEXT_DIR, 'image-text-index.sqlite']
    ] as const) {
      const directory = path.join(sourceRoot, name)
      if (!fs.existsSync(directory)) continue
      const ownership = assertOwnedIndexDirectory(directory, sqliteName)
      if (!ownership.ok) {
        return { ok: false, code: 'PROTECTED_PATH', error: ownership.error }
      }
      // 第一棵子树已删、第二棵还没删：重启后必须能继续，而不是报"没有可清理的副本"。
      crashPoint('cleanup-mid')
      freedBytes += measureDirectory(directory).bytes
      try {
        await fsp.rm(directory, { recursive: true, force: true })
      } catch (error) {
        return {
          ok: false,
          code: 'UNKNOWN',
          error: `清理失败：${error instanceof Error ? error.message : String(error)}`
        }
      }
      if (fs.existsSync(directory) && fs.readdirSync(directory).length > 0) {
        return { ok: false, code: 'UNKNOWN', error: '旧索引目录未能完全删除（文件可能仍被占用）' }
      }
    }

    plan.cleanup = { sourceRoot: cleanup.sourceRoot, done: true, bytes: freedBytes }
    this.setPhase(plan, 'completed')
    this.deps.log('info', '旧索引副本已清理', { sourceRoot, freedBytes })
    return { ok: true, freedBytes }
  }
}

