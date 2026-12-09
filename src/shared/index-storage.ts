/**
 * 本地索引存储位置（Issue #86）在 main / preload / renderer 三侧共用的类型。
 *
 * 术语：
 * - **索引根（index storage root）**：一个目录，下面固定放 `knowledge/` 与
 *   `image-text-index/` 两个派生索引目录。默认情况下它就是 Electron 的 userData，
 *   即 `<userData>/knowledge` 与 `<userData>/image-text-index`。
 * - **账号哈希目录**：两个索引根下按 accountId 摘要分的子目录，Schema 与隔离方式
 *   不随存储位置变化。
 */

export const INDEX_STORAGE_ROOT_DIR_NAME = 'TraceMemo-Indexes'
export const INDEX_STORAGE_KNOWLEDGE_DIR = 'knowledge'
export const INDEX_STORAGE_IMAGE_TEXT_DIR = 'image-text-index'
export const INDEX_STORAGE_MARKER_FILE = '.tracememo-index-root.json'
export const INDEX_STORAGE_MARKER_APP = 'TraceMemo'

export type IndexStorageLocationKind = 'default' | 'custom'

/**
 * 索引存储位置的可用性。
 *
 * `missing` 覆盖「外置盘没插」「目录被删」「盘符换了」三种情况 —— 三者对用户是
 * 同一件事：索引位置现在读不到。**任何情况下都不能静默回到默认目录重建索引**，
 * 那会让用户以为数据还在，其实是一份空库。
 */
export type IndexStorageAvailability =
  | 'available'
  | 'missing'
  | 'not-directory'
  | 'permission-denied'

/**
 * 存储实例身份状态。
 *
 * - `default`：默认位置，没有归属标记，不存在"换盘"问题
 * - `bound`：自定义位置且标记里的实例身份与配置一致
 * - `unbound`：目录在但标记缺失/未绑定（例如手工拷来的目录、旧版本）→ 需要显式重新绑定
 * - `instance-changed`：同一路径换了磁盘（或换了一份别的索引）→ 必须显式处理
 */
export type IndexStorageIdentity = 'default' | 'bound' | 'unbound' | 'instance-changed'

export interface IndexStorageUsage {
  knowledgeBytes: number
  knowledgeFiles: number
  imageTextBytes: number
  imageTextFiles: number
  totalBytes: number
  /** 本机上参与统计的账号数（两个索引取较大值）。 */
  accountCount?: number
}

export interface IndexStorageAccountUsage {
  knowledgeBytes: number
  imageTextBytes: number
  totalBytes: number
}

export interface IndexStorageDiskSpace {
  path: string
  totalBytes: number
  freeBytes: number
}

export type IndexStorageMigrationPhase =
  | 'pending'
  | 'copying'
  | 'verifying'
  | 'committing'
  | 'completed'
  | 'cleanup-pending'
  | 'failed'

export interface IndexStorageMigrationCleanup {
  /** 旧索引所在的根（默认 root 时等于 userData）。 */
  sourceRoot: string
  bytes: number
  /** 旧副本是否已在本次会话被清理掉。 */
  done: boolean
}

/**
 * 迁移状态机的**持久化**形态。
 *
 * 落盘位置刻意放在原 userData（`<userData>/index-storage-migration.json`），
 * 因为迁移期间目标盘可能失效；状态不能跟着目标盘一起消失。
 */
export interface IndexStorageMigrationPlan {
  version: 1
  phase: IndexStorageMigrationPhase
  /** 迁移源根：`<sourceRoot>/{knowledge,image-text-index}`。 */
  sourceRoot: string
  /** 迁移目标根：`<targetRoot>/{knowledge,image-text-index}`。 */
  targetRoot: string
  /** 本次迁移搬运的账号目录名（账号哈希 key），只用于校验与展示。 */
  knowledgeAccounts: string[]
  imageTextAccounts: string[]
  totalBytes: number
  copiedBytes: number
  createdAt: number
  updatedAt: number
  startedAt?: number
  completedAt?: number
  /** 本次迁移是「恢复默认位置」：提交时把配置写成空串而不是 targetRoot。 */
  restoreDefault?: boolean
  /**
   * 迁移前的配置，用于"新索引首次读取失败"时**精确回退**。
   *
   * 不记这两个值，回退就只能靠猜 —— 而猜错一次就是索引全部失效。
   */
  previousRoot?: string
  previousInstanceId?: string
  /** 本次迁移生成的实例身份，崩溃重入必须复用。 */
  committedInstanceId?: string
  /** 失败原因（面向用户的中文描述）。 */
  error?: string
  cleanup: IndexStorageMigrationCleanup | null
}

export interface IndexStorageMigrationProgress {
  phase: IndexStorageMigrationPhase
  copiedBytes: number
  totalBytes: number
  error?: string
}

export interface IndexStorageSummary {
  /** 当前平台是否支持自定义索引位置（仅 Windows）。false 时其余字段仅为占位。 */
  supported: boolean
  locationKind: IndexStorageLocationKind
  /** 实际生效的索引根。自定义位置不可用时仍然是用户配置的那个路径，不回退。 */
  root: string
  knowledgeRoot: string
  imageTextRoot: string
  availability: IndexStorageAvailability
  availabilityDetail?: string
  identity: IndexStorageIdentity
  /** 目录里记录的实例身份（便于诊断，不含敏感信息）。 */
  storageInstanceId?: string
  /** 全部账号合计。 */
  usage: IndexStorageUsage
  /** 当前登录账号的占用；未连接数据库时为 null。 */
  currentAccountUsage: IndexStorageAccountUsage | null
  disk: IndexStorageDiskSpace | null
  migration: IndexStorageMigrationPlan | null
  /** 迁移完成后可以清理旧副本时给出占用，供 UI 显示「可释放 X」。 */
  cleanupAvailableBytes: number
  /** 恢复默认位置时被拒绝等场景的最近一次原因。 */
  lastError?: string
}

export type IndexStorageErrorCode =
  | 'EMPTY_PATH'
  | 'NOT_ABSOLUTE'
  | 'NETWORK_PATH'
  | 'DRIVE_ROOT'
  | 'PROTECTED_PATH'
  | 'INSIDE_USER_DATA'
  | 'INSIDE_WECHAT_DATA'
  | 'NESTED_WITH_SOURCE'
  | 'SYMLINK'
  | 'NOT_A_DIRECTORY'
  | 'OCCUPIED'
  | 'NOT_WRITABLE'
  | 'NO_SPACE'
  | 'TASKS_RUNNING'
  | 'MIGRATION_IN_PROGRESS'
  | 'TARGET_UNAVAILABLE'
  | 'UNSUPPORTED'
  | 'UNKNOWN'

export interface IndexStorageFailure {
  ok: false
  code: IndexStorageErrorCode
  error: string
  /** 需要用户处理时给出可读的下一步，例如「请等待任务结束」。 */
  hint?: string
}

export interface IndexStoragePrepareResult {
  ok: true
  plan: IndexStorageMigrationPlan
  /** 目标根可用空间（迁移后的剩余空间），用于确认弹窗展示。 */
  freeAfterBytes: number
  requiredBytes: number
}

export interface IndexStorageActionOk {
  ok: true
}

export type IndexStoragePrepareOutcome = IndexStoragePrepareResult | IndexStorageFailure
export type IndexStorageActionResult = IndexStorageActionOk | IndexStorageFailure

export interface IndexStorageSelectDirectoryResult {
  ok: boolean
  canceled?: boolean
  path?: string
  error?: string
}

export interface IndexStorageTaskState {
  /** 正在跑的索引任务名，空数组表示当前没有任务。 */
  running: string[]
}
