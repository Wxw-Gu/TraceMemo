import fs from 'fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  type IndexStorageActionResult,
  type IndexStorageFailure,
  type IndexStorageIdentity,
  type IndexStoragePrepareOutcome,
  type IndexStorageSummary
} from '../../shared/index-storage'
import { randomUUID } from 'node:crypto'
import { knowledgeAccountKey } from '../knowledge/knowledge-store'
import { imageTextIndexAccountKey } from '../services/image-text-index-store'
import {
  assertOwnedIndexDirectory,
  describeDeviceId
} from './index-storage-paths'
import {
  getDiskSpace,
  imageTextRootOf,
  knowledgeRootOf,
  measureDirectory,
  measureIndexUsage,
  readIndexRootMarker,
  resolveIndexStorageLayout,
  writeIndexRootMarker,
  type IndexStorageLayout
} from './index-storage-paths'
import { IndexStorageMigration, type MigrationLogger } from './index-storage-migration'

/**
 * 索引存储位置的门面：main 进程唯一对外入口。
 *
 * 刻意不 import electron：unit 测试要能在纯 node 环境里跑完整迁移流程
 * （迁移流程必须能在真实文件系统上被完整驱动与验证，不能依赖 electron 运行时）。
 * 对话框、shell、app.getPath 全部由 index.ts 注入。
 */
export interface IndexStorageServiceDeps {
  userDataPath: string
  /** 仅 Windows 启用；其余平台由调用方固定使用默认目录。 */
  supported?: boolean
  /** settings.indexStorageRoot；'' = 默认位置。 */
  getConfiguredRoot: () => string
  /** 严格写配置并回读（路径 + 实例身份）；失败必须返回 ok:false。 */
  setConfiguredRoot: (root: string, instanceId: string) => { ok: true } | { ok: false; error: string }
  /** 当前配置里绑定的实例身份。 */
  getStoredInstanceId?: () => string
  /** 当前登录账号 id（用于区分「当前账号」与「全部账号」占用）。 */
  getCurrentAccountId?: () => string
  log: MigrationLogger
  /** 当前在跑的索引任务名，用于计划阶段的拦截。 */
  listRunningTasks?: () => string[]
  /** 微信原始数据目录，禁止把索引放进去。 */
  getWechatRoots?: () => string[]
  /** 仅测试沙箱覆盖系统保护目录清单。 */
  protectedRoots?: string[]
}

export class IndexStorageService {
  private readonly migration: IndexStorageMigration
  private lastError: string | undefined

  constructor(private readonly deps: IndexStorageServiceDeps) {
    this.migration = new IndexStorageMigration({
      userDataPath: deps.userDataPath,
      getConfiguredRoot: deps.getConfiguredRoot,
      setConfiguredRoot: deps.setConfiguredRoot,
      ...(deps.getStoredInstanceId ? { getStoredInstanceId: deps.getStoredInstanceId } : {}),
      log: deps.log,
      ...(deps.listRunningTasks ? { listRunningTasks: deps.listRunningTasks } : {}),
      ...(deps.protectedRoots ? { protectedRoots: deps.protectedRoots } : {})
    })
  }

  getMigration(): IndexStorageMigration {
    return this.migration
  }

  /**
   * 当前生效的路径布局。
   *
   * 每次调用都重新读配置：迁移提交会改配置，缓存一份会让"迁移完了但界面还是旧路径"。
   */
  getLayout(): IndexStorageLayout {
    return resolveIndexStorageLayout({
      userDataPath: this.deps.userDataPath,
      configuredRoot: this.deps.getConfiguredRoot()
    })
  }

  getKnowledgeRoot(): string {
    return this.getLayout().knowledgeRoot
  }

  getImageTextRoot(): string {
    return this.getLayout().imageTextRoot
  }

  /**
   * 存储实例身份：路径 + 归属标记 + 配置三方核对。
   *
   * 只看"目录存在"是不够的：`D:` 换块盘之后路径照样存在，但里面不是这份索引。
   */
  getIdentity(layout: IndexStorageLayout = this.getLayout()): {
    status: IndexStorageIdentity
    stored: string
    marker: string
  } {
    if (layout.kind === 'default') return { status: 'default', stored: '', marker: '' }
    const stored = String(this.deps.getStoredInstanceId?.() ?? '')
    const marker = readIndexRootMarker(layout.root)
    if (!marker) return { status: 'unbound', stored, marker: '' }
    if (!marker.instanceId || !stored) {
      return { status: 'unbound', stored, marker: marker.instanceId }
    }
    if (marker.instanceId !== stored) {
      return { status: 'instance-changed', stored, marker: marker.instanceId }
    }
    return { status: 'bound', stored, marker: marker.instanceId }
  }

  /**
   * 索引位置不可用时，索引相关操作必须停摆 —— 绝不回退到 C 盘新建空库。
   *
   * 三类拦截，文案必须区分开，否则用户不知道该修什么：
   * 目录读不到（拔盘）、目录没绑定（拷来的/旧版本）、同一路径换了磁盘。
   */
  getAvailabilityGuard(): { ok: true } | IndexStorageFailure {
    // 非 Windows 一律不干预：索引永远走默认目录，不存在"位置不可用"这种状态。
    if (!this.isSupported()) return { ok: true }
    const layout = this.getLayout()
    if (!layout.usable) {
      const reason =
        layout.availability === 'permission-denied'
          ? '索引存储位置没有访问权限'
          : layout.availability === 'not-directory'
            ? '索引存储位置不是目录'
            : '索引存储位置不存在或磁盘未连接'
      return {
        ok: false,
        code: 'TARGET_UNAVAILABLE',
        error: `${reason}：${layout.root}`,
        hint: '请在「设置 → 本地索引 → 索引存储位置」重新连接磁盘或恢复默认位置。索引不会被写回系统盘。'
      }
    }
    const identity = this.getIdentity(layout)
    if (identity.status === 'unbound') {
      return {
        ok: false,
        code: 'TARGET_UNAVAILABLE',
        error: `索引目录未绑定到当前安装：${layout.root}`,
        hint:
          '该目录没有 TraceMemo 归属标记（可能是手工拷贝或旧版本留下的）。请点「重新绑定此目录」核对后再使用，或恢复默认位置。索引不会被静默采用。'
      }
    }
    if (identity.status === 'instance-changed') {
      return {
        ok: false,
        code: 'TARGET_UNAVAILABLE',
        error: `索引目录已不属于当前安装（疑似同一路径换了磁盘）：${layout.root}`,
        hint:
          '应用不会把另一份索引当成你的当前索引。请确认磁盘无误后点「重新绑定此目录」，或恢复默认位置。'
      }
    }
    return { ok: true }
  }

  private unsupportedFailure(): IndexStorageFailure {
    return {
      ok: false,
      code: 'UNSUPPORTED',
      error: '当前平台不支持更改索引存储位置',
      hint: '该功能仅在 Windows 上提供；macOS 继续使用默认索引目录。'
    }
  }

  isSupported(): boolean {
    return this.deps.supported !== false
  }

  getSummary(): IndexStorageSummary {
    const layout = this.getLayout()
    const usage = measureIndexUsage({
      knowledgeRoot: layout.knowledgeRoot,
      imageTextRoot: layout.imageTextRoot
    })
    const currentAccount = this.measureCurrentAccount(layout)
    const plan = this.migration.readPlan()
    const cleanupAvailableBytes =
      plan && plan.cleanup && !plan.cleanup.done
        ? measureDirectory(knowledgeRootOf(plan.cleanup.sourceRoot)).bytes +
          measureDirectory(imageTextRootOf(plan.cleanup.sourceRoot)).bytes
        : 0
    const identity = this.getIdentity(layout)
    return {
      supported: this.isSupported(),
      locationKind: layout.kind,
      root: layout.root,
      knowledgeRoot: layout.knowledgeRoot,
      imageTextRoot: layout.imageTextRoot,
      availability: layout.availability,
      identity: identity.status,
      ...(identity.marker ? { storageInstanceId: identity.marker } : {}),
      ...(layout.availabilityDetail ? { availabilityDetail: layout.availabilityDetail } : {}),
      usage: { ...usage, accountCount: currentAccount.accountCount },
      currentAccountUsage: currentAccount.usage,
      disk: getDiskSpace(layout.usable ? layout.root : layout.root),
      migration: plan,
      cleanupAvailableBytes,
      ...(this.lastError ? { lastError: this.lastError } : {})
    }
  }

  /**
   * 按当前账号单独统计一次占用。
   *
   * 为什么不能只给合计：用户看到"索引 2.3 GB"会以为全是自己的，实际可能是
   * 三个微信号各占一份。迁移前判断"要腾多少空间"必须能分清这两件事。
   */
  private measureCurrentAccount(layout: IndexStorageLayout): {
    accountCount: number
    usage: IndexStorageSummary['currentAccountUsage']
  } {
    const countAccounts = (root: string): number => {
      try {
        return fs
          .readdirSync(root, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && /^[a-f0-9]{32}$/.test(entry.name)).length
      } catch {
        return 0
      }
    }
    const accountCount = Math.max(
      countAccounts(layout.knowledgeRoot),
      countAccounts(layout.imageTextRoot)
    )
    const accountId = String(this.deps.getCurrentAccountId?.() ?? '').trim()
    if (!accountId) return { accountCount, usage: null }
    try {
      const knowledge = measureDirectory(
        path.join(layout.knowledgeRoot, knowledgeAccountKey(accountId))
      )
      const imageText = measureDirectory(
        path.join(layout.imageTextRoot, imageTextIndexAccountKey(accountId))
      )
      return {
        accountCount,
        usage: {
          knowledgeBytes: knowledge.bytes,
          imageTextBytes: imageText.bytes,
          totalBytes: knowledge.bytes + imageText.bytes
        }
      }
    } catch {
      return { accountCount, usage: null }
    }
  }

  prepareMigration(parentDirectory: string): IndexStoragePrepareOutcome {
    if (!this.isSupported()) return this.unsupportedFailure()
    // 当前位置本身都不可信时不允许发起迁移：那等于把可疑数据搬到新盘再宣布成功。
    const guard = this.getAvailabilityGuard()
    if (guard.ok === false) {
      this.lastError = guard.error
      return guard
    }
    const outcome = this.migration.prepare({
      parentDirectory,
      wechatRoots: this.deps.getWechatRoots?.() ?? []
    })
    if (outcome.ok === false) this.lastError = outcome.error
    else this.lastError = undefined
    return outcome
  }

  discardPlan(): IndexStorageActionResult {
    if (!this.isSupported()) return this.unsupportedFailure()
    return this.migration.discardPendingPlan()
  }

  prepareRestoreDefault(): IndexStoragePrepareOutcome {
    if (!this.isSupported()) return this.unsupportedFailure()
    const outcome = this.migration.prepareRestoreDefault()
    if (outcome.ok === false) this.lastError = outcome.error
    else this.lastError = undefined
    return outcome
  }

  async cleanupSource(): Promise<IndexStorageActionResult> {
    if (!this.isSupported()) return this.unsupportedFailure()
    const result = await this.migration.cleanupSource()
    if (result.ok === false) this.lastError = result.error
    return result
  }

  /**
   * 重新绑定当前目录（目录在，但归属标记缺失或身份不符）。
   *
   * 这是唯一「不搬数据、只确认归属」的入口，所以门槛必须硬：
   * 1. 两个索引目录里只允许 32 位 hash 账号目录 + 期望库名（出现陌生条目直接拒绝，
   *    绝不"顺手把别人的目录收编"）；
   * 2. 每个库跑 integrity_check，坏库不接收；
   * 3. 通过之后写入**新的**实例身份，并把路径+身份一起落盘。
   */
  rebindStorage(): IndexStorageActionResult {
    if (!this.isSupported()) return this.unsupportedFailure()
    // 重新绑定会改 marker 与 settings，与迁移共用一把锁。
    const locked = this.migration.runExclusive(() => this.rebindStorageLocked())
    if (!locked.ok) return this.migration.lockBusyFailure(locked.holder)
    return locked.value
  }

  private rebindStorageLocked(): IndexStorageActionResult {
    const layout = this.getLayout()
    if (layout.kind === 'default') {
      return { ok: false, code: 'UNKNOWN', error: '默认位置不需要重新绑定' }
    }
    if (!layout.usable) {
      const guard = this.getAvailabilityGuard()
      return guard.ok ? { ok: false, code: 'TARGET_UNAVAILABLE', error: '索引位置不可用' } : guard
    }

    const targets: Array<[string, string]> = [
      [path.join(layout.root, 'knowledge'), 'knowledge.sqlite'],
      [path.join(layout.root, 'image-text-index'), 'image-text-index.sqlite']
    ]
    for (const [directory, databaseName] of targets) {
      if (!fs.existsSync(directory)) continue
      const owned = assertOwnedIndexDirectory(directory, databaseName)
      if (owned.ok === false) return owned
      for (const account of fs.readdirSync(directory)) {
        const databasePath = path.join(directory, account, databaseName)
        if (!fs.existsSync(databasePath)) continue
        try {
          const db = new DatabaseSync(databasePath)
          try {
            const row = db.prepare('PRAGMA integrity_check;').get() as
              | Record<string, unknown>
              | undefined
            const verdict = String(Object.values(row ?? {})[0] ?? '')
            if (verdict !== 'ok') {
              return {
                ok: false,
                code: 'UNKNOWN',
                error: `目录中的索引库已损坏，未绑定：${path.relative(layout.root, databasePath)}（${verdict}）`
              }
            }
          } finally {
            db.close()
          }
        } catch (error) {
          return {
            ok: false,
            code: 'UNKNOWN',
            error: `无法读取索引库：${error instanceof Error ? error.message : String(error)}`
          }
        }
      }
    }

    const instanceId = randomUUID()
    writeIndexRootMarker(layout.root, { instanceId })
    const saved = this.deps.setConfiguredRoot(layout.root, instanceId)
    if (!saved.ok) {
      return { ok: false, code: 'NOT_WRITABLE', error: `保存绑定失败：${saved.error}` }
    }
    this.lastError = undefined
    this.deps.log('info', '索引存储目录已重新绑定', {
      root: layout.root,
      deviceId: describeDeviceId(layout.root)
    })
    return { ok: true }
  }

  /** 迁移计划阶段检查是否可以安全退出：有任务在跑就不能重启。 */
  canRestartForMigration(): { ok: true } | IndexStorageFailure {
    const running = this.deps.listRunningTasks?.() ?? []
    if (running.length > 0) {
      return {
        ok: false,
        code: 'TASKS_RUNNING',
        error: `以下任务仍在运行：${running.join('、')}`,
        hint: '请等待任务结束或取消任务后再重启完成迁移。'
      }
    }
    const plan = this.migration.readPlan()
    if (!plan || plan.phase !== 'pending') {
      return { ok: false, code: 'MIGRATION_IN_PROGRESS', error: '没有待执行的迁移计划' }
    }
    return { ok: true }
  }

  /** 迁移前必须确认的目录可写性（有些平台选择框能选中只读盘）。 */
  ensureTargetWritable(directory: string): boolean {
    try {
      fs.accessSync(directory, fs.constants.W_OK)
      return true
    } catch {
      return false
    }
  }
}
