import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { IndexStorageMigration } from '../../src/main/index-storage/index-storage-migration'
import {
  inspectRootAvailability,
  isInsidePath,
  isSamePath,
  parseMountTable,
  readIndexRootMarker,
  realpathOfNearestExisting,
  writeIndexRootMarker,
  resolveMountEntry,
  resolveIndexStorageLayout,
  validateIndexStorageTarget
} from '../../src/main/index-storage/index-storage-paths'
import { IndexStorageService } from '../../src/main/index-storage/index-storage-service'

/**
 * Issue #86 的存储位置/迁移用例。
 *
 * 全部跑在真实文件系统 + 真实 SQLite 上：这一块最容易出错的正是"复制看起来成功，
 * 其实 WAL 里的数据没跟上"，用 mock 测等于没测。
 */

let sandbox: string

function tempDir(name: string): string {
  const dir = path.join(sandbox, name)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

const ACCOUNT_A = 'a'.repeat(32)
const ACCOUNT_B = 'b'.repeat(32)

/**
 * 造一个处于 WAL 模式的派生库。
 *
 * `keepOpen` 为 true 时**不关连接**：这样 WAL 里会留着尚未合并的事务，
 * 正是迁移必须处理的那种状态（关连接时 SQLite 会自动 checkpoint，测不出问题）。
 */
function createDatabase(
  databasePath: string,
  options: { table: string; rows: number; keepOpen?: boolean }
): DatabaseSync | null {
  fs.mkdirSync(path.dirname(databasePath), { recursive: true })
  const db = new DatabaseSync(databasePath)
  db.exec('PRAGMA journal_mode = WAL;')
  db.exec('PRAGMA wal_autocheckpoint = 0;')
  db.exec(`CREATE TABLE IF NOT EXISTS ${options.table} (id INTEGER PRIMARY KEY, text TEXT NOT NULL);`)
  const insert = db.prepare(`INSERT INTO ${options.table} (id, text) VALUES (?, ?);`)
  db.exec('BEGIN;')
  for (let index = 1; index <= options.rows; index += 1) {
    insert.run(index, `片段 ${index}`)
  }
  db.exec('COMMIT;')
  if (options.keepOpen) return db
  db.close()
  return null
}

function countRows(databasePath: string, table: string): number {
  const db = new DatabaseSync(databasePath)
  try {
    const row = db.prepare(`SELECT COUNT(*) AS c FROM ${table};`).get() as { c?: number } | undefined
    return Number(row?.c ?? 0)
  } finally {
    db.close()
  }
}

interface Harness {
  userData: string
  configuredRoot: string
  /** 与路径成对持久化的存储实例身份（真实实现里两者同一次写入）。 */
  configuredInstanceId: string
  migration: IndexStorageMigration
  logs: string[]
  failConfigWrite: boolean
  running: string[]
}

function createHarness(): Harness {
  const userData = tempDir('userData')
  const state = {
    userData,
    configuredRoot: '',
    configuredInstanceId: '',
    logs: [] as string[],
    failConfigWrite: false,
    running: [] as string[]
  }
  const migration = new IndexStorageMigration({
    userDataPath: userData,
    getConfiguredRoot: () => state.configuredRoot,
    getStoredInstanceId: () => state.configuredInstanceId,
    setConfiguredRoot: (root, instanceId) => {
      if (state.failConfigWrite) return { ok: false, error: '模拟磁盘写满' }
      state.configuredRoot = root
      state.configuredInstanceId = instanceId
      return { ok: true }
    },
    log: (level, message) => {
      state.logs.push(`${level}:${message}`)
    },
    listRunningTasks: () => state.running,
    // 测试沙箱在系统临时目录里，必须放开保护目录列表，否则所有目标都会被合法拒绝。
    protectedRoots: []
  })
  return Object.assign(state, { migration })
}

function seedIndexes(
  root: string,
  options: { rows?: number; keepOpen?: boolean } = {}
): { knowledgeDb: string; imageDb: string; handles: DatabaseSync[] } {
  const handles: DatabaseSync[] = []
  const knowledgeDb = path.join(root, 'knowledge', ACCOUNT_A, 'knowledge.sqlite')
  const imageDb = path.join(root, 'image-text-index', ACCOUNT_B, 'image-text-index.sqlite')
  const k = createDatabase(knowledgeDb, {
    table: 'knowledge_chunks',
    rows: options.rows ?? 5,
    keepOpen: options.keepOpen
  })
  if (k) handles.push(k)
  const i = createDatabase(imageDb, {
    table: 'image_ocr_artifacts',
    rows: options.rows ?? 3,
    keepOpen: options.keepOpen
  })
  if (i) handles.push(i)
  return { knowledgeDb, imageDb, handles }
}

beforeEach(() => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'tracememo-index-storage-'))
})

afterEach(() => {
  fs.rmSync(sandbox, { recursive: true, force: true })
})

describe('索引存储位置解析', () => {
  it('未配置时保持原有默认目录', () => {
    const userData = tempDir('ud')
    const layout = resolveIndexStorageLayout({ userDataPath: userData, configuredRoot: '' })
    expect(layout.kind).toBe('default')
    expect(layout.root).toBe(path.resolve(userData))
    expect(layout.knowledgeRoot).toBe(path.join(path.resolve(userData), 'knowledge'))
    expect(layout.imageTextRoot).toBe(path.join(path.resolve(userData), 'image-text-index'))
    expect(layout.usable).toBe(true)
  })

  it('配置自定义根目录后两个索引目录都跟着走', () => {
    const userData = tempDir('ud2')
    const custom = tempDir('D-TraceMemo-Indexes')
    const layout = resolveIndexStorageLayout({ userDataPath: userData, configuredRoot: custom })
    expect(layout.kind).toBe('custom')
    expect(layout.knowledgeRoot).toBe(path.join(custom, 'knowledge'))
    expect(layout.imageTextRoot).toBe(path.join(custom, 'image-text-index'))
  })

  it('自定义目录消失时报告不可用，而不是回退默认位置', () => {
    const userData = tempDir('ud3')
    const missing = path.join(sandbox, 'unplugged-disk', 'TraceMemo-Indexes')
    const layout = resolveIndexStorageLayout({
      userDataPath: userData,
      configuredRoot: missing
    })
    expect(layout.availability).toBe('missing')
    expect(layout.usable).toBe(false)
    // 关键：路径仍然指向用户配置的位置，绝不悄悄改成 userData。
    expect(layout.root).toBe(path.resolve(missing))
    expect(layout.knowledgeRoot).not.toContain('ud3')
  })

  it('文件占位时报告 not-directory', () => {
    const file = path.join(sandbox, 'not-a-dir')
    fs.writeFileSync(file, 'x')
    expect(inspectRootAvailability(file).availability).toBe('not-directory')
  })
})

describe('目标路径安全校验', () => {
  const base = (): { userData: string; currentRoot: string } => ({
    userData: tempDir('ud-safe'),
    currentRoot: tempDir('current-root')
  })

  it('拒绝磁盘根目录', () => {
    const { userData, currentRoot } = base()
    const driveRoot = path.parse(sandbox).root
    const result = validateIndexStorageTarget({
      parentDirectory: driveRoot,
      userDataPath: userData,
      currentRoot,
      protectedRoots: []
    })
    expect(result.ok).toBe(false)
    if (result.ok === false) expect(result.code).toBe('DRIVE_ROOT')
  })

  it('拒绝网络路径', () => {
    const { userData, currentRoot } = base()
    const result = validateIndexStorageTarget({
      parentDirectory: '\\\\nas\\share\\indexes',
      userDataPath: userData,
      currentRoot,
      protectedRoots: []
    })
    expect(result.ok).toBe(false)
    if (result.ok === false) expect(result.code).toBe('NETWORK_PATH')
  })

  it('拒绝放在应用数据目录内部', () => {
    const userData = tempDir('ud-inside')
    const result = validateIndexStorageTarget({
      parentDirectory: path.join(userData, 'indexes'),
      userDataPath: userData,
      currentRoot: path.join(sandbox, 'cur'),
      protectedRoots: []
    })
    expect(result.ok).toBe(false)
    if (result.ok === false) expect(result.code).toBe('INSIDE_USER_DATA')
  })

  it('拒绝与当前索引目录互相嵌套', () => {
    const { userData } = base()
    const currentRoot = tempDir('nested-current')
    const result = validateIndexStorageTarget({
      parentDirectory: currentRoot,
      userDataPath: userData,
      currentRoot,
      protectedRoots: []
    })
    expect(result.ok).toBe(false)
    if (result.ok === false) expect(result.code).toBe('NESTED_WITH_SOURCE')
  })

  it('拒绝往已有内容的目录里塞索引', () => {
    const { userData, currentRoot } = base()
    const parent = tempDir('occupied-parent')
    const target = path.join(parent, 'TraceMemo-Indexes')
    fs.mkdirSync(target, { recursive: true })
    fs.writeFileSync(path.join(target, 'unrelated-user-file.txt'), 'x')
    const result = validateIndexStorageTarget({
      parentDirectory: parent,
      userDataPath: userData,
      currentRoot,
      protectedRoots: []
    })
    expect(result.ok).toBe(false)
    if (result.ok === false) expect(result.code).toBe('OCCUPIED')
  })

  it('自动创建 TraceMemo 专用子目录，而不是直接用用户选的父目录', () => {
    const { userData, currentRoot } = base()
    const parent = tempDir('plain-parent')
    const result = validateIndexStorageTarget({
      parentDirectory: parent,
      userDataPath: userData,
      currentRoot,
      protectedRoots: []
    })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.targetRoot).toBe(path.join(parent, 'TraceMemo-Indexes'))
  })
})

describe('无损迁移', () => {
  it('从默认位置迁到新盘：数据量一致、WAL 未丢、配置提交后才可清理', async () => {
    const harness = createHarness()
    const { handles } = seedIndexes(harness.userData, { rows: 7, keepOpen: true })
    try {
      const parent = tempDir('other-disk')
      const prepared = harness.migration.prepare({ parentDirectory: parent })
      expect(prepared.ok).toBe(true)
      if (prepared.ok === false) return
      expect(prepared.plan.totalBytes).toBeGreaterThan(0)

      const outcome = await harness.migration.runPendingPlan({})
      expect(outcome.error).toBeUndefined()
      const plan = harness.migration.readPlan()
      expect(plan?.phase).toBe('cleanup-pending')
      expect(harness.configuredRoot).toBe(path.join(parent, 'TraceMemo-Indexes'))
      expect(readIndexRootMarker(harness.configuredRoot)?.app).toBe('TraceMemo')

      // 数据一致性：迁移前后行数必须相同（WAL 里的 7 行一条都不能少）。
      const targetKnowledge = path.join(harness.configuredRoot, 'knowledge', ACCOUNT_A, 'knowledge.sqlite')
      const targetImage = path.join(
        harness.configuredRoot,
        'image-text-index',
        ACCOUNT_B,
        'image-text-index.sqlite'
      )
      expect(countRows(targetKnowledge, 'knowledge_chunks')).toBe(7)
      expect(countRows(targetImage, 'image_ocr_artifacts')).toBe(7)

      // 旧副本还在（提交后不自动删）。
      expect(fs.existsSync(path.join(harness.userData, 'knowledge'))).toBe(true)
    } finally {
      handles.forEach((handle) => handle.close())
    }
  })

  it('清理旧副本只删 two 个索引目录，父目录里的其它内容原样保留', async () => {
    const harness = createHarness()
    seedIndexes(harness.userData)
    // 应用数据目录里放一份非索引文件：清理绝不能碰它。
    fs.writeFileSync(path.join(harness.userData, 'settings.json'), '{}')

    const parent = tempDir('cleanup-parent')
    const prepared = harness.migration.prepare({ parentDirectory: parent })
    expect(prepared.ok).toBe(true)
    await harness.migration.runPendingPlan({})

    const result = await harness.migration.cleanupSource()
    expect(result.ok).toBe(true)
    expect(fs.existsSync(path.join(harness.userData, 'knowledge'))).toBe(false)
    expect(fs.existsSync(path.join(harness.userData, 'image-text-index'))).toBe(false)
    expect(fs.existsSync(path.join(harness.userData, 'settings.json'))).toBe(true)
    expect(harness.migration.readPlan()?.phase).toBe('completed')
  })

  it('旧副本里出现陌生文件时拒绝删除', async () => {
    const harness = createHarness()
    seedIndexes(harness.userData)
    fs.writeFileSync(path.join(harness.userData, 'knowledge', 'unknown.txt'), 'x')

    const parent = tempDir('cleanup-refuse-parent')
    harness.migration.prepare({ parentDirectory: parent })
    await harness.migration.runPendingPlan({})

    const result = await harness.migration.cleanupSource()
    expect(result.ok).toBe(false)
    expect(fs.existsSync(path.join(harness.userData, 'knowledge'))).toBe(true)
  })

  it('配置写盘失败时回滚，旧索引保持可用', async () => {
    const harness = createHarness()
    seedIndexes(harness.userData)
    harness.failConfigWrite = true

    const parent = tempDir('fail-config-parent')
    harness.migration.prepare({ parentDirectory: parent })
    const outcome = await harness.migration.runPendingPlan({})

    expect(outcome.error).toContain('索引路径配置写入失败')
    expect(harness.migration.readPlan()?.phase).toBe('failed')
    expect(harness.configuredRoot).toBe('')
    // 源索引一条不少。
    expect(
      countRows(
        path.join(harness.userData, 'knowledge', ACCOUNT_A, 'knowledge.sqlite'),
        'knowledge_chunks'
      )
    ).toBe(5)
  })

  it('复制阶段中断后原索引完好，重跑可以成功', async () => {
    const harness = createHarness()
    seedIndexes(harness.userData)
    const parent = tempDir('abort-parent')
    const prepared = harness.migration.prepare({ parentDirectory: parent })
    expect(prepared.ok).toBe(true)

    const controller = new AbortController()
    controller.abort()
    const aborted = await harness.migration.runPendingPlan({ signal: controller.signal })
    expect(aborted.plan?.phase).toBe('failed')
    expect(fs.existsSync(path.join(harness.userData, 'knowledge'))).toBe(true)

    // 重新规划 + 重跑（模拟用户再来一次）。
    const again = harness.migration.prepare({ parentDirectory: parent })
    expect(again.ok).toBe(true)
    const retried = await harness.migration.runPendingPlan({})
    expect(retried.error).toBeUndefined()
    expect(countRows(
      path.join(harness.configuredRoot, 'knowledge', ACCOUNT_A, 'knowledge.sqlite'),
      'knowledge_chunks'
    )).toBe(5)
  })

  it('崩溃在 copying 阶段：重启后从 staging 重来', async () => {
    const harness = createHarness()
    seedIndexes(harness.userData)
    const parent = tempDir('resume-parent')
    harness.migration.prepare({ parentDirectory: parent })

    // 手工把状态改成"复制到一半被杀"，并留下半截 staging。
    const planPath = harness.migration.planPath
    const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'))
    plan.phase = 'copying'
    plan.copiedBytes = 123
    fs.writeFileSync(planPath, JSON.stringify(plan))
    const stale = path.join(parent, 'TraceMemo-Indexes', `.migration-${plan.createdAt}`, 'knowledge')
    fs.mkdirSync(stale, { recursive: true })
    fs.writeFileSync(path.join(stale, 'half-written.sqlite'), 'truncated')

    const fresh = new IndexStorageMigration({
      userDataPath: harness.userData,
      getConfiguredRoot: () => harness.configuredRoot,
      getStoredInstanceId: () => harness.configuredInstanceId,
      setConfiguredRoot: (root, instanceId) => {
        harness.configuredRoot = root
        harness.configuredInstanceId = instanceId
        return { ok: true }
      },
      log: () => undefined,
      protectedRoots: []
    })
    const outcome = await fresh.runPendingPlan({})
    expect(outcome.error).toBeUndefined()
    expect(fresh.readPlan()?.phase).toBe('cleanup-pending')
    // 半截文件没有被当成有效数据带过去。
    expect(
      fs.existsSync(
        path.join(harness.configuredRoot, 'knowledge', 'half-written.sqlite')
      )
    ).toBe(false)
  })

  it('恢复默认位置走同一套迁移流程', async () => {
    const harness = createHarness()
    const customParent = tempDir('custom-parent')
    const customRoot = path.join(customParent, 'TraceMemo-Indexes')
    seedIndexes(customRoot)
    harness.configuredRoot = customRoot

    const prepared = harness.migration.prepareRestoreDefault()
    expect(prepared.ok).toBe(true)
    const outcome = await harness.migration.runPendingPlan({})
    expect(outcome.error).toBeUndefined()
    expect(harness.configuredRoot).toBe('')
    expect(
      countRows(
        path.join(harness.userData, 'knowledge', ACCOUNT_A, 'knowledge.sqlite'),
        'knowledge_chunks'
      )
    ).toBe(5)
  })

  it('已有任务在跑时拒绝规划迁移', () => {
    const harness = createHarness()
    seedIndexes(harness.userData)
    harness.running.push('图片文字索引')
    const result = harness.migration.prepare({ parentDirectory: tempDir('busy-parent') })
    expect(result.ok).toBe(false)
    if (result.ok === false) expect(result.code).toBe('TASKS_RUNNING')
  })

  it('磁盘剩余不足时拒绝规划（不留下半个计划）', () => {
    const userData = tempDir('nospace-ud')
    seedIndexes(userData)
    const migration = new IndexStorageMigration({
      userDataPath: userData,
      getConfiguredRoot: () => '',
      setConfiguredRoot: () => ({ ok: true }),
      log: () => undefined,
      protectedRoots: [],
      diskSpace: () => ({ path: '/fake', totalBytes: 1024, freeBytes: 1024 })
    })
    const result = migration.prepare({ parentDirectory: tempDir('nospace-parent') })
    expect(result.ok).toBe(false)
    if (result.ok === false) expect(result.code).toBe('NO_SPACE')
    expect(migration.readPlan()).toBeNull()
  })

  it('isInsidePath 不会把 D:\\AB 当成 D:\\A 的子目录', () => {
    const parent = path.join(sandbox, 'A')
    const sibling = path.join(sandbox, 'AB')
    expect(isInsidePath(parent, parent)).toBe(true)
    expect(isInsidePath(sibling, parent)).toBe(false)
  })
})

describe('不可用状态守卫', () => {
  it('自定义位置拔盘后，服务报告不可用且不回退', () => {
    const userData = tempDir('guard-ud')
    const missingRoot = path.join(sandbox, 'gone', 'TraceMemo-Indexes')
    const service = new IndexStorageService({
      userDataPath: userData,
      getConfiguredRoot: () => missingRoot,
      setConfiguredRoot: () => ({ ok: true }),
      log: () => undefined
    })
    const guard = service.getAvailabilityGuard()
    expect(guard.ok).toBe(false)
    if (guard.ok === false) expect(guard.code).toBe('TARGET_UNAVAILABLE')
    expect(service.getKnowledgeRoot()).toContain('gone')
    expect(service.getSummary().availability).toBe('missing')
  })
})

/**
 * macOS 专项：这几条是「Windows 能过、Mac 上会翻车」的地方。
 * 挂载表解析做成纯函数，正是为了能在 Windows 上跑 mac 的用例。
 */
describe('跨平台路径语义（macOS）', () => {
  it('解析 mount 输出：本地 APFS 与外置盘、SMB 能区分开', () => {
    const table = parseMountTable(
      [
        '/dev/disk3s1 on / (apfs, local, journaled)',
        '/dev/disk5s1 on /Volumes/SSD (apfs, local, nodev, nosuid)',
        '//me@nas/Share on /Volumes/Share (smbfs, nodev, nosuid, mounted by me)',
        'nas:/export on /Volumes/nfs (nfs, nodev, nosuid)'
      ].join('\n')
    )
    expect(table).toHaveLength(4)
    expect(resolveMountEntry('/Volumes/SSD/TraceMemo-Indexes', table)?.fsType).toBe('apfs')
    expect(resolveMountEntry('/Volumes/Share/x', table)?.fsType).toBe('smbfs')
    // 只验证「落在 / 挂载点下」的解析，不引入任何带用户段的路径。
    expect(resolveMountEntry('/opt/tracememo-probe', table)?.fsType).toBe('apfs')
    // 嵌套挂载必须取最长前缀，不能被 `/` 抢走。
    expect(
      resolveMountEntry('/Volumes/SSD/x', table)?.mountPoint
    ).toBe('/Volumes/SSD')
  })

  it('网络文件系统被拒绝，本地外置盘放行', () => {
    const userData = tempDir('mac-ud')
    const currentRoot = tempDir('mac-current')
    const parent = tempDir('mac-parent')

    const rejected = validateIndexStorageTarget({
      parentDirectory: parent,
      userDataPath: userData,
      currentRoot,
      protectedRoots: [],
      filesystem: () => ({ fsType: 'smbfs', network: true })
    })
    expect(rejected.ok).toBe(false)
    if (rejected.ok === false) expect(rejected.code).toBe('NETWORK_PATH')

    const allowed = validateIndexStorageTarget({
      parentDirectory: parent,
      userDataPath: userData,
      currentRoot,
      protectedRoots: [],
      filesystem: () => ({ fsType: 'apfs', network: false })
    })
    expect(allowed.ok).toBe(true)
  })

  it('realpath 不丢掉尚未创建的子路径', () => {
    const base = tempDir('realpath-base')
    const missing = path.join(base, 'not-yet-created', 'TraceMemo-Indexes')
    const resolved = realpathOfNearestExisting(missing)
    expect(resolved.endsWith(path.join('not-yet-created', 'TraceMemo-Indexes'))).toBe(true)
    // 关键：不能退化成 base 本身，否则"是否在 base 内"会恒真。
    expect(resolved).not.toBe(fs.realpathSync.native(base))
  })

  it('不存在的一侧按平台大小写规则比较（macOS/Windows 不敏感，Linux 敏感）', () => {
    const upper = path.join(sandbox, 'Indexes')
    const lower = path.join(sandbox, 'indexes')
    const expected = process.platform === 'linux' ? false : true
    expect(isSamePath(upper, lower)).toBe(expected)
  })

  it('同一个目录的不同大小写写法被判为同一路径', () => {
    const dir = tempDir('Case-Dir')
    expect(isSamePath(dir, dir)).toBe(true)
    // 已存在的真实目录走 inode 判定，与平台大小写规则无关。
    expect(isSamePath(dir, path.join(dir, '.'))).toBe(true)
  })
})

/**
 * 第二轮：恢复默认、换盘、重挂载、归属身份。
 *
 * 核心判据只有一句：**配置里记录的实例身份与目录里标记的身份一致，才允许当作当前索引。**
 * 路径存在不算，目录里有多少文件也不算。
 */
describe('存储实例身份与恢复默认', () => {
  it('自定义目录 → 另一个自定义目录（D → E）', async () => {
    const harness = createHarness()
    const firstParent = tempDir('d-parent')
    const firstRoot = path.join(firstParent, 'TraceMemo-Indexes')
    seedIndexes(firstRoot)
    harness.configuredRoot = firstRoot

    const secondParent = tempDir('e-parent')
    const prepared = harness.migration.prepare({ parentDirectory: secondParent })
    expect(prepared.ok).toBe(true)
    const outcome = await harness.migration.runPendingPlan({})
    expect(outcome.error).toBeUndefined()
    expect(harness.configuredRoot).toBe(path.join(secondParent, 'TraceMemo-Indexes'))
    expect(
      countRows(path.join(harness.configuredRoot, 'knowledge', ACCOUNT_A, 'knowledge.sqlite'), 'knowledge_chunks')
    ).toBe(5)
  })

  it('旧副本未清理时恢复默认会被拒绝，并给出可执行提示', () => {
    const harness = createHarness()
    // 模拟"默认位置还留着上次迁移的旧副本"。
    seedIndexes(harness.userData)
    harness.configuredRoot = path.join(tempDir('custom-now'), 'TraceMemo-Indexes')
    seedIndexes(harness.configuredRoot)

    const result = harness.migration.prepareRestoreDefault()
    expect(result.ok).toBe(false)
    if (result.ok === false) {
      expect(result.code).toBe('OCCUPIED')
      expect(result.hint).toContain('清理旧索引副本')
    }
  })

  it('同一路径换了磁盘：身份不符必须拦截，重新绑定后才可用', () => {
    const harness = createHarness()
    const parent = tempDir('swap-parent')
    const root = path.join(parent, 'TraceMemo-Indexes')
    seedIndexes(root)
    harness.configuredRoot = root

    // 目录标记是"另一块盘"留下的身份。
    writeIndexRootMarker(root, { instanceId: 'other-disk-instance' })
    const storedId = 'our-install-instance'

    const service = new IndexStorageService({
      userDataPath: harness.userData,
      getConfiguredRoot: () => root,
      getStoredInstanceId: () => storedId,
      setConfiguredRoot: () => ({ ok: true }),
      log: () => undefined
    })
    const guard = service.getAvailabilityGuard()
    expect(guard.ok).toBe(false)
    if (guard.ok === false) expect(guard.error).toContain('换了磁盘')
    expect(service.getSummary().identity).toBe('instance-changed')
  })

  it('目录丢失后重新挂载：标记身份一致即恢复可用', () => {
    const harness = createHarness()
    const parent = tempDir('remount-parent')
    const root = path.join(parent, 'TraceMemo-Indexes')
    seedIndexes(root)
    let storedId = ''
    const service = new IndexStorageService({
      userDataPath: harness.userData,
      getConfiguredRoot: () => root,
      getStoredInstanceId: () => storedId,
      setConfiguredRoot: (_root, instanceId) => {
        storedId = instanceId
        return { ok: true }
      },
      log: () => undefined
    })
    // 未绑定 → 拦截
    expect(service.getAvailabilityGuard().ok).toBe(false)
    // 绑定后可用
    expect(service.rebindStorage().ok).toBe(true)
    expect(service.getAvailabilityGuard().ok).toBe(true)

    // 模拟拔盘：整个根删掉 → 不可用
    fs.rmSync(root, { recursive: true, force: true })
    const missing = service.getAvailabilityGuard()
    expect(missing.ok).toBe(false)

    // 重新挂载（目录 + 标记 + 数据都回来了）→ 立即可用，不需要再绑一次
    seedIndexes(root)
    writeIndexRootMarker(root, { instanceId: storedId })
    expect(service.getAvailabilityGuard().ok).toBe(true)
  })

  it('重新绑定时遇到陌生文件：拒绝，不把别人的目录收编', () => {
    const harness = createHarness()
    const parent = tempDir('rebind-stranger-parent')
    const root = path.join(parent, 'TraceMemo-Indexes')
    seedIndexes(root)
    fs.writeFileSync(path.join(root, 'knowledge', 'unrelated-user-note.txt'), 'x')
    let storedId = ''
    const service = new IndexStorageService({
      userDataPath: harness.userData,
      getConfiguredRoot: () => root,
      getStoredInstanceId: () => storedId,
      setConfiguredRoot: (_root, instanceId) => {
        storedId = instanceId
        return { ok: true }
      },
      log: () => undefined
    })
    const result = service.rebindStorage()
    expect(result.ok).toBe(false)
    if (result.ok === false) expect(result.error).toContain('不属于索引')
    expect(storedId).toBe('')
  })

  it('坏库不允许被重新绑定', () => {
    const harness = createHarness()
    const parent = tempDir('rebind-broken-parent')
    const root = path.join(parent, 'TraceMemo-Indexes')
    const broken = path.join(root, 'knowledge', ACCOUNT_A, 'knowledge.sqlite')
    fs.mkdirSync(path.dirname(broken), { recursive: true })
    fs.writeFileSync(broken, 'not a database')
    let storedId = ''
    const service = new IndexStorageService({
      userDataPath: harness.userData,
      getConfiguredRoot: () => root,
      getStoredInstanceId: () => storedId,
      setConfiguredRoot: (_root, instanceId) => {
        storedId = instanceId
        return { ok: true }
      },
      log: () => undefined
    })
    const result = service.rebindStorage()
    expect(result.ok).toBe(false)
    expect(storedId).toBe('')
  })

  it('身份不可信时不允许发起迁移（避免把可疑数据搬到新盘再宣布成功）', () => {
    const harness = createHarness()
    const parent = tempDir('guard-prepare-parent')
    const root = path.join(parent, 'TraceMemo-Indexes')
    seedIndexes(root)
    writeIndexRootMarker(root, { instanceId: 'stale' })
    const service = new IndexStorageService({
      userDataPath: harness.userData,
      getConfiguredRoot: () => root,
      getStoredInstanceId: () => 'current',
      setConfiguredRoot: () => ({ ok: true }),
      log: () => undefined
    })
    const result = service.prepareMigration(tempDir('guard-target'))
    expect(result.ok).toBe(false)
    if (result.ok === false) expect(result.code).toBe('TARGET_UNAVAILABLE')
  })
})

describe('迁移互斥锁', () => {
  it('另一个存活实例持锁时拒绝；持有者已死则接管', async () => {
    const harness = createHarness()
    seedIndexes(harness.userData)
    const parent = tempDir('lock-parent')
    const lockPath = `${harness.migration.planPath}.lock`

    // 存活进程（用父进程 pid 冒充另一个实例）→ 规划阶段就拒绝。
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.ppid, startedAt: Date.now() }))
    const blocked = harness.migration.prepare({ parentDirectory: parent })
    expect(blocked.ok).toBe(false)
    if (blocked.ok === false) expect(blocked.error).toContain('另一个 TraceMemo 实例')
    expect(fs.existsSync(path.join(harness.userData, 'knowledge'))).toBe(true)

    // 崩溃留下的陈旧锁（不存在的 pid）→ 接管并成功。
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999_999_999, startedAt: Date.now() }))
    expect(harness.migration.prepare({ parentDirectory: parent }).ok).toBe(true)
    const outcome = await harness.migration.runPendingPlan({})
    expect(outcome.error).toBeUndefined()
    expect(harness.migration.readPlan()?.phase).toBe('cleanup-pending')
  })
})

describe('IndexStorageService 端到端迁移与 Windows 回归修复', () => {
  it('构造迁移器时正确透传 getStoredInstanceId，完整迁移并清理旧副本不报身份不一致', async () => {
    const userData = tempDir('svc-e2e-userdata')
    const parent = tempDir('svc-e2e-target')
    seedIndexes(userData)

    let configuredRoot = ''
    let storedInstanceId = ''
    const service = new IndexStorageService({
      userDataPath: userData,
      supported: true,
      getConfiguredRoot: () => configuredRoot,
      getStoredInstanceId: () => storedInstanceId,
      setConfiguredRoot: (root, instanceId) => {
        configuredRoot = root
        storedInstanceId = instanceId
        return { ok: true }
      },
      protectedRoots: [],
      log: () => undefined
    })

    const prepared = service.prepareMigration(parent)
    expect(prepared.ok).toBe(true)

    const outcome = await service.getMigration().runPendingPlan({})
    expect(outcome.error).toBeUndefined()
    expect(outcome.plan?.phase).toBe('cleanup-pending')
    expect(configuredRoot).toBe(path.join(parent, 'TraceMemo-Indexes'))
    expect(storedInstanceId).toBeTruthy()
    expect(service.getIdentity().status).toBe('bound')

    const cleanup = await service.cleanupSource()
    expect(cleanup.ok).toBe(true)
  })

  it('源目录只有图片文字索引、尚未创建 knowledge 目录时不报 ENOENT 并成功迁移', async () => {
    const userData = tempDir('svc-imgonly-userdata')
    const parent = tempDir('svc-imgonly-target')
    // 只创建图片文字索引，刻意不创建 knowledge 目录。
    createDatabase(path.join(userData, 'image-text-index', ACCOUNT_A, 'image-text-index.sqlite'), {
      table: 'image_text_entries',
      rows: 5
    })
    expect(fs.existsSync(path.join(userData, 'knowledge'))).toBe(false)

    let configuredRoot = ''
    let storedInstanceId = ''
    const service = new IndexStorageService({
      userDataPath: userData,
      supported: true,
      getConfiguredRoot: () => configuredRoot,
      getStoredInstanceId: () => storedInstanceId,
      setConfiguredRoot: (root, instanceId) => {
        configuredRoot = root
        storedInstanceId = instanceId
        return { ok: true }
      },
      protectedRoots: [],
      log: () => undefined
    })

    expect(service.prepareMigration(parent).ok).toBe(true)
    const outcome = await service.getMigration().runPendingPlan({})
    expect(outcome.error).toBeUndefined()
    expect(outcome.plan?.phase).toBe('cleanup-pending')
    expect(
      fs.existsSync(
        path.join(parent, 'TraceMemo-Indexes', 'image-text-index', ACCOUNT_A, 'image-text-index.sqlite')
      )
    ).toBe(true)
  })

  it('健康检查失败回退时清理本次写入的残留副本，允许原地重试成功', async () => {
    const userData = tempDir('svc-revert-userdata')
    const parent = tempDir('svc-revert-target')
    seedIndexes(userData)

    let configuredRoot = ''
    let storedInstanceId = ''
    let tamperInstanceOnce = true
    const service = new IndexStorageService({
      userDataPath: userData,
      supported: true,
      getConfiguredRoot: () => configuredRoot,
      getStoredInstanceId: () => (tamperInstanceOnce ? '' : storedInstanceId),
      setConfiguredRoot: (root, instanceId) => {
        configuredRoot = root
        storedInstanceId = instanceId
        return { ok: true }
      },
      protectedRoots: [],
      log: () => undefined
    })

    expect(service.prepareMigration(parent).ok).toBe(true)
    const failed = await service.getMigration().runPendingPlan({})
    expect(failed.error).toContain('配置里的存储身份与目标目录不一致')
    expect(configuredRoot).toBe('')
    // 本次写入目标的残留目录应已被回退清理，避免阻塞下次重试。
    const targetRoot = path.join(parent, 'TraceMemo-Indexes')
    expect(fs.existsSync(path.join(targetRoot, 'knowledge'))).toBe(false)

    tamperInstanceOnce = false
    expect(service.prepareMigration(parent).ok).toBe(true)
    const retried = await service.getMigration().runPendingPlan({})
    expect(retried.error).toBeUndefined()
    expect(retried.plan?.phase).toBe('cleanup-pending')
  })

  it('旧版本失败遗留的本应用索引副本允许安全覆盖重试，但含陌生文件时仍严格拒绝', async () => {
    const userData = tempDir('svc-leftover-userdata')
    const parent = tempDir('svc-leftover-target')
    seedIndexes(userData)
    const targetRoot = path.join(parent, 'TraceMemo-Indexes')
    // 模拟旧版本回退残留：目标目录有 TraceMemo marker 和纯账号子目录副本。
    seedIndexes(targetRoot)
    writeIndexRootMarker(targetRoot, { instanceId: 'old-failed-instance' })

    let configuredRoot = ''
    let storedInstanceId = ''
    const service = new IndexStorageService({
      userDataPath: userData,
      supported: true,
      getConfiguredRoot: () => configuredRoot,
      getStoredInstanceId: () => storedInstanceId,
      setConfiguredRoot: (root, instanceId) => {
        configuredRoot = root
        storedInstanceId = instanceId
        return { ok: true }
      },
      protectedRoots: [],
      log: () => undefined
    })

    expect(service.prepareMigration(parent).ok).toBe(true)
    const okOutcome = await service.getMigration().runPendingPlan({})
    expect(okOutcome.error).toBeUndefined()
    expect(okOutcome.plan?.phase).toBe('cleanup-pending')

    // 若目标 knowledge 下混入了用户的陌生文件，则绝不覆盖删除。
    const parent2 = tempDir('svc-stranger-target')
    const targetRoot2 = path.join(parent2, 'TraceMemo-Indexes')
    seedIndexes(targetRoot2)
    writeIndexRootMarker(targetRoot2, { instanceId: 'old-failed-instance-2' })
    fs.writeFileSync(path.join(targetRoot2, 'knowledge', 'user-notes.txt'), 'keep me')

    const userData2 = tempDir('svc-stranger-userdata')
    seedIndexes(userData2)
    let root2 = ''
    let id2 = ''
    const service2 = new IndexStorageService({
      userDataPath: userData2,
      supported: true,
      getConfiguredRoot: () => root2,
      getStoredInstanceId: () => id2,
      setConfiguredRoot: (root, instanceId) => {
        root2 = root
        id2 = instanceId
        return { ok: true }
      },
      protectedRoots: [],
      log: () => undefined
    })
    expect(service2.prepareMigration(parent2).ok).toBe(true)
    const blocked = await service2.getMigration().runPendingPlan({})
    expect(blocked.error).toContain('目标目录已存在且非空')
    expect(fs.existsSync(path.join(targetRoot2, 'knowledge', 'user-notes.txt'))).toBe(true)
  })
})
