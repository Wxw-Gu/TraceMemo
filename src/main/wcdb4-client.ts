import fs from 'fs-extra'
import path from 'path'
import os from 'os'
import crypto from 'crypto'
import { createRequire } from 'module'
import { app } from 'electron'
import { createConnection, Socket } from 'net'
import { getResourceRoots } from './resource-paths'
import { resolveWcdbLibrary } from './native-runtime-paths'
import { wcdbDebugLog, isWcdbDebugEnabled } from './wcdb-debug'
import { looksLikePermissionDenied, PathAccessDeniedError } from './services/path-access-probe'
import type { ImageMessageCountProbe } from '../shared/image-text-index'
import { imageTextWindowToSeconds } from '../shared/image-text-index'

export interface Wcdb4Session {
  username: string
  nickname: string
  avatar?: string
  wechatNickname?: string
  remark?: string
  alias?: string
  wechatId?: string
  wxid?: string
  legacyIdentifier?: string
  isFolded?: boolean
  isMuted?: boolean
  raw: Record<string, unknown>
}

export interface Wcdb4Message {
  mesLocalID: string
  serverId?: string
  mesDes: number
  messageType: string
  msgCreateTime: string
  msgContent: string
  sender?: string
  senderNickname?: string
  senderAvatar?: string
  raw: Record<string, unknown>
}

export interface Wcdb4MessageQueryOptions {
  limit?: number
}

/**
 * 分页游标。两者都必须是数值：按字符串比较会把 `10` 排到 `9` 前面，翻页就会跳段。
 */
export interface Wcdb4MessageCursor {
  createTime: number
  localId: number
}

/**
 * 从跨分片命中里选出唯一消息。
 *
 * `local_id` 只在单库内唯一；同一会话可能横跨多个 message_N.db，同一个
 * `local_id` 会命中多条。带 `create_time` 的复合身份才能唯一定位。
 */
export function selectMessageLocation(
  hits: Wcdb4MessageCursor[],
  wantedTime: number | null
): { status: 'found'; location: Wcdb4MessageCursor } | { status: 'ambiguous' | 'not_found' } {
  if (wantedTime !== null) {
    const exact = hits.filter((hit) => hit.createTime === wantedTime)
    if (exact.length === 1) return { status: 'found', location: exact[0] }
    return { status: exact.length > 1 ? 'ambiguous' : 'not_found' }
  }
  if (hits.length === 1) return { status: 'found', location: hits[0] }
  return { status: hits.length > 1 ? 'ambiguous' : 'not_found' }
}

export interface Wcdb4MessagePage {
  messages: Wcdb4Message[]
  /** 下一页起点；`null` 表示该会话已读完。 */
  cursor: Wcdb4MessageCursor | null
  hasMore: boolean
  /**
   * 读取失败的分片表名。非空表示本页只是**部分**结果，调用方不得据此把会话标记为已覆盖。
   */
  failedStores: string[]
}

export interface Wcdb4ConversationMessageCount {
  /** `null` 表示统计失败，调用方不能当成 0。 */
  count: number | null
  /** 分片时间范围重叠时为 true：重叠区可能有重复行，`count` 只是上限。 */
  approximate: boolean
  failedStores: string[]
}

export interface Wcdb4SessionQueryOptions {
  hydrateDisplayNames?: boolean
  hydrateStatuses?: boolean
}

export interface WindowsNativePathBridgeOptions {
  platform?: NodeJS.Platform
  publicRoot?: string
}

type Wcdb4MessageStore = {
  tableName: string
  dbPath: string
  senderTableName?: string
}

type MessageStoreOrderStrategy = 'create_time' | 'sort_seq' | 'none'

type MessageStoreQueryMeta = {
  orderStrategy: MessageStoreOrderStrategy
  sortSeqUsesMillis: boolean
}

type CachedMessageStores = {
  dirSignature: string
  cachedAt: number
  stores: Wcdb4MessageStore[]
}

const MESSAGE_STORE_CACHE_TTL_MS = 60_000
const SORT_SEQ_RANGE_PADDING_SEC = 86_400

export interface Wcdb4GroupMember {
  m_nsUsrName: string
  nickname: string
  groupNickname: string
  wechatNickname: string
  remark: string
  m_nsHeadImgUrl: string
}

export type Wcdb4GroupMemberBatchStatus = 'ok' | 'not_found'

export interface Wcdb4GroupMemberIdsBatchItem {
  roomId: string
  status: Wcdb4GroupMemberBatchStatus
  memberWxids: string[]
}

function normalizeGroupMemberIdsBatch(
  value: unknown,
  requestedRoomIds: string[]
): Wcdb4GroupMemberIdsBatchItem[] | null {
  if (!Array.isArray(value) || value.length !== requestedRoomIds.length) return null
  const requested = new Set(requestedRoomIds)
  const results = new Map<string, Wcdb4GroupMemberIdsBatchItem>()
  for (const rawItem of value) {
    if (!rawItem || typeof rawItem !== 'object') return null
    const item = rawItem as Record<string, unknown>
    const roomId = typeof item.roomId === 'string' ? item.roomId.trim() : ''
    const status = item.status
    if (
      !roomId ||
      !requested.has(roomId) ||
      results.has(roomId) ||
      (status !== 'ok' && status !== 'not_found') ||
      !Array.isArray(item.memberWxids) ||
      item.memberWxids.some((memberWxid) => typeof memberWxid !== 'string' || !memberWxid.trim())
    ) {
      return null
    }
    results.set(roomId, {
      roomId,
      status,
      memberWxids: Array.from(new Set(item.memberWxids.map((memberWxid) => memberWxid.trim())))
    })
  }
  if (results.size !== requestedRoomIds.length) return null
  return requestedRoomIds.map((roomId) => results.get(roomId)!)
}

/**
 * 联系人表中独立保存的成员名称字段。
 *
 * 群成员接口的 nickname 在部分微信数据版本中会被通讯录备注覆盖，因此不能用它
 * 推断微信昵称或备注。
 */
type Wcdb4ContactMemberNames = {
  wechatNickname: string
  remark: string
}

export type Wcdb4ContactIdentity = {
  username: string
  wechatId?: string
  wxid: string
  legacyIdentifier?: string
}

export interface Wcdb4ImageHardlink {
  file_name?: string
  full_path?: string
  [key: string]: unknown
}

export interface Wcdb4VideoHardlink {
  resolved_md5?: string
  [key: string]: unknown
}

export interface Wcdb4FileHardlink {
  md5: string
  file_name: string
  file_size?: number
  dir1?: string
  dir2?: string
  full_path: string
}

type KoffiModule = {
  load: (libraryPath: string) => KoffiLibrary
  decode: (ptr: unknown, type: string, length: number) => string
}

export interface Wcdb4CloseOptions {
  shutdownNative?: boolean
}

// 进程级原生运行时状态：wcdb_shutdown 会清空整个进程的全部账号句柄，
// 仅在最后一个活跃连接释放且无排空中连接时才允许执行。
let wcdbBootstrapLib: KoffiLibrary | null = null
let wcdbNeedsReinit = false
const activeWcdbClients = new Set<Wcdb4Client>()
const drainingWcdbClients = new Set<Wcdb4Client>()
let nativeMonitorOwner: Wcdb4Client | null = null
let lastWcdbShutdownFn: (() => number) | null = null
let wcdbRuntimeDirty = false

function setNativeMonitorOwner(owner: Wcdb4Client | null): void {
  nativeMonitorOwner = owner
}

const DB_COMPONENT_UNAVAILABLE_MESSAGE = '本地数据库组件初始化失败，请确认应用安装完整。'

class NativeDbInitError extends Error {
  readonly nativeCode: number
  readonly phase: string

  constructor(message: string, nativeCode: number, phase: string) {
    super(message)
    this.name = 'NativeDbInitError'
    this.nativeCode = nativeCode
    this.phase = phase
  }
}

// -3002 一码四因（密钥错、不存在、不可读、损坏），先看文件系统事实再判码。
function describeDbOpenFailure(code: number, sessionDbPath: string): string {
  if (code === -2003) return DB_COMPONENT_UNAVAILABLE_MESSAGE

  let exists = false
  try {
    exists = Boolean(sessionDbPath) && fs.existsSync(sessionDbPath)
  } catch {
    exists = false
  }
  if (!exists) {
    return '未找到微信数据库文件，请确认微信已登录目标账号，并重新选择数据目录。'
  }

  try {
    fs.accessSync(sessionDbPath, fs.constants.R_OK)
  } catch {
    return '数据库文件不可读，请在系统设置中授予文件访问权限后重试。'
  }

  if (code === -3002) {
    return '数据库无法打开：密钥与当前账号不匹配，或数据库文件已损坏。'
  }
  return '本地数据库初始化失败，请稍后重试。'
}

class NativeWcdbError extends Error {
  readonly nativeCode: number
  readonly phase = 'query'

  constructor(nativeCode: number) {
    super(describeWcdbQueryFailure(nativeCode))
    this.name = 'NativeWcdbError'
    this.nativeCode = nativeCode
  }
}

function describeWcdbQueryFailure(code: number): string {
  if (code === -2003) return DB_COMPONENT_UNAVAILABLE_MESSAGE
  if (code === -3003 || code === -3004) {
    return '读取微信数据库失败：密钥可能与该账号不匹配，或数据库文件已损坏。'
  }
  if (code === -3006) return '数据库连接已失效，请重新连接。'
  return '本地数据库读取失败，请稍后重试。'
}

export function getNativeErrorCode(error: unknown): number | null {
  const code = (error as { nativeCode?: unknown } | null | undefined)?.nativeCode
  return typeof code === 'number' ? code : null
}

let wcdbBootstrapAsyncPromise: Promise<KoffiLibrary> | null = null

export function bootstrapWcdbNative(libPath?: string, libDirOverride?: string): KoffiLibrary {
  if (wcdbBootstrapLib) return wcdbBootstrapLib

  const koffi = nodeRequire('koffi') as KoffiModule
  const resolvedLibPath = libPath || Wcdb4Client.resolveNativeLibrary()
  const libDir = libDirOverride || path.dirname(resolvedLibPath)
  console.log(
    `[WCDB4] bootstrap koffi.load begin ${resolvedLibPath} cwd=${process.cwd()} resourcesPath=${process.resourcesPath || ''}`
  )
  for (const name of process.platform === 'win32'
    ? ['WCDB.dll', 'SDL2.dll']
    : process.platform === 'darwin'
      ? ['libWCDB.dylib']
      : []) {
    const preloadPath = path.join(libDir, name)
    if (!fs.existsSync(preloadPath)) continue
    try {
      koffi.load(preloadPath)
      console.log(`[WCDB4] bootstrap preload ok ${preloadPath}`)
    } catch {
      console.warn(`[WCDB4] bootstrap preload failed ${preloadPath}`)
    }
  }
  const lib = koffi.load(resolvedLibPath)
  console.log(`[WCDB4] bootstrap koffi.load ok ${resolvedLibPath}`)

  const initProtection = lib.func('int32 InitProtection(const char* resourcePath)') as (
    resourcePath: string
  ) => number
  const resourceRoots = Array.from(
    new Set(
      [
        libDir,
        path.dirname(libDir),
        process.env.WCDB_RESOURCES_PATH || '',
        ...getResourceRoots()
      ].filter(Boolean)
    )
  )
  let lastCode = -1
  let initOk = false
  for (const resourceRoot of resourceRoots) {
    try {
      console.log(`[WCDB4] bootstrap InitProtection call ${resourceRoot}`)
      lastCode = Number(initProtection(resourceRoot))
      console.log(`[WCDB4] bootstrap InitProtection rc=${lastCode} path=${resourceRoot}`)
      if (lastCode === 0) {
        initOk = true
        console.log(`[WCDB4] bootstrap InitProtection ok path=${resourceRoot}`)
        break
      }
    } catch (error) {
      console.warn(`[WCDB4] bootstrap InitProtection exception path=${resourceRoot}`, error)
    }
  }
  if (!initOk) {
    if (lastCode === -2003) {
      // -2003 重试无效；其他非 0 仍要继续，兼容旧构建。
      throw new NativeDbInitError(DB_COMPONENT_UNAVAILABLE_MESSAGE, lastCode, 'InitProtection')
    }
    if (isWcdbDebugEnabled()) {
      console.warn(
        `[WCDB4] bootstrap InitProtection rc=${lastCode}，继续尝试 wcdb_init/open; tried=${resourceRoots.join(' | ')}`
      )
    } else {
      console.warn('[WCDB4] bootstrap InitProtection 未成功，继续尝试后续初始化')
    }
  } else {
    const wcdbInit = lib.func('int32 wcdb_init()') as () => number
    console.log('[WCDB4] bootstrap wcdb_init begin')
    const initRc = Number(wcdbInit())
    console.log(`[WCDB4] bootstrap wcdb_init rc=${initRc}`)
    if (initRc !== 0) {
      console.warn(
        isWcdbDebugEnabled()
          ? `[WCDB4] bootstrap wcdb_init rc=${initRc}，继续尝试 wcdb_open_account`
          : '[WCDB4] bootstrap wcdb_init 未成功，继续尝试打开数据库'
      )
    }
  }

  wcdbBootstrapLib = lib
  return lib
}

export function bootstrapWcdbNativeAsync(
  libPath?: string,
  libDirOverride?: string
): Promise<KoffiLibrary> {
  if (wcdbBootstrapLib) return Promise.resolve(wcdbBootstrapLib)
  if (wcdbBootstrapAsyncPromise) return wcdbBootstrapAsyncPromise

  wcdbBootstrapAsyncPromise = (async () => {
    const koffi = nodeRequire('koffi') as KoffiModule
    const resolvedLibPath = libPath || Wcdb4Client.resolveNativeLibrary()
    const libDir = libDirOverride || path.dirname(resolvedLibPath)
    for (const name of process.platform === 'win32'
      ? ['WCDB.dll', 'SDL2.dll']
      : process.platform === 'darwin'
        ? ['libWCDB.dylib']
        : []) {
      const preloadPath = path.join(libDir, name)
      if (!fs.existsSync(preloadPath)) continue
      try {
        koffi.load(preloadPath)
      } catch {
        // The main library may still resolve its dependencies through the loader.
      }
    }
    const lib = koffi.load(resolvedLibPath)
    const initProtection = lib.func('int32 InitProtection(const char* resourcePath)') as (
      resourcePath: string
    ) => number
    const resourceRoots = Array.from(
      new Set(
        [
          libDir,
          path.dirname(libDir),
          process.env.WCDB_RESOURCES_PATH || '',
          ...getResourceRoots()
        ].filter(Boolean)
      )
    )
    let initOk = false
    let lastInitCode = -1
    for (const resourceRoot of resourceRoots) {
      try {
        lastInitCode = Number(initProtection(resourceRoot))
        if (lastInitCode === 0) {
          initOk = true
          break
        }
      } catch {
        // Try the next resource root.
      }
    }
    if (!initOk && lastInitCode === -2003) {
      throw new NativeDbInitError(DB_COMPONENT_UNAVAILABLE_MESSAGE, lastInitCode, 'InitProtection')
    }
    if (initOk) {
      const wcdbInit = lib.func('int32 wcdb_init()') as KoffiAsyncFunction
      await new Promise<void>((resolve, reject) => {
        wcdbInit.async((error: unknown, result: unknown) => {
          if (error) {
            reject(error)
            return
          }
          if (Number(result) !== 0) {
            console.warn(`[WCDB4] async wcdb_init rc=${Number(result)}`)
          }
          resolve()
        })
      })
    }
    wcdbBootstrapLib = lib
    return lib
  })().catch((error) => {
    wcdbBootstrapAsyncPromise = null
    throw error
  })
  return wcdbBootstrapAsyncPromise
}

type KoffiLibrary = {
  func: (signature: string) => KoffiAsyncFunction
}

type KoffiAsyncFunction = ((...args: unknown[]) => unknown) & {
  async: (...args: unknown[]) => void
}

type WcdbVoidOut = [unknown]
type WcdbHandleOut = [number]

export interface Wcdb4VoiceDataRequest {
  sessionId: string
  createTime: number
  candidates: string[]
  localId?: number
  svrId?: string | number
}

export interface Wcdb4VoiceDataResult {
  success: boolean
  hex?: string
  error: string
}

const nodeRequire = createRequire(import.meta.url)

function isAsciiPath(value: string): boolean {
  return /^[\x20-\x7e]+$/.test(value)
}

export function resolveWindowsNativeAccountRoot(
  accountRoot: string,
  options: WindowsNativePathBridgeOptions = {}
): string {
  const platform = options.platform || process.platform
  if (platform !== 'win32' || isAsciiPath(accountRoot)) return accountRoot

  const publicRoot = [
    options.publicRoot,
    process.env.PUBLIC,
    path.join(process.env.SystemDrive || 'C:', 'Users', 'Public')
  ]
    .map((candidate) => String(candidate || '').trim())
    .find((candidate) => candidate && isAsciiPath(candidate))
  if (!publicRoot || !isAsciiPath(publicRoot)) return accountRoot

  const bridgeId = crypto
    .createHash('sha256')
    .update(path.resolve(accountRoot).toLowerCase())
    .digest('hex')
    .slice(0, 24)
  const legacyBridgePath = path.join(publicRoot, 'WechatExplorer', 'path-bridges', bridgeId)
  try {
    if (fs.existsSync(legacyBridgePath)) {
      const legacyTarget = fs.realpathSync.native(legacyBridgePath)
      const canonicalAccountRoot = fs.realpathSync.native(accountRoot)
      if (
        path.resolve(legacyTarget).toLowerCase() ===
        path.resolve(canonicalAccountRoot).toLowerCase()
      ) {
        return legacyBridgePath
      }
    }
  } catch {
    // An unreadable legacy junction is left untouched; TraceMemo creates its own bridge below.
  }

  const bridgeRoot = path.join(publicRoot, 'TraceMemo', 'path-bridges')
  const bridgePath = path.join(bridgeRoot, bridgeId)
  try {
    fs.ensureDirSync(bridgeRoot)
    if (fs.existsSync(bridgePath)) {
      const existingTarget = fs.realpathSync.native(bridgePath)
      const canonicalAccountRoot = fs.realpathSync.native(accountRoot)
      if (
        path.resolve(existingTarget).toLowerCase() ===
        path.resolve(canonicalAccountRoot).toLowerCase()
      ) {
        return bridgePath
      }
      fs.removeSync(bridgePath)
    }
    fs.symlinkSync(path.resolve(accountRoot), bridgePath, 'junction')
    return bridgePath
  } catch (error) {
    console.warn('[WCDB4] 无法为中文数据目录建立 native 路径别名:', error)
    return accountRoot
  }
}

/**
 * native monitor 事件（pipe / socket 上的一行 JSON）。
 *
 * ## 两个协议版本
 *
 * **v1（历史）** —— 变更信号来自**文件系统通知**（Windows `ReadDirectoryChangesW` /
 * macOS `kqueue`），native 只知道「哪个文件被写了」：
 *
 * ```json
 * {"db":"message_0.db","table":"message","action":"update"}
 * ```
 *
 * 它**不携带会话**，所以上层只能回读「最近活跃会话」。`protocol` 会标成 1。
 *
 * **v2（Native Monitor Event v2）** —— native 侧在收到文件变化后做一次
 * SessionTable watermark diff，把**每一个真正变化的会话**各发一条：
 *
 * ```json
 * {"version":2,"kind":"message_change","session_id":"xxx@chatroom",
 *  "db":"message_0.db","table":"message","action":"update","observed_at_ms":1}
 * ```
 *
 * `protocol = 2` 且带 `sessionId` 时，上层可以**直接按会话回读**，不再依赖
 * `getSessions()[0]`。
 *
 * **降级规则**：只要 `version`/`kind`/`session_id` 任一不符合 v2 契约，
 * 就按 v1 处理（`protocol = 1`）—— 宁可不精确，也不能拿一个不可信的会话 id 去读。
 */
export interface Wcdb4MonitorEvent {
  /** pipe 上的原始一行（原样转发给需要它的消费者，例如退群监控）。 */
  raw: string
  /** 语义化的动作类型。当事件语义出现时用它，比如 `'user_change'`。 */
  type: string
  action: string
  /** `2` = 精确会话事件；`1` = legacy（不含会话）。 */
  protocol: 1 | 2
  /** 粗表分类：`database` / `message` / `Session` / `contact`。 */
  table: string
  /** `protocol === 2` 时才有：发生变化的会话（`xxx@chatroom` 或 wxid）。 */
  sessionId?: string
  /** native 侧观测时刻（epoch ms），仅用于诊断。 */
  observedAtMs?: number
}

/** 把 pipe 上的一行 payload 解析成事件。纯函数，便于单测。 */
export function parseMonitorEvent(rawPayload: string): Wcdb4MonitorEvent {
  const raw = rawPayload.trim()
  let parsed: Record<string, unknown> = {}
  try {
    const value = JSON.parse(raw) as unknown
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      parsed = value as Record<string, unknown>
    }
  } catch {
    // 不是 JSON：当作 legacy 事件处理，保留原始 payload。
  }

  const action = typeof parsed.action === 'string' && parsed.action ? parsed.action : 'update'
  const sessionId = typeof parsed.session_id === 'string' ? parsed.session_id.trim() : ''
  // 三个条件缺一不可：版本、语义、以及**非空**的会话 id。
  const precise = parsed.version === 2 && parsed.kind === 'message_change' && Boolean(sessionId)

  return {
    raw,
    type: action,
    action,
    protocol: precise ? 2 : 1,
    table: typeof parsed.table === 'string' ? parsed.table : '',
    ...(precise ? { sessionId } : {}),
    ...(typeof parsed.observed_at_ms === 'number' ? { observedAtMs: parsed.observed_at_ms } : {})
  }
}

/** 老版「防撤回保护」在某个消息分片上留下的残留。 */
export interface LegacyRecallResidueShard {
  /** 分片文件名，如 `message_0.db`（不含会话信息，可以进日志）。 */
  shard: string
  dbPath: string
  /** 本应用自己装的抓取触发器：`_wxe_capture_<sha1(表名)[0:16]>` */
  triggers: string[]
  /** 老日志表：`_wxe_recall_journal_<sha1(表名)[0:16]>` */
  journals: string[]
}

export interface LegacyRecallResidueReport {
  found: boolean
  shards: LegacyRecallResidueShard[]
  triggerCount: number
  journalCount: number
  /**
   * 行为分类：`blocking*` 带 `RAISE(IGNORE)`、会吃掉微信写库动作；
   * `passive` 只复制行，不改变微信行为。
   */
  blockingDeleteCount: number
  blockingInsertCount: number
  passiveCount: number
}

/**
 * 老版防撤回保护（recall journal）的命名规则，安装侧与扫描侧共用。
 */
const LEGACY_RECALL_TRIGGER_PREFIX = '_wxe_capture_'
const LEGACY_RECALL_JOURNAL_PREFIX = '_wxe_recall_journal_'
/**
 * 触发器体里必须同时出现这两个列名才算「本应用装的」（安装时写入的私有标记）。
 */
const LEGACY_RECALL_TRIGGER_MARKERS = ['_wxe_source_table', '_wxe_captured_at'] as const

export class Wcdb4Client {
  // 惰性求值：不能在类定义期调用 app.getPath('documents')——模块加载时
  // Electron app 尚未就绪（vitest 下 electron 甚至只是占位模块），直接调用会崩。
  static get defaultRoot(): string {
    return Wcdb4Client.findExistingDefaultRoot()
  }

  private readonly key: string
  private readonly accountRoot: string
  private readonly nativeAccountRoot: string
  private readonly wxid: string
  private readonly dbStoragePath: string
  private readonly sessionDbPath: string
  private koffi: KoffiModule | null = null
  private handle: number | null = null
  private displayNameCache = new Map<string, string>()
  /** 企业群名查过但 bizchat 里没有的会话，避免同步路径反复打库。 */
  private enterpriseGroupNameMisses = new Set<string>()
  private contactIdentityCache = new Map<string, Wcdb4ContactIdentity>()
  private avatarCache = new Map<string, string>()
  private sessionStatusCache = new Map<string, { isFolded: boolean; isMuted: boolean }>()
  private groupNicknameCache = new Map<string, Map<string, string>>()
  private cachedSessions: Wcdb4Session[] | null = null
  private cachedChatTables: { name: string; db_number: string }[] | null = null
  private sessionsInFlight: Promise<Wcdb4Session[]> | null = null
  private sessionDisplayNamesInFlight: Promise<void> | null = null
  private sessionDisplayNamesHydrated = false
  private sessionStatusesInFlight: Promise<void> | null = null
  private sessionStatusesUpdatedAt = 0
  private sessionCacheGeneration = 0
  private closing = false
  private nativeCallsInFlight = new Set<Promise<unknown>>()

  private wcdbInit: (() => number) | null = null
  private wcdbShutdown: (() => number) | null = null
  private wcdbOpenAccount:
    | ((sessionDbPath: string, key: string, handleOut: WcdbHandleOut) => number)
    | null = null
  private wcdbOpenAccountAsync: KoffiAsyncFunction | null = null
  private wcdbSetMyWxid: ((handle: number, wxid: string) => number) | null = null
  private wcdbFreeString: ((ptr: unknown) => void) | null = null
  private wcdbGetSessions: ((handle: number, outJson: WcdbVoidOut) => number) | null = null
  private wcdbGetMessages:
    | ((
        handle: number,
        username: string,
        limit: number,
        offset: number,
        outJson: WcdbVoidOut
      ) => number)
    | null = null
  private wcdbGetMessageTableStats:
    | ((handle: number, username: string, outJson: WcdbVoidOut) => number)
    | null = null
  private wcdbGetDisplayNames:
    | ((handle: number, usernamesJson: string, outJson: WcdbVoidOut) => number)
    | null = null
  private wcdbGetAvatarUrls:
    | ((handle: number, usernamesJson: string, outJson: WcdbVoidOut) => number)
    | null = null
  private wcdbGetContactStatus:
    | ((handle: number, usernamesJson: string, outJson: WcdbVoidOut) => number)
    | null = null
  private wcdbGetHeadImageBuffers:
    | ((handle: number, usernamesJson: string, outJson: WcdbVoidOut) => number)
    | null = null
  private wcdbExecQuery:
    | ((handle: number, kind: string, dbPath: string, sql: string, outJson: WcdbVoidOut) => number)
    | null = null
  private wcdbGetGroupMembers:
    | ((handle: number, chatroomId: string, outJson: WcdbVoidOut) => number)
    | null = null
  private wcdbGetGroupMembersBatch:
    | ((handle: number, chatroomIdsJson: string, outJson: WcdbVoidOut) => number)
    | null = null
  // 微信消息插入开关（native extension，不属于最初 27 个绑定）
  private wcdbMsgInsertSetSwitch:
    | ((handle: number, dbPath: string, name: string, enabled: number) => number)
    | null = null
  private wcdbMsgInsertGetSwitches:
    | ((handle: number, dbPath: string, outJson: WcdbVoidOut) => number)
    | null = null
  private wcdbGetGroupNicknames:
    | ((handle: number, chatroomId: string, outJson: WcdbVoidOut) => number)
    | null = null
  private wcdbOpenMessageCursor:
    | ((
        handle: number,
        username: string,
        batchSize: number,
        ascending: number,
        beginTimestamp: number,
        endTimestamp: number,
        cursorOut: WcdbHandleOut
      ) => number)
    | null = null
  private wcdbFetchMessageBatch:
    | ((handle: number, cursor: number, outJson: WcdbVoidOut, outHasMore: [number]) => number)
    | null = null
  private wcdbCloseMessageCursor: ((handle: number, cursor: number) => number) | null = null
  private wcdbGetVoiceData:
    | ((
        handle: number,
        sessionId: string,
        createTime: number,
        localId: number,
        svrId: bigint,
        candidatesJson: string,
        outHex: WcdbVoidOut
      ) => number)
    | null = null
  private wcdbGetVoiceDataBatch: KoffiAsyncFunction | null = null
  private wcdbResolveImageHardlink:
    | ((handle: number, md5: string, accountDir: string, outJson: WcdbVoidOut) => number)
    | null = null
  private wcdbResolveVideoHardlink:
    | ((handle: number, md5: string, dbPath: string, outJson: WcdbVoidOut) => number)
    | null = null
  private wcdbGetEmoticonCdnUrl:
    | ((handle: number, dbPath: string, md5: string, outUrl: WcdbVoidOut) => number)
    | null = null
  private wcdbStartMonitorPipe: (() => number) | null = null
  private wcdbStopMonitorPipe: (() => void) | null = null
  private wcdbGetMonitorPipeName: ((outName: WcdbVoidOut) => number) | null = null
  private monitorPipeClient: Socket | null = null
  private monitorCallback: ((event: Wcdb4MonitorEvent) => void) | null = null
  private monitorConnectTimer: ReturnType<typeof setTimeout> | null = null
  private monitorReconnectTimer: ReturnType<typeof setTimeout> | null = null
  private monitorPipePath = ''
  private monitorStarted = false
  private messageStoreCache?: Map<string, CachedMessageStores>
  private senderTableNameCache?: Map<string, string | null>
  private messageStoreQueryMetaCache?: Map<string, MessageStoreQueryMeta>

  constructor(key: string, accountRoot?: string) {
    this.key = key.replace(/^0x/i, '').trim()
    this.accountRoot = accountRoot
      ? Wcdb4Client.resolveAccountRoot(accountRoot)
      : Wcdb4Client.findLatestAccountRoot()
    this.nativeAccountRoot = resolveWindowsNativeAccountRoot(this.accountRoot)
    this.wxid = Wcdb4Client.cleanAccountDirName(path.basename(this.accountRoot))
    this.dbStoragePath = path.join(this.nativeAccountRoot, 'db_storage')
    this.sessionDbPath = this.findSessionDb()

    if (!this.sessionDbPath) {
      /*
       * 先追问一次「到底是文件缺失，还是读不了」。
       *
       * `findSessionDb()` 依赖 `fs.existsSync()`，而它对 EPERM / EACCES 同样返回
       * `false` —— 权限被拒会被静默降级成"文件不存在"。macOS 上未授予完全磁盘访问
       * 权限时走的正是这条路径：数据目录其实是完整的。此时若照旧抛「未找到」，
       * 用户会去查路径和重装，而真正该做的是去系统设置授权。
       */
      const expected = path.join(this.dbStoragePath, 'session', 'session.db')
      if (looksLikePermissionDenied(expected) || looksLikePermissionDenied(this.dbStoragePath)) {
        throw new PathAccessDeniedError(this.dbStoragePath)
      }
      throw new Error(`未找到微信 4.0 session.db: ${this.dbStoragePath}`)
    }
  }

  static resolveAccountRoot(accountRoot: string): string {
    const target = (accountRoot || '').trim().replace(/[\\/]+$/, '')
    if (!target) {
      throw new Error('微信 4.0 账号目录不能为空')
    }
    if (Wcdb4Client.hasDbStorage(target)) {
      return target
    }
    if (!fs.existsSync(target)) {
      // 同 session.db：existsSync 分不出"不存在"与"读不了"，追问一次再下结论。
      if (looksLikePermissionDenied(target)) throw new PathAccessDeniedError(target)
      throw new Error(`未找到微信 4.0 数据目录: ${target}`)
    }
    const candidates = fs
      .readdirSync(target)
      .map((name) => path.join(target, name))
      .filter((candidate) => Wcdb4Client.hasDbStorage(candidate))
      .sort(Wcdb4Client.compareAccountDirs)
    if (!candidates[0]) {
      throw new Error(`未找到包含 db_storage 的微信 4.0 账号目录: ${target}`)
    }
    return candidates[0]
  }

  static findLatestAccountRoot(): string {
    const root = Wcdb4Client.defaultRoot
    if (!fs.existsSync(root)) {
      // 默认根目录读不了同样要区分：macOS 上这就是"没授权"的表现，不是"没装微信"。
      if (looksLikePermissionDenied(root)) throw new PathAccessDeniedError(root)
      throw new Error(`未找到微信 4.0 数据目录: ${root}`)
    }

    if (Wcdb4Client.hasDbStorage(root)) {
      return root
    }

    const candidates = fs
      .readdirSync(root)
      .map((name) => path.join(root, name))
      .filter((candidate) => Wcdb4Client.hasDbStorage(candidate))
      .sort(Wcdb4Client.compareAccountDirs)

    if (!candidates[0]) {
      throw new Error(`未找到包含 db_storage 的微信 4.0 账号目录: ${root}`)
    }

    return candidates[0]
  }

  private static findExistingDefaultRoot(): string {
    const roots = Wcdb4Client.getDefaultRootCandidates()
    return roots.find((root) => Wcdb4Client.isUsableRoot(root)) || roots[0]
  }

  private static getDefaultRootCandidates(): string[] {
    const home = os.homedir()
    if (process.platform === 'win32') {
      // 仅支持 WeChat 4.0：只认 xwechat_files，V3 时代的 "WeChat Files" 不再加入候选
      // 文档目录可能被用户移走（如 Windows 设置里改到 D 盘）：app.getPath('documents')
      // 跟随 Shell 重定向，是微信 4.0 实际写入的位置；保留 %USERPROFILE%\Documents 兜底。
      const candidates = [
        path.join(app.getPath('documents'), 'xwechat_files'),
        path.join(home, 'Documents', 'xwechat_files'),
        path.join(home, 'AppData', 'Roaming', 'Tencent', 'xwechat_files')
      ]
      return Array.from(new Set(candidates))
    }
    return [
      path.join(home, 'Library/Containers/com.tencent.xinWeChat/Data/Documents/xwechat_files')
    ]
  }

  private static hasDbStorage(candidate: string): boolean {
    try {
      return (
        fs.statSync(candidate).isDirectory() && fs.existsSync(path.join(candidate, 'db_storage'))
      )
    } catch {
      return false
    }
  }

  private static isUsableRoot(candidate: string): boolean {
    if (!fs.existsSync(candidate)) return false
    if (Wcdb4Client.hasDbStorage(candidate)) return true
    try {
      return fs
        .readdirSync(candidate)
        .some((name) => Wcdb4Client.hasDbStorage(path.join(candidate, name)))
    } catch {
      return false
    }
  }

  private static hasSessionDb(candidate: string): boolean {
    return (
      fs.existsSync(path.join(candidate, 'db_storage', 'session', 'session.db')) ||
      fs.existsSync(path.join(candidate, 'db_storage', 'session.db'))
    )
  }

  private static compareAccountDirs(a: string, b: string): number {
    const aHasSession = Wcdb4Client.hasSessionDb(a)
    const bHasSession = Wcdb4Client.hasSessionDb(b)
    if (aHasSession !== bHasSession) return aHasSession ? -1 : 1
    try {
      return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs
    } catch {
      return 0
    }
  }

  private static cleanAccountDirName(dirName: string): string {
    const trimmed = dirName.trim()
    if (!trimmed) return trimmed

    if (trimmed.toLowerCase().startsWith('wxid_')) {
      const match = trimmed.match(/^(wxid_[^_]+)/i)
      if (match) return match[1]
      return trimmed
    }

    const suffixMatch = trimmed.match(/^(.+)_([a-zA-Z0-9]{4})$/)
    return suffixMatch ? suffixMatch[1] : trimmed
  }

  open(): void {
    this.closing = false
    this.loadNativeLibrary()
    this.ensureNativeInitialized()
    if (!this.wcdbOpenAccount) {
      throw new Error('WCDB 4.0 native 接口未就绪')
    }

    let openResult = -1
    const handleOut: WcdbHandleOut = [0]
    openResult = this.wcdbOpenAccount(this.sessionDbPath, this.key, handleOut)

    if (openResult !== 0 || handleOut[0] <= 0) {
      // message 只放分类文案；路径与 wxid 不进 message，原生码在 nativeCode 字段上。
      if (isWcdbDebugEnabled()) {
        console.warn(
          `[WCDB4] wcdb_open_account rc=${openResult}; sessionDb=${this.sessionDbPath}; accountRoot=${this.accountRoot}; wxid=${this.wxid}; keyLength=${this.key.length}`
        )
      }
      throw new NativeDbInitError(
        describeDbOpenFailure(openResult, this.sessionDbPath),
        openResult,
        'wcdb_open_account'
      )
    }

    this.handle = handleOut[0]
    this.registerActiveClient()
    if (this.wcdbSetMyWxid) {
      try {
        this.wcdbSetMyWxid(this.handle, this.wxid)
      } catch {
        // Optional helper. Failure does not block message reads.
      }
    }
  }

  async openAsync(): Promise<void> {
    this.closing = false
    this.loadNativeLibrary()
    this.ensureNativeInitialized()
    if (!this.wcdbOpenAccountAsync) {
      throw new Error('WCDB 4.0 native open async interface unavailable')
    }

    const handleOut: WcdbHandleOut = [0]
    const openResult = await this.callAsyncCode(
      this.wcdbOpenAccountAsync,
      this.sessionDbPath,
      this.key,
      handleOut
    )
    if (openResult !== 0 || handleOut[0] <= 0) {
      if (isWcdbDebugEnabled()) {
        console.warn(
          `[WCDB4] wcdb_open_account(async) rc=${openResult}; sessionDb=${this.sessionDbPath}; accountRoot=${this.accountRoot}; wxid=${this.wxid}; keyLength=${this.key.length}`
        )
      }
      throw new NativeDbInitError(
        describeDbOpenFailure(openResult, this.sessionDbPath),
        openResult,
        'wcdb_open_account_async'
      )
    }
    this.handle = handleOut[0]
    this.registerActiveClient()
    if (this.wcdbSetMyWxid) {
      try {
        await this.callAsyncCode(
          this.wcdbSetMyWxid as unknown as KoffiAsyncFunction,
          this.handle,
          this.wxid
        )
      } catch {
        // Optional helper. Failure does not block message reads.
      }
    }
  }

  static getActiveClientCount(): number {
    return activeWcdbClients.size
  }

  static resetRuntimeStateForTesting(): void {
    activeWcdbClients.clear()
    drainingWcdbClients.clear()
    nativeMonitorOwner = null
    lastWcdbShutdownFn = null
    wcdbRuntimeDirty = false
    wcdbNeedsReinit = false
  }

  // 进程退出兜底：排空所有残留活跃连接并确保进程级 wcdb_shutdown 执行一次。
  static async shutdownNativeRuntimeAsync(timeoutMs = 8_000): Promise<boolean> {
    const remaining = Array.from(activeWcdbClients)
    let allDrained = true
    if (remaining.length > 0) {
      const results = await Promise.allSettled(
        remaining.map((client) => client.closeAsync(timeoutMs, { shutdownNative: false }))
      )
      for (const result of results) {
        if (result.status !== 'fulfilled' || !result.value) allDrained = false
      }
    }
    if (drainingWcdbClients.size > 0) {
      const draining = Array.from(drainingWcdbClients)
      const results = await Promise.allSettled(
        draining.map((client) => client.waitForNativeCalls(timeoutMs))
      )
      for (const result of results) {
        if (result.status !== 'fulfilled' || !result.value) allDrained = false
      }
    }
    if (
      allDrained &&
      wcdbRuntimeDirty &&
      activeWcdbClients.size === 0 &&
      drainingWcdbClients.size === 0 &&
      lastWcdbShutdownFn
    ) {
      try {
        lastWcdbShutdownFn()
        wcdbNeedsReinit = true
        wcdbRuntimeDirty = false
      } catch {
        // 退出阶段尽力释放原生运行时。
      }
    }
    return allDrained
  }

  private registerActiveClient(): void {
    activeWcdbClients.add(this)
    wcdbRuntimeDirty = true
    if (this.wcdbShutdown) lastWcdbShutdownFn = this.wcdbShutdown
  }

  close(options?: Wcdb4CloseOptions): void {
    this.closing = true
    this.stopMonitor()
    const allowShutdown = options?.shutdownNative !== false
    const canShutdownNative = allowShutdown && this.nativeCallsInFlight.size === 0
    if (allowShutdown && !canShutdownNative) {
      console.warn(
        `[WCDB4] skip synchronous native shutdown; ${this.nativeCallsInFlight.size} async call(s) still running`
      )
    }
    this.finishClose(canShutdownNative)
  }

  async closeAsync(timeoutMs = 8_000, options?: Wcdb4CloseOptions): Promise<boolean> {
    this.closing = true
    const allowShutdown = options?.shutdownNative !== false
    drainingWcdbClients.add(this)
    let drained = false
    try {
      this.stopMonitorTransport()
      drained = await this.waitForNativeCalls(timeoutMs)
      this.stopNativeMonitor()
      if (allowShutdown && !drained) {
        console.warn(
          `[WCDB4] native calls did not drain within ${timeoutMs}ms; skip wcdb_shutdown during app quit`
        )
      }
    } finally {
      drainingWcdbClients.delete(this)
    }
    this.finishClose(allowShutdown && drained)
    return drained
  }

  private ensureNativeInitialized(): void {
    if (!wcdbNeedsReinit || !this.wcdbInit) return
    try {
      const initResult = this.wcdbInit()
      if (initResult !== 0) {
        console.warn(`[WCDB4] wcdb_init(reinit) 返回 ${initResult}，继续尝试 wcdb_open_account`)
      }
    } catch {
      // Best-effort re-init; open will surface any hard native failure.
    } finally {
      wcdbNeedsReinit = false
    }
  }

  private finishClose(shutdownNative: boolean): void {
    activeWcdbClients.delete(this)
    if (this.wcdbShutdown) lastWcdbShutdownFn = this.wcdbShutdown
    const hasPeerClients = activeWcdbClients.size > 0 || drainingWcdbClients.size > 0
    if (shutdownNative && !hasPeerClients && this.handle !== null && this.wcdbShutdown) {
      try {
        this.wcdbShutdown()
        wcdbNeedsReinit = true
        wcdbRuntimeDirty = false
      } catch {
        // Shutdown is best-effort after all tracked native calls have completed.
      }
    }
    this.handle = null
    this.cachedSessions = null
    this.cachedChatTables = null
    this.sessionsInFlight = null
    this.sessionDisplayNamesInFlight = null
    this.sessionDisplayNamesHydrated = false
    this.sessionStatusesInFlight = null
    this.sessionStatusesUpdatedAt = 0
    this.displayNameCache.clear()
    this.enterpriseGroupNameMisses?.clear()
    this.contactIdentityCache?.clear()
    this.avatarCache.clear()
    this.sessionStatusCache.clear()
    this.groupNicknameCache.clear()
    this.messageStoreCache?.clear()
    this.senderTableNameCache?.clear()
    this.messageStoreQueryMetaCache?.clear()
  }

  private waitForNativeCalls(timeoutMs: number): Promise<boolean> {
    const pending = Array.from(this.nativeCallsInFlight)
    if (pending.length === 0) return Promise.resolve(true)

    return new Promise<boolean>((resolve) => {
      let settled = false
      const finish = (drained: boolean): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(drained)
      }
      const timer = setTimeout(() => finish(false), timeoutMs)
      void Promise.allSettled(pending).then(() => {
        // Koffi promise resolution can resume higher-level async cleanup (for example,
        // closing a message cursor) in the same event-loop turn. Give those continuations
        // one full turn before shutting down the process-wide WCDB runtime.
        setImmediate(() => finish(this.nativeCallsInFlight.size === 0))
      })
    })
  }

  async startMonitor(callback: (event: Wcdb4MonitorEvent) => void): Promise<boolean> {
    if (this.closing || !this.wcdbStartMonitorPipe || !this.wcdbGetMonitorPipeName || !this.koffi) {
      return false
    }

    this.stopMonitor()
    this.monitorCallback = callback

    try {
      const startResult = await this.callAsyncCode(
        this.wcdbStartMonitorPipe as unknown as KoffiAsyncFunction
      )
      if (startResult !== 0) {
        this.monitorCallback = null
        console.warn(
          isWcdbDebugEnabled()
            ? `[WCDB4] wcdb_start_monitor_pipe rc=${startResult}`
            : '[WCDB4] 消息监听启动失败，将退回轮询'
        )
        return false
      }
      this.monitorStarted = true
      setNativeMonitorOwner(this)
      if (this.closing) {
        this.stopMonitor()
        return false
      }

      const outName: WcdbVoidOut = [null]
      const nameResult = await this.callAsyncCode(
        this.wcdbGetMonitorPipeName as unknown as KoffiAsyncFunction,
        outName
      )
      if (nameResult !== 0 || !outName[0]) {
        console.warn(
          isWcdbDebugEnabled()
            ? `[WCDB4] wcdb_get_monitor_pipe_name rc=${nameResult}`
            : '[WCDB4] 消息监听通道不可用，将退回轮询'
        )
        this.stopMonitor()
        return false
      }

      try {
        this.monitorPipePath = this.koffi.decode(outName[0], 'char', -1).trim()
      } finally {
        this.wcdbFreeString?.(outName[0])
      }

      if (!this.monitorPipePath) {
        this.stopMonitor()
        return false
      }

      this.connectMonitorPipe()
      return true
    } catch (error) {
      console.warn('[WCDB4] 启动数据库监听失败:', error)
      this.stopMonitor()
      return false
    }
  }

  stopMonitor(): void {
    this.stopMonitorTransport()
    this.stopNativeMonitor()
  }

  private stopMonitorTransport(): void {
    this.monitorCallback = null

    if (this.monitorConnectTimer) {
      clearTimeout(this.monitorConnectTimer)
      this.monitorConnectTimer = null
    }
    if (this.monitorReconnectTimer) {
      clearTimeout(this.monitorReconnectTimer)
      this.monitorReconnectTimer = null
    }
    if (this.monitorPipeClient) {
      this.monitorPipeClient.destroy()
      this.monitorPipeClient = null
    }
  }

  private stopNativeMonitor(): void {
    const ownsNativeMonitor = !nativeMonitorOwner || nativeMonitorOwner === this
    if (this.monitorStarted && ownsNativeMonitor && this.wcdbStopMonitorPipe) {
      try {
        this.wcdbStopMonitorPipe()
      } catch {
        // Native monitor cleanup is best-effort during reconnect or shutdown.
      }
    }
    if (nativeMonitorOwner === this) {
      nativeMonitorOwner = null
    }

    this.monitorStarted = false
    this.monitorPipePath = ''
  }

  private connectMonitorPipe(): void {
    if (!this.monitorCallback || !this.monitorPipePath || this.monitorConnectTimer) return

    this.monitorConnectTimer = setTimeout(() => {
      this.monitorConnectTimer = null
      if (!this.monitorCallback || !this.monitorPipePath || this.monitorPipeClient) return

      const socket = createConnection(this.monitorPipePath)
      this.monitorPipeClient = socket
      let buffer = ''

      socket.on('data', (data) => {
        const normalizedChunk = data
          .toString('utf8')
          .split('\0')
          .join('\n')
          .replace(/}\s*{/g, '}\n{')
        buffer += normalizedChunk

        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() || ''
        for (const line of lines) this.emitMonitorPayload(line)

        const tail = buffer.trim()
        if (tail.startsWith('{') && tail.endsWith('}')) {
          try {
            JSON.parse(tail)
            this.emitMonitorPayload(tail)
            buffer = ''
          } catch {
            // Keep the partial payload until the next socket chunk arrives.
          }
        }
      })

      socket.on('error', (error) => {
        console.warn('[WCDB4] 数据库监听管道异常:', error.message)
      })

      socket.on('close', () => {
        if (this.monitorPipeClient === socket) this.monitorPipeClient = null
        this.scheduleMonitorReconnect()
      })
    }, 100)
  }

  private emitMonitorPayload(rawPayload: string): void {
    const payload = rawPayload.trim()
    if (!payload || !this.monitorCallback) return
    this.monitorCallback(parseMonitorEvent(payload))
  }

  private scheduleMonitorReconnect(): void {
    if (this.monitorReconnectTimer || !this.monitorCallback || !this.monitorPipePath) return
    this.monitorReconnectTimer = setTimeout(() => {
      this.monitorReconnectTimer = null
      this.connectMonitorPipe()
    }, 3000)
  }

  getSessions(): Wcdb4Session[] {
    if (this.cachedSessions) return this.cachedSessions
    if (!this.wcdbGetSessions) return []

    const rows = this.readSessionRows()
    const sessions = (Array.isArray(rows) ? rows : [])
      .map((row) => this.normalizeSession(row))
      .filter((session) => session.username)

    this.cachedSessions = sessions.map((session) => ({
      ...session,
      nickname: this.resolveSessionNickname(session)
    }))
    this.sessionDisplayNamesHydrated = false

    return this.cachedSessions
  }

  getContactIdentity(username: string): Wcdb4ContactIdentity | undefined {
    return this.contactIdentityCache.get(username)
  }

  async hydrateContactIdentitiesAsync(usernames: string[]): Promise<void> {
    if (!this.wcdbExecQuery || usernames.length === 0) return
    const missing = this.uniq(usernames).filter(
      (username) => !this.contactIdentityCache.has(username)
    )
    if (missing.length === 0) return
    const inList = missing.map((username) => `'${username.replace(/'/g, "''")}'`).join(',')
    try {
      const rows = await this.callJsonAsync<Record<string, unknown>[]>(
        this.wcdbExecQuery as unknown as KoffiAsyncFunction,
        'contact',
        '',
        `SELECT * FROM contact WHERE username IN (${inList})`
      )
      for (const identity of this.contactIdentitiesFromRows(rows)) {
        this.contactIdentityCache.set(identity.username, identity)
      }
    } catch {
      // Older native builds may not expose the contact table.
    }
  }

  async getSessionsAsync(options: Wcdb4SessionQueryOptions = {}): Promise<Wcdb4Session[]> {
    const hydrateDisplayNames = options.hydrateDisplayNames !== false
    if (this.cachedSessions) {
      if (hydrateDisplayNames) await this.ensureSessionDisplayNamesAsync()
      if (options.hydrateStatuses) await this.refreshSessionStatusesAsync()
      return this.cachedSessions
    }
    if (this.sessionsInFlight) {
      await this.sessionsInFlight
      if (hydrateDisplayNames) await this.ensureSessionDisplayNamesAsync()
      if (options.hydrateStatuses) await this.refreshSessionStatusesAsync()
      return this.cachedSessions || []
    }
    if (!this.wcdbGetSessions) return []

    const generation = this.sessionCacheGeneration
    const request = (async (): Promise<Wcdb4Session[]> => {
      const rows = await this.callJsonAsync<Record<string, unknown>[]>(
        this.wcdbGetSessions as unknown as KoffiAsyncFunction
      )
      const sessions = (Array.isArray(rows) ? rows : [])
        .map((row) => this.normalizeSession(row))
        .filter((session) => session.username)
      if (generation === this.sessionCacheGeneration) this.cachedSessions = sessions
      return sessions
    })()
    this.sessionsInFlight = request
    try {
      await request
    } finally {
      if (this.sessionsInFlight === request) this.sessionsInFlight = null
    }
    if (hydrateDisplayNames) await this.ensureSessionDisplayNamesAsync()
    if (options.hydrateStatuses) await this.refreshSessionStatusesAsync()
    return this.cachedSessions || []
  }

  private async refreshSessionStatusesAsync(): Promise<void> {
    if (Date.now() - this.sessionStatusesUpdatedAt < 5 * 60 * 1000) return
    if (this.sessionStatusesInFlight) {
      await this.sessionStatusesInFlight
      return
    }
    const sessions = this.cachedSessions
    if (!sessions?.length || !this.wcdbGetContactStatus) return
    const groupUsernames = sessions
      .map((session) => session.username)
      .filter((username) => username.endsWith('@chatroom'))
    if (!groupUsernames.length) {
      this.sessionStatusesUpdatedAt = Date.now()
      return
    }
    const request = (async (): Promise<void> => {
      try {
        const map = await this.callJsonAsync<
          Record<string, { isFolded?: boolean; isMuted?: boolean }>
        >(
          this.wcdbGetContactStatus as unknown as KoffiAsyncFunction,
          JSON.stringify(groupUsernames)
        )
        for (const username of groupUsernames) {
          const status = map?.[username]
          this.sessionStatusCache.set(username, {
            isFolded: Boolean(status?.isFolded),
            isMuted: Boolean(status?.isMuted)
          })
        }
        if (this.cachedSessions) {
          this.cachedSessions = this.cachedSessions.map((session) => {
            const status = this.sessionStatusCache.get(session.username)
            return status ? { ...session, ...status } : session
          })
        }
        this.sessionStatusesUpdatedAt = Date.now()
      } catch (error) {
        console.warn('[WCDB4] session status lookup failed:', error)
      }
    })()
    this.sessionStatusesInFlight = request
    try {
      await request
    } finally {
      if (this.sessionStatusesInFlight === request) this.sessionStatusesInFlight = null
    }
  }

  invalidateSessionCache(): void {
    this.sessionCacheGeneration += 1
    this.cachedSessions = null
    this.cachedChatTables = null
    this.sessionsInFlight = null
    // Session rows can change their folded/muted flags independently of the
    // contact list. Invalidate the status snapshot together with sessions so
    // the next hydrated contact load reads the current WeChat state.
    this.sessionStatusCache.clear()
    this.sessionStatusesUpdatedAt = 0
    this.sessionDisplayNamesHydrated = false
    this.contactIdentityCache?.clear()
    this.messageStoreCache?.clear()
  }

  invalidateAvatarCache(usernames?: string[]): void {
    if (!usernames) {
      this.avatarCache.clear()
      return
    }
    for (const username of this.uniq(usernames)) this.avatarCache.delete(username)
  }

  /** 清理群备注缓存，不影响会话缓存。 */
  invalidateGroupNicknameCache(): void {
    this.groupNicknameCache.clear()
  }

  getChatTables(): { name: string; db_number: string }[] {
    if (this.cachedChatTables) return this.cachedChatTables
    const sessions =
      this.cachedSessions ||
      this.readSessionRows()
        .map((row) => this.normalizeSession(row))
        .filter((session) => session.username)
    this.cachedChatTables = sessions.map((session) => ({
      name: `Chat_${this.md5(session.username)}`,
      db_number: session.username
    }))
    return this.cachedChatTables
  }

  getMessages(
    username: string,
    startTime?: number,
    endTime?: number,
    options: Wcdb4MessageQueryOptions = {}
  ): Wcdb4Message[] {
    const startedAt = Date.now()
    const maxRows = this.normalizeMessageLimit(options.limit)
    console.log(
      `[WCDB4] getMessages begin username=${username} start=${startTime || 0} end=${endTime || 0} limit=${maxRows || 0}`
    )
    const canScanMessageTables = Boolean(this.wcdbGetMessageTableStats && this.wcdbExecQuery)
    const preferTableScan =
      canScanMessageTables && (Boolean(endTime) || maxRows !== undefined || Boolean(startTime))
    if (preferTableScan) {
      const tableRows = this.getMessagesByTableScan(username, startTime, endTime, maxRows)
      const recoveredMessages = this.recallJournalEnabled
        ? this.readRecallJournal(username, startTime, endTime)
        : []
      const mergedMessages = this.mergeMessageRows(tableRows, recoveredMessages, maxRows)
      if (mergedMessages.length > 0 || Boolean(endTime)) {
        console.log(
          `[WCDB4] getMessages table scan ok username=${username} rows=${mergedMessages.length} recovered=${recoveredMessages.length} cost=${Date.now() - startedAt}ms`
        )
        return mergedMessages
      }
    }
    try {
      const cursorMessages = this.getMessagesByCursor(username, startTime, endTime, maxRows)
      if (cursorMessages && cursorMessages.length > 0) {
        const tableMessages =
          !preferTableScan && maxRows !== undefined && this.wcdbExecQuery
            ? this.getMessagesByTableScan(username, startTime, endTime, maxRows)
            : []
        /*
         * 老 recall journal 的合并必须跟开关联动：无条件合并会让「关掉防撤回」失效。
         */
        const recoveredMessages = this.recallJournalEnabled
          ? this.readRecallJournal(username, startTime, endTime)
          : []
        const mergedMessages = this.mergeMessageRows(
          this.mergeMessageRows(cursorMessages, tableMessages),
          recoveredMessages,
          maxRows
        )
        console.log(
          `[WCDB4] getMessages cursor ok username=${username} rows=${mergedMessages.length} recovered=${recoveredMessages.length} cost=${Date.now() - startedAt}ms`
        )
        return mergedMessages
      }
    } catch (error) {
      console.warn(`[WCDB4] cursor messages failed username=${username}:`, error)
    }

    if (maxRows) {
      const tableRows = this.getMessagesByTableScan(username, startTime, endTime, maxRows)
      if (tableRows.length > 0) {
        console.log(
          `[WCDB4] getMessages table scan ok username=${username} rows=${tableRows.length} cost=${Date.now() - startedAt}ms`
        )
        return tableRows
      }
    }

    if (!this.wcdbGetMessages) return []

    const allRows: Record<string, unknown>[] = []
    const limit = 1000
    let offset = 0

    while (true) {
      let rows: Record<string, unknown>[]
      try {
        rows = this.callJson<Record<string, unknown>[]>((handle, outJson) =>
          this.wcdbGetMessages!(handle, username, limit, offset, outJson)
        )
      } catch (error) {
        console.warn(`[WCDB4] get_messages failed username=${username} offset=${offset}:`, error)
        break
      }
      const batch = Array.isArray(rows) ? rows : []
      allRows.push(...batch)
      if (batch.length < limit) break
      if (maxRows && allRows.length >= maxRows) break
      offset += limit
    }

    if (allRows.length === 0) {
      const tableRows = this.getMessagesByTableScan(username, startTime, endTime, maxRows)
      if (tableRows.length > 0) {
        console.log(
          `[WCDB4] getMessages table scan ok username=${username} rows=${tableRows.length} cost=${Date.now() - startedAt}ms`
        )
        return tableRows
      }
    }

    const messages = this.finalizeMessages(username, allRows, startTime, endTime, maxRows)
    console.log(
      `[WCDB4] getMessages direct ok username=${username} rows=${messages.length} cost=${Date.now() - startedAt}ms`
    )
    return messages
  }

  async getMessagesAsync(
    username: string,
    startTime?: number,
    endTime?: number,
    options: Wcdb4MessageQueryOptions = {},
    requestId = 'NO-REQUEST'
  ): Promise<Wcdb4Message[]> {
    const startedAt = Date.now()
    const maxRows = this.normalizeMessageLimit(options.limit)
    wcdbDebugLog(
      `[${requestId}] WCDB getMessagesAsync start username=${username} maxRows=${maxRows || 0} start=${startTime || 0} end=${endTime || 0}`
    )
    if (endTime && (!this.wcdbGetMessageTableStats || !this.wcdbExecQuery)) {
      throw new Error('当前数据服务无法检查历史消息分片，请更新应用或核对微信数据版本')
    }

    if (
      username.endsWith('@chatroom') &&
      this.wcdbGetGroupNicknames &&
      this.isNativeHandleOpen() &&
      !this.groupNicknameCache.has(username)
    ) {
      await this.getGroupNicknamesAsync(username).catch(() => undefined)
    }

    // 有界或限条查询优先直走索引感知分片 SQL，避免原生 cursor 固定多列排序触发全表扫描。
    const canScanMessageTables = Boolean(this.wcdbGetMessageTableStats && this.wcdbExecQuery)
    const preferTableScan =
      canScanMessageTables && (Boolean(endTime) || maxRows !== undefined || Boolean(startTime))
    let cursorMessages: Wcdb4Message[] = []
    let tableMessages: Wcdb4Message[] = []
    let tableScanExecuted = false

    if (preferTableScan) {
      tableScanExecuted = true
      try {
        tableMessages = await this.getMessagesByTableScanAsync(
          username,
          startTime,
          endTime,
          maxRows,
          requestId
        )
      } catch (error) {
        if (endTime) throw error
        console.warn(`[WCDB4] async table scan failed, fallback to cursor username=${username}:`, error)
        tableScanExecuted = false
      }
    }

    if (!tableScanExecuted) {
      try {
        cursorMessages = await this.getMessagesByCursorAsync(
          username,
          startTime,
          endTime,
          maxRows,
          requestId
        )
      } catch (error) {
        console.warn(`[WCDB4] async cursor messages failed username=${username}:`, error)
      }
      if (cursorMessages.length === 0 && canScanMessageTables) {
        tableScanExecuted = true
        tableMessages = await this.getMessagesByTableScanAsync(
          username,
          startTime,
          endTime,
          maxRows,
          requestId
        )
      }
    }
    wcdbDebugLog(
      `[${requestId}] WCDB message source decision tableScanExecuted=${tableScanExecuted} cursorRows=${cursorMessages.length} tableRows=${tableMessages.length}`
    )
    const mergeStartedAt = Date.now()
    const recoveredMessages = this.recallJournalEnabled
      ? await this.readRecallJournalAsync(username, startTime, endTime)
      : []
    const messages = this.mergeMessageRows(
      this.mergeMessageRows(cursorMessages, tableMessages),
      recoveredMessages,
      maxRows
    )
    wcdbDebugLog(
      `[${requestId}] WCDB mergeMessageRows cost=${Date.now() - mergeStartedAt}ms finalRows=${messages.length}`
    )
    wcdbDebugLog(
      `[${requestId}] WCDB getMessagesAsync end username=${username} rows=${messages.length} cursor=${cursorMessages.length} tables=${tableMessages.length} totalCost=${Date.now() - startedAt}ms`
    )
    return messages
  }

  async countVoiceMessagesAsync(
    md5OrUsername: string,
    startTime?: number,
    endTime?: number
  ): Promise<number | null> {
    if (!this.wcdbGetMessageTableStats || !this.wcdbExecQuery) return null
    // 与图片计数同因的修正：同一个 md5/username 混淆在这里也存在，
    // 而且它更隐蔽 —— 匹配不到表时循环不执行，函数会**返回 0 而不是报错**。
    const username = this.resolveMessageUsername(md5OrUsername)
    if (!username) return null

    let tables: Wcdb4MessageStore[]
    try {
      tables = await this.listMessageStoresAsync(username)
    } catch (error) {
      console.warn(`[WCDB4] voice count table stats failed username=${username}:`, error)
      return null
    }

    const begin = this.normalizeTimestamp(startTime || 0)
    const end = this.normalizeTimestamp(endTime || 0)
    const where = [
      '(("local_type" & 65535) = 34)',
      begin > 0 ? `"create_time" >= ${begin}` : '',
      end > 0 ? `"create_time" <= ${end}` : ''
    ].filter(Boolean)

    let total = 0
    for (const table of tables) {
      try {
        const rows = await this.callJsonAsync<Record<string, unknown>[]>(
          this.wcdbExecQuery as unknown as KoffiAsyncFunction,
          'message',
          table.dbPath,
          `SELECT COUNT(*) AS "voice_count" FROM ${this.quoteSqlIdentifier(table.tableName)} WHERE ${where.join(' AND ')}`
        )
        const value = Number(this.pickValue(rows[0] || {}, ['voice_count', 'count', 'COUNT(*)']))
        if (Number.isFinite(value)) total += value
      } catch (error) {
        console.warn(
          `[WCDB4] voice count failed username=${username} db=${table.dbPath} table=${table.tableName}:`,
          error
        )
        return null
      }
    }
    return total
  }

  /**
   * 消息类型列的可能名字（按顺序探测，命中即用）。
   *
   * 为什么不能直接硬编码 `"local_type"`：`pickValue(row, [...别名])` 那套别名列表只作用于
   * **已经读出来的行**；一旦把列名写进 WHERE，列名不同的库会当场抛错，再被 catch 吞成
   * `null` —— 表现就是"检测到 0 张图片"。所以必须先探测真实列名。
   */
  private readonly messageTypeColumnCandidates = [
    'local_type',
    'localType',
    'msg_type',
    'msgType',
    'message_type',
    'messageType',
    'type',
    'WCDB_CT_local_type'
  ]

  /** 每个消息分片的真实类型列名；探测一次即缓存，避免每个会话都跑一次 PRAGMA。 */
  private readonly messageTypeColumnCache = new Map<string, string | null>()

  private resolveMessageTypeColumn(store: Wcdb4MessageStore): string | null {
    const cacheKey = `${store.dbPath}\u0000${store.tableName}`
    const cached = this.messageTypeColumnCache.get(cacheKey)
    if (cached !== undefined) return cached
    let resolved: string | null = null
    try {
      const columns = this.readMessageColumns(store).map((column) => column.name)
      for (const candidate of this.messageTypeColumnCandidates) {
        const hit = columns.find((name) => name.toLowerCase() === candidate.toLowerCase())
        if (hit) {
          resolved = hit
          break
        }
      }
    } catch {
      resolved = null
    }
    this.messageTypeColumnCache.set(cacheKey, resolved)
    return resolved
  }

  /**
   * 把「会话 md5」解析成原生接口真正需要的 username。
   *
   * `contact.md5` 是 `md5(wxid)` 的**哈希**（见 chat-service 的 `dbRef.md5(user.m_nsUsrName)`），
   * 而 `wcdbGetMessageTableStats` / `wcdbGetMessages` 这些原生接口要的是**原始 username**。
   * 直接把 md5 当 username 传，原生侧匹配不到任何表 —— 表现为"未找到该会话的消息表"，
   * 而按表统计的计数会静默变成 0。
   *
   * 既有读消息路径一直做了这层转换（`listSourceMessages` 里的 `getUsernameByMd5`），
   * **统计/水位路径漏了**，所以这里统一补上。
   *
   * 解析不到时原样返回：调用方本来就传 username 的路径仍然可用。
   */
  private resolveMessageUsername(md5OrUsername: string): string {
    const value = String(md5OrUsername || '').trim()
    if (!value) return value
    const bySession = this.getUsernameByMd5(value)
    if (bySession) return bySession
    // 有些群只以 `Chat_<md5>` 表存在、不在 session 列表里；退回按聊天表映射解析
    // （与 wechat-db 的 `chatMd5ToUsername` 同一套依据）。
    try {
      const byChatTable = this.getChatTables().find((table) => table.name === `Chat_${value}`)
      if (byChatTable?.db_number) return byChatTable.db_number
    } catch {
      // 映射不可用时退回原值。
    }
    return value
  }

  /**
   * 归一化图片消息的时间范围参数。
   *
   * 同时接受旧的裸 `sinceMs` 与新的 `{ sinceMs, beforeMs }`：
   * 前者有若干既有调用点（统计卡片、增量水位），不该为了新功能去改它们；
   * 后者是 recent-first 分段计划要的半开区间。
   */
  private normalizeImageRange(
    input?: number | { sinceMs?: number; beforeMs?: number }
  ): { sinceMs?: number; beforeMs?: number } {
    if (typeof input === 'number') {
      return Number.isFinite(input) && input > 0 ? { sinceMs: input } : {}
    }
    if (!input) return {}
    const range: { sinceMs?: number; beforeMs?: number } = {}
    if (typeof input.sinceMs === 'number' && Number.isFinite(input.sinceMs) && input.sinceMs > 0) {
      range.sinceMs = input.sinceMs
    }
    if (
      typeof input.beforeMs === 'number' &&
      Number.isFinite(input.beforeMs) &&
      input.beforeMs > 0
    ) {
      range.beforeMs = input.beforeMs
    }
    return range
  }

  /**
   * 图片消息的 WHERE 片段；`[sinceMs, beforeMs)` 半开区间。
   *
   * 边界换算**只走** `imageTextWindowToSeconds`：COUNT 与列表两条路径必须用
   * 同一份换算，否则"统计说有 3 张、列表却返回 2 张"，而调用方会据此把一段
   * 标成"已覆盖"。
   */
  private imageMessageWhere(
    column: string,
    input?: number | { sinceMs?: number; beforeMs?: number }
  ): string {
    const clauses = [`(${this.quoteSqlIdentifier(column)} & 65535) = 3`]
    // 微信的 create_time 是**秒**，`[sinceMs, beforeMs)` 转成秒闭区间
    // `[sinceSec, beforeSecInclusive]`；两端同一套下取整，保证不重不漏。
    const { sinceSec, beforeSecInclusive } = imageTextWindowToSeconds(
      this.normalizeImageRange(input)
    )
    if (sinceSec !== null) clauses.push(`"create_time" >= ${sinceSec}`)
    if (beforeSecInclusive !== null) clauses.push(`"create_time" <= ${beforeSecInclusive}`)
    return clauses.join(' AND ')
  }

  /**
   * 统计图片消息条数。
   *
   * 与 `countVoiceMessagesAsync` 同构：纯 SQL COUNT，**不解密任何图片** ——
   * 这是「点击索引前先告诉用户有多少张图片」能足够快的前提。
   *
   * 与语音版本的关键差别：这里**必须区分「0 张」与「统计失败」**。
   * `count: null` 表示没数成，调用方绝不能把它当成 0。
   */
  async countImageMessagesAsync(
    md5OrUsername: string,
    input?: number | { sinceMs?: number; beforeMs?: number }
  ): Promise<ImageMessageCountProbe> {
    if (!this.wcdbGetMessageTableStats || !this.wcdbExecQuery) {
      return { count: null, typeColumn: null, error: '当前数据服务不支持消息表统计' }
    }
    const username = this.resolveMessageUsername(md5OrUsername)
    if (!username) {
      return { count: null, typeColumn: null, error: '无法解析该会话的标识' }
    }

    let tables: Wcdb4MessageStore[]
    try {
      tables = await this.listMessageStoresAsync(username)
    } catch {
      return { count: null, typeColumn: null, error: '读取消息分片失败' }
    }
    if (!tables.length) {
      return { count: null, typeColumn: null, error: '未找到该会话的消息表' }
    }

    let total = 0
    let typeColumn: string | null = null
    for (const table of tables) {
      const column = this.resolveMessageTypeColumn(table)
      if (!column) {
        return { count: null, typeColumn: null, error: '消息表缺少可识别的消息类型列' }
      }
      if (!typeColumn) typeColumn = column
      try {
        const rows = await this.callJsonAsync<Record<string, unknown>[]>(
          this.wcdbExecQuery as unknown as KoffiAsyncFunction,
          'message',
          table.dbPath,
          `SELECT COUNT(*) AS "image_count" FROM ${this.quoteSqlIdentifier(table.tableName)} WHERE ${this.imageMessageWhere(column, input)}`
        )
        const value = Number(this.pickValue(rows[0] || {}, ['image_count', 'count', 'COUNT(*)']))
        if (Number.isFinite(value)) total += value
      } catch {
        return { count: null, typeColumn: null, error: '图片消息统计查询失败' }
      }
    }
    return { count: total, typeColumn }
  }

  /**
   * 图片消息的增量水位：`count` + `max(local_id)`。
   *
   * 为什么不能只靠 `countImageMessagesAsync`：
   * 图片总数相同**不代表**图片集合没变。撤回一张旧图 + 新增一张新图，count 不变，
   * 但新图的 `local_id` 更大。只看 count 会静默跳过该会话，新图片永远搜不到。
   *
   * `local_id` 是 WCDB 每张消息表内的插入序（自增），所以：
   * - 任何 append → `max_local_id` 严格变大；
   * - 「删旧 + 增新」且总数不变 → `max_local_id` 也变大，照样被发现；
   * - 只有「删掉非最大的那张且不新增」才不变，而此时集合缩小、无需重扫。
   *
   * 仍然是一条 SQL 聚合，**不解密任何图片**，成本与 count 同量级。
   */
  async imageConversationWatermarkAsync(
    md5OrUsername: string,
    input?: number | { sinceMs?: number; beforeMs?: number }
  ): Promise<{ count: number; maxLocalId: number } | null> {
    if (!this.wcdbGetMessageTableStats || !this.wcdbExecQuery) return null
    // 与计数同因：必须先把会话 md5 解析成原生接口要的 username，否则永远匹配不到消息表。
    const username = this.resolveMessageUsername(md5OrUsername)
    if (!username) return null

    let tables: Wcdb4MessageStore[]
    try {
      tables = await this.listMessageStoresAsync(username)
    } catch {
      return null
    }

    let count = 0
    let maxLocalId = 0
    for (const table of tables) {
      // 同样探测真实列名：硬编码列名会让水位查询静默失败，进而退化成"永远重扫"或"永远跳过"。
      const column = this.resolveMessageTypeColumn(table)
      if (!column) return null
      try {
        const rows = await this.callJsonAsync<Record<string, unknown>[]>(
          this.wcdbExecQuery as unknown as KoffiAsyncFunction,
          'message',
          table.dbPath,
          `SELECT COUNT(*) AS "image_count", MAX("local_id") AS "image_max_local_id" FROM ${this.quoteSqlIdentifier(table.tableName)} WHERE ${this.imageMessageWhere(column, input)}`
        )
        const row = rows[0] || {}
        const tableCount = Number(this.pickValue(row, ['image_count', 'count', 'COUNT(*)']))
        const tableMax = Number(
          this.pickValue(row, ['image_max_local_id', 'max_local_id', 'MAX("local_id")'])
        )
        if (Number.isFinite(tableCount)) count += tableCount
        if (Number.isFinite(tableMax) && tableMax > maxLocalId) maxLocalId = tableMax
      } catch (error) {
        console.warn(
          `[WCDB4] image watermark failed username=${username} db=${table.dbPath} table=${table.tableName}:`,
          error
        )
        return null
      }
    }
    return { count, maxLocalId }
  }

  private readSessionRows(): Record<string, unknown>[] {
    if (!this.wcdbGetSessions) return []
    const rows = this.callJson<Record<string, unknown>[]>((handle, outJson) =>
      this.wcdbGetSessions!(handle, outJson)
    )
    return Array.isArray(rows) ? rows : []
  }

  private getMessagesByTableScan(
    username: string,
    startTime?: number,
    endTime?: number,
    limit?: number
  ): Wcdb4Message[] {
    if (!this.wcdbExecQuery) return []

    let tables: Wcdb4MessageStore[] = []
    try {
      tables = this.listMessageStores(username)
    } catch (error) {
      console.warn(`[WCDB4] message table stats failed username=${username}:`, error)
      return []
    }

    const allRows: Record<string, unknown>[] = []
    const begin = this.normalizeTimestamp(startTime || 0)
    const end = this.normalizeTimestamp(endTime || 0)

    for (const table of tables) {
      try {
        const meta = this.isNativeHandleOpen()
          ? this.resolveMessageStoreQueryMeta(table)
          : { orderStrategy: 'none' as const, sortSeqUsesMillis: false }
        const sql = this.buildMessageTableScanSql(table, meta, begin, end, limit, 0, false)
        const rows = this.callJson<Record<string, unknown>[]>((handle, outJson) =>
          this.wcdbExecQuery!(handle, 'message', table.dbPath, sql, outJson)
        )
        if (Array.isArray(rows)) allRows.push(...rows)
      } catch (error) {
        console.warn(
          `[WCDB4] message table scan failed username=${username} db=${table.dbPath} table=${table.tableName}:`,
          error
        )
      }
    }

    return this.mergeMessageRows(
      this.finalizeMessages(username, allRows, startTime, endTime),
      [],
      limit
    )
  }

  /**
   * 只读**图片消息**，供图片文字索引使用。
   *
   * 为什么需要它：`getMessagesAsync` 会把整个会话的消息都读出来，
   * 一个 20 万条消息的会话要花十几秒（实测 `rawReadMs≈15s`），
   * 而图片索引只关心其中的图片 —— 那是错误的数据边界。
   *
   * 实现上刻意**复用 `finalizeMessages`**（即 `normalizeMessage` + 群昵称解析 + 排序），
   * 这样产出的 `Wcdb4Message` 与全量路径**逐字段同构**，`messageId` / `contentData`
   * 语义完全一致 —— 否则 artifact / binding / checkpoint 的键会全变。
   * 变化的只有"读哪些行"：靠 `imageMessageWhere` 在 SQL 层过滤。
   *
   * 这里仍是一次性读完该会话的图片（**未分页**）：行数由图片数量决定而不是消息数量，
   * 已经比全量小一到两个数量级。超过 `limit` 会被截断并告警，调用方应改成分页。
   */
  async listImageMessagesAsync(
    md5OrUsername: string,
    options: {
      sinceMs?: number
      /**
       * 开区间上界。recent-first 的分段窗口靠它把"最近 30 天"和"更早"切开，
       * 与 `sinceMs` 一起构成 `[sinceMs, beforeMs)`。
       */
      beforeMs?: number
      limit?: number
      /**
       * 行序。默认 `asc` 保持既有行为不变；recent-first 的窗口用 `desc`，
       * 让同一窗口内**新的图片先被处理**（用户先受益，且断点续跑更有意义）。
       */
      order?: 'asc' | 'desc'
      requestId?: string
    } = {}
  ): Promise<Wcdb4Message[]> {
    if (!this.wcdbExecQuery) return []
    const requestId = options.requestId ?? 'NO-REQUEST'
    const username = this.resolveMessageUsername(md5OrUsername)
    if (!username) return []

    const startedAt = Date.now()
    let tables: Wcdb4MessageStore[] = []
    try {
      tables = await this.listMessageStoresAsync(username)
    } catch (error) {
      console.warn('[WCDB4] image message table stats failed:', error)
      return []
    }
    if (!tables.length) return []

    const limit = Math.max(1, options.limit ?? 200_000)
    const allRows: Record<string, unknown>[] = []
    let successfulTables = 0
    for (const table of tables) {
      // 真实类型列名必须逐表探测：硬编码会让过滤静默失效，把全量消息当图片读回来。
      const column = this.resolveMessageTypeColumn(table)
      if (!column) continue
      try {
        const where = this.imageMessageWhere(column, options)
        // `local_id` 参与排序：`create_time` 同秒的消息需要一个稳定次序，
        // 否则多次读取的行序可能不同，调用方无法做稳定游标。
        const direction = options.order === 'desc' ? 'DESC' : 'ASC'
        const sql = `${this.messageTableSelect(table)} WHERE ${where} ORDER BY "create_time" ${direction}, "local_id" ${direction} LIMIT ${limit}`
        const queryStartedAt = Date.now()
        const rows = await this.callJsonAsync<Record<string, unknown>[]>(
          this.wcdbExecQuery as unknown as KoffiAsyncFunction,
          'message',
          table.dbPath,
          sql
        )
        successfulTables += 1
        if (Array.isArray(rows)) allRows.push(...rows)
        wcdbDebugLog(
          `[${requestId}] WCDB image messages table=${table.tableName} rows=${Array.isArray(rows) ? rows.length : 0} cost=${Date.now() - queryStartedAt}ms`
        )
      } catch (error) {
        console.warn(
          `[WCDB4] image message scan failed table=${table.tableName}:`,
          error
        )
      }
    }
    if (tables.length > 0 && successfulTables === 0) return []

    const messages = this.finalizeMessages(username, allRows)
    if (allRows.length >= limit) {
      // 不静默丢数据：截断会让该会话被标成"处理完了"，下一遍靠水位修正。
      console.warn(`[WCDB4] image message scan truncated rows=${allRows.length} limit=${limit}`)
    }
    wcdbDebugLog(
      `[${requestId}] WCDB image messages end rows=${messages.length} cost=${Date.now() - startedAt}ms`
    )
    return messages
  }

  private async getMessagesByTableScanAsync(
    username: string,
    startTime?: number,
    endTime?: number,
    limit?: number,
    requestId = 'NO-REQUEST'
  ): Promise<Wcdb4Message[]> {
    if (!this.wcdbExecQuery) throw new Error('当前 WCDB 数据服务不支持消息分片查询')

    const startedAt = Date.now()
    wcdbDebugLog(`[${requestId}] WCDB table scan start username=${username}`)
    let tables: Wcdb4MessageStore[] = []
    try {
      const statsStartedAt = Date.now()
      tables = await this.listMessageStoresAsync(username, true)
      wcdbDebugLog(
        `[${requestId}] WCDB get_message_table_stats end stores=${tables.length} cost=${Date.now() - statsStartedAt}ms`
      )
    } catch (error) {
      console.warn(`[WCDB4] async message table stats failed username=${username}:`, error)
      throw new Error(
        `无法读取历史消息分片信息：${error instanceof Error ? error.message : String(error)}`
      )
    }

    const begin = this.normalizeTimestamp(startTime || 0)
    const end = this.normalizeTimestamp(endTime || 0)
    const pageLimit = limit || 5000

    const allRows: Record<string, unknown>[] = []
    for (const table of tables) {
      let offset = 0
      try {
        const meta = this.isNativeHandleOpen()
          ? await this.resolveMessageStoreQueryMetaAsync(table)
          : { orderStrategy: 'none' as const, sortSeqUsesMillis: false }
        while (true) {
          const sql = this.buildMessageTableScanSql(table, meta, begin, end, limit, offset, true)
          const queryStartedAt = Date.now()
          const rows = await this.callJsonAsync<Record<string, unknown>[]>(
            this.wcdbExecQuery as unknown as KoffiAsyncFunction,
            'message',
            table.dbPath,
            sql
          )
          if (!Array.isArray(rows)) throw new Error('消息分片返回格式无效')
          wcdbDebugLog(
            `[${requestId}] WCDB exec_query table=${table.tableName} db=${table.dbPath} strategy=${meta.orderStrategy} rows=${rows.length} offset=${offset} cost=${Date.now() - queryStartedAt}ms`
          )
          allRows.push(...rows)
          if (limit || rows.length < pageLimit) break
          offset += pageLimit
        }
      } catch (error) {
        this.messageStoreCache?.delete(username)
        console.warn(
          `[WCDB4] async message table scan failed username=${username} db=${table.dbPath} table=${table.tableName}:`,
          error
        )
        // A partial history must not look like a successful complete range: callers
        // may persist a cursor after this request and permanently skip unread rows.
        throw new Error('历史消息分片读取失败，请检查数据目录或微信数据版本')
      }
    }

    const finalized = this.finalizeMessages(username, allRows, startTime, endTime)
    const result = this.mergeMessageRows(finalized, [], limit)
    wcdbDebugLog(
      `[${requestId}] WCDB table scan end rows=${result.length} cost=${Date.now() - startedAt}ms`
    )
    return result
  }

  /**
   * 列出账号目录下所有消息分片路径（message_<n>.db）。
   *
   * 供「微信消息插入开关」这类**按分片存放**的状态遍历使用。
   * 只认 message_<数字>.db，不包含 biz_message_* / media_*。
   */
  listMessageShardPaths(): string[] {
    const messageRoot = path.join(this.dbStoragePath, 'message')
    if (!fs.existsSync(messageRoot)) return []
    return fs
      .readdirSync(messageRoot)
      .filter((name) => /^message_\d+\.db$/.test(name))
      .sort()
      .map((name) => path.join(messageRoot, name))
  }

  /**
   * 读取某个消息分片上的「微信消息插入开关」。
   *
   * 开关按消息分片存放（native 侧的 _tm_config 表），所以调用方要先把分片路径定下来。
   * 返回形如 { recall_notice: boolean, group_exit_notice: boolean }。
   */
  getMsgInsertSwitches(dbPath: string): {
    success: boolean
    switches?: Record<string, boolean>
    error?: string
  } {
    if (!this.wcdbMsgInsertGetSwitches) {
      return { success: false, error: '当前 WCDB 服务不支持微信消息插入开关' }
    }
    try {
      const switches = this.callJson<Record<string, boolean>>((handle, outJson) =>
        this.wcdbMsgInsertGetSwitches!(handle, dbPath, outJson)
      )
      return { success: true, switches }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  /**
   * 设置某个消息分片上的「微信消息插入开关」。
   *
   * name 只接受 recall_notice / group_exit_notice（native 侧白名单）。
   * 写入走 native 单独维护的可写连接，只读查询链路不受影响。
   */
  setMsgInsertSwitch(
    dbPath: string,
    name: string,
    enabled: boolean
  ): { success: boolean; error?: string } {
    if (!this.wcdbMsgInsertSetSwitch) {
      return { success: false, error: '当前 WCDB 服务不支持微信消息插入开关' }
    }
    try {
      const handle = this.ensureHandle()
      const rc = this.wcdbMsgInsertSetSwitch(handle, dbPath, name, enabled ? 1 : 0)
      if (rc !== 0) return { success: false, error: `返回码 ${rc}` }
      return { success: true }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  /**
   * 读取「微信消息插入规则」的分片目录（只读）。
   *
   * 每个分片只跑一条 sqlite_master 查询，拿回来之后调用方可以在本地用
   * md5(roomId) 匹配出「每个会话落在哪些分片、规则齐不齐」。这样即使会话很多，
   * 判断全部会话的状态也只是一次目录读取，不需要按会话逐个查库。
   */
  listMsgInsertShardCatalog(): {
    success: boolean
    catalog?: {
      shardCount: number
      shards: Array<{
        shard: string
        dbPath: string
        configTable: boolean
        tables: string[]
        rules: Array<{ name: string; table: string }>
      }>
    }
    error?: string
  } {
    if (!this.wcdbExecQuery) {
      return { success: false, error: '当前 WCDB 服务不支持消息插入规则目录' }
    }
    try {
      // 专用 native 目录接口在部分 Windows 数据库上会终止进程，改走已有的只读 SQL 通道。
      const shards = this.listMessageShardPaths().map((dbPath) => {
        const rows = this.callJson<{ name: string; type: string; tbl_name: string }[]>(
          (handle, outJson) =>
            this.wcdbExecQuery!(
              handle,
              'message',
              dbPath,
              "SELECT name, type, tbl_name FROM sqlite_master WHERE type IN ('table', 'trigger')",
              outJson
            )
        )
        const tables = rows.filter((row) => row.type === 'table').map((row) => row.name)
        return {
          shard: path.basename(dbPath),
          dbPath,
          configTable: tables.includes('_tm_config'),
          tables,
          rules: rows
            .filter((row) => row.type === 'trigger')
            .map((row) => ({ name: row.name, table: row.tbl_name }))
        }
      })
      return { success: true, catalog: { shardCount: shards.length, shards } }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  /**
   * 老「防撤回保护」（recall journal）是否活动。只影响读取路径，默认 false。
   */
  private recallJournalEnabled = false

  setRecallJournalEnabled(enabled: boolean): void {
    this.recallJournalEnabled = enabled
  }

  installRecallJournal(usernames: string[]): { installed: number; failed: number } {
    const stores = new Map<string, Wcdb4MessageStore>()
    for (const username of this.uniq(usernames)) {
      try {
        for (const store of this.listMessageStores(username)) {
          stores.set(`${store.dbPath}\u0000${store.tableName}`, store)
        }
      } catch (error) {
        console.warn(`[WCDB4] recall journal table discovery failed username=${username}:`, error)
      }
    }

    let installed = 0
    let failed = 0
    for (const store of stores.values()) {
      try {
        const columns = this.readMessageColumns(store)
        if (columns.length === 0) throw new Error('消息表没有可归档列')
        this.ensureRecallJournalTable(store, columns)
        this.createRecallJournalTrigger(store, columns)
        installed += 1
      } catch (error) {
        failed += 1
        console.warn(
          `[WCDB4] recall journal install failed db=${store.dbPath} table=${store.tableName}:`,
          error
        )
      }
    }
    return { installed, failed }
  }

  private isNativeHandleOpen(): boolean {
    return typeof this.handle === 'number' && this.handle > 0
  }

  private messageDirSignature(username: string): string {
    if (!this.dbStoragePath) return ''
    try {
      return this.getMessageDatabasePaths(username).join('|')
    } catch {
      return ''
    }
  }

  private readCachedMessageStores(username: string): Wcdb4MessageStore[] | null {
    const cached = this.messageStoreCache?.get(username)
    if (!cached) return null
    if (Date.now() - cached.cachedAt >= MESSAGE_STORE_CACHE_TTL_MS) {
      this.messageStoreCache?.delete(username)
      return null
    }
    if (cached.dirSignature !== this.messageDirSignature(username)) {
      this.messageStoreCache?.delete(username)
      return null
    }
    return cached.stores
  }

  private writeCachedMessageStores(username: string, stores: Wcdb4MessageStore[]): void {
    if (stores.length === 0) return
    if (!this.messageStoreCache) this.messageStoreCache = new Map()
    this.messageStoreCache.set(username, {
      dirSignature: this.messageDirSignature(username),
      cachedAt: Date.now(),
      stores
    })
  }

  private resolveSenderTableName(dbPath: string): string | undefined {
    if (!this.wcdbExecQuery || !this.isNativeHandleOpen()) return undefined
    if (!this.senderTableNameCache) this.senderTableNameCache = new Map()
    if (this.senderTableNameCache.has(dbPath)) {
      return this.senderTableNameCache.get(dbPath) || undefined
    }
    try {
      const rows = this.callJson<Record<string, unknown>[]>((handle, outJson) =>
        this.wcdbExecQuery!(
          handle,
          'message',
          dbPath,
          "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'Name2Id%' ORDER BY name DESC LIMIT 1",
          outJson
        )
      )
      const name = Array.isArray(rows) ? this.pickString(rows[0] || {}, ['name']) : ''
      this.senderTableNameCache.set(dbPath, name || null)
      return name || undefined
    } catch {
      this.senderTableNameCache.set(dbPath, null)
      return undefined
    }
  }

  private async resolveSenderTableNameAsync(dbPath: string): Promise<string | undefined> {
    if (!this.wcdbExecQuery || !this.isNativeHandleOpen()) return undefined
    if (!this.senderTableNameCache) this.senderTableNameCache = new Map()
    if (this.senderTableNameCache.has(dbPath)) {
      return this.senderTableNameCache.get(dbPath) || undefined
    }
    try {
      const rows = await this.callJsonAsync<Record<string, unknown>[]>(
        this.wcdbExecQuery as unknown as KoffiAsyncFunction,
        'message',
        dbPath,
        "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'Name2Id%' ORDER BY name DESC LIMIT 1"
      )
      const name = Array.isArray(rows) ? this.pickString(rows[0] || {}, ['name']) : ''
      this.senderTableNameCache.set(dbPath, name || null)
      return name || undefined
    } catch {
      this.senderTableNameCache.set(dbPath, null)
      return undefined
    }
  }

  private extractLeadingIndexColumn(ddl: string): string {
    const match = /\(([^)]+)\)/.exec(String(ddl || ''))
    if (!match) return ''
    const firstItem = match[1].split(',')[0]?.trim() || ''
    const token = firstItem.split(/\s+/)[0]?.trim() || ''
    return token.replace(/^["'`[\s]+|["'`\]\s]+$/g, '').toLowerCase()
  }

  private detectOrderStrategyFromIndexRows(
    rows: Record<string, unknown>[]
  ): MessageStoreOrderStrategy {
    let hasSortSeq = false
    for (const row of Array.isArray(rows) ? rows : []) {
      const leading = this.extractLeadingIndexColumn(this.pickString(row, ['sql']))
      if (leading === 'create_time') return 'create_time'
      if (leading === 'sort_seq') hasSortSeq = true
    }
    return hasSortSeq ? 'sort_seq' : 'none'
  }

  private isMillisScaleSortSeqRow(row: Record<string, unknown> | undefined): boolean {
    if (!row) return false
    const createTime = this.pickNumber(row, ['create_time', 'createTime'])
    // 不能用 pickNumber：它把 >1e12 的整数按毫秒除以 1000，会抹平 sort_seq 量级。
    const rawSortSeq = this.pickValue(row, ['sort_seq', 'sortSeq'])
    const sortSeq =
      typeof rawSortSeq === 'number'
        ? rawSortSeq
        : typeof rawSortSeq === 'bigint'
          ? Number(rawSortSeq)
          : typeof rawSortSeq === 'string'
            ? Number(rawSortSeq)
            : NaN
    if (!Number.isFinite(sortSeq) || createTime <= 1_000_000_000 || sortSeq <= 1_000_000_000_000) {
      return false
    }
    const minExpected = (createTime - SORT_SEQ_RANGE_PADDING_SEC) * 1000
    const maxExpected = (createTime + SORT_SEQ_RANGE_PADDING_SEC) * 1000
    return sortSeq >= minExpected && sortSeq <= maxExpected
  }

  private resolveMessageStoreQueryMeta(store: Wcdb4MessageStore): MessageStoreQueryMeta {
    const fallback: MessageStoreQueryMeta = { orderStrategy: 'none', sortSeqUsesMillis: false }
    if (!this.wcdbExecQuery || !this.isNativeHandleOpen()) return fallback
    if (!this.messageStoreQueryMetaCache) this.messageStoreQueryMetaCache = new Map()
    const key = `${store.dbPath}\u0000${store.tableName}`
    const cached = this.messageStoreQueryMetaCache.get(key)
    if (cached) return cached

    try {
      const escapedTable = store.tableName.replace(/'/g, "''")
      const indexRows = this.callJson<Record<string, unknown>[]>((handle, outJson) =>
        this.wcdbExecQuery!(
          handle,
          'message',
          store.dbPath,
          `SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='${escapedTable}' AND sql IS NOT NULL`,
          outJson
        )
      )
      const orderStrategy = this.detectOrderStrategyFromIndexRows(indexRows)
      let sortSeqUsesMillis = false
      if (orderStrategy === 'sort_seq') {
        const quotedTable = this.quoteSqlIdentifier(store.tableName)
        const minRows = this.callJson<Record<string, unknown>[]>((handle, outJson) =>
          this.wcdbExecQuery!(
            handle,
            'message',
            store.dbPath,
            `SELECT "create_time", "sort_seq" FROM ${quotedTable} ORDER BY "sort_seq" ASC, "local_id" ASC LIMIT 1`,
            outJson
          )
        )
        const maxRows = this.callJson<Record<string, unknown>[]>((handle, outJson) =>
          this.wcdbExecQuery!(
            handle,
            'message',
            store.dbPath,
            `SELECT "create_time", "sort_seq" FROM ${quotedTable} ORDER BY "sort_seq" DESC, "local_id" DESC LIMIT 1`,
            outJson
          )
        )
        if (minRows.length === 0 && maxRows.length === 0) {
          return { orderStrategy, sortSeqUsesMillis: false }
        }
        sortSeqUsesMillis =
          this.isMillisScaleSortSeqRow(minRows[0]) && this.isMillisScaleSortSeqRow(maxRows[0])
      }
      const meta: MessageStoreQueryMeta = { orderStrategy, sortSeqUsesMillis }
      this.messageStoreQueryMetaCache.set(key, meta)
      return meta
    } catch {
      this.messageStoreQueryMetaCache.set(key, fallback)
      return fallback
    }
  }

  private async resolveMessageStoreQueryMetaAsync(
    store: Wcdb4MessageStore
  ): Promise<MessageStoreQueryMeta> {
    const fallback: MessageStoreQueryMeta = { orderStrategy: 'none', sortSeqUsesMillis: false }
    if (!this.wcdbExecQuery || !this.isNativeHandleOpen()) return fallback
    if (!this.messageStoreQueryMetaCache) this.messageStoreQueryMetaCache = new Map()
    const key = `${store.dbPath}\u0000${store.tableName}`
    const cached = this.messageStoreQueryMetaCache.get(key)
    if (cached) return cached

    try {
      const escapedTable = store.tableName.replace(/'/g, "''")
      const indexRows = await this.callJsonAsync<Record<string, unknown>[]>(
        this.wcdbExecQuery as unknown as KoffiAsyncFunction,
        'message',
        store.dbPath,
        `SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='${escapedTable}' AND sql IS NOT NULL`
      )
      const orderStrategy = this.detectOrderStrategyFromIndexRows(indexRows)
      let sortSeqUsesMillis = false
      if (orderStrategy === 'sort_seq') {
        const quotedTable = this.quoteSqlIdentifier(store.tableName)
        const minRows = await this.callJsonAsync<Record<string, unknown>[]>(
          this.wcdbExecQuery as unknown as KoffiAsyncFunction,
          'message',
          store.dbPath,
          `SELECT "create_time", "sort_seq" FROM ${quotedTable} ORDER BY "sort_seq" ASC, "local_id" ASC LIMIT 1`
        )
        const maxRows = await this.callJsonAsync<Record<string, unknown>[]>(
          this.wcdbExecQuery as unknown as KoffiAsyncFunction,
          'message',
          store.dbPath,
          `SELECT "create_time", "sort_seq" FROM ${quotedTable} ORDER BY "sort_seq" DESC, "local_id" DESC LIMIT 1`
        )
        if (minRows.length === 0 && maxRows.length === 0) {
          return { orderStrategy, sortSeqUsesMillis: false }
        }
        sortSeqUsesMillis =
          this.isMillisScaleSortSeqRow(minRows[0]) && this.isMillisScaleSortSeqRow(maxRows[0])
      }
      const meta: MessageStoreQueryMeta = { orderStrategy, sortSeqUsesMillis }
      this.messageStoreQueryMetaCache.set(key, meta)
      return meta
    } catch {
      this.messageStoreQueryMetaCache.set(key, fallback)
      return fallback
    }
  }

  private buildMessageTableScanSql(
    table: Wcdb4MessageStore,
    meta: MessageStoreQueryMeta,
    begin: number,
    end: number,
    limit: number | undefined,
    offset: number,
    includeOffset: boolean
  ): string {
    const useSortSeq = meta.orderStrategy === 'sort_seq'
    const where: string[] = []
    if (useSortSeq && meta.sortSeqUsesMillis) {
      if (begin > 0) {
        const minSortSeq = Math.max(0, (begin - SORT_SEQ_RANGE_PADDING_SEC) * 1000)
        where.push(`"sort_seq" >= ${minSortSeq}`)
      }
      if (end > 0) {
        const maxSortSeq = (end + SORT_SEQ_RANGE_PADDING_SEC) * 1000
        where.push(`"sort_seq" <= ${maxSortSeq}`)
      }
    }
    if (begin > 0) where.push(`"create_time" >= ${begin}`)
    if (end > 0) where.push(`"create_time" <= ${end}`)
    const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : ''
    const order = limit ? 'DESC' : 'ASC'
    const orderColumn = useSortSeq ? '"sort_seq"' : '"create_time"'
    const rowLimit = limit ? (useSortSeq ? Math.min(5000, limit + 16) : limit) : 5000
    const offsetSql = includeOffset ? ` OFFSET ${offset}` : ''
    return `${this.messageTableSelect(table)}${whereSql} ORDER BY ${orderColumn} ${order}, "local_id" ${order} LIMIT ${rowLimit}${offsetSql}`
  }

  private listMessageStores(username: string): Wcdb4MessageStore[] {
    if (this.isNativeHandleOpen()) {
      const cached = this.readCachedMessageStores(username)
      if (cached) return cached
    }
    let stores: Wcdb4MessageStore[] = []
    if (this.wcdbGetMessageTableStats) {
      try {
        const rows = this.callJson<Record<string, unknown>[]>((handle, outJson) =>
          this.wcdbGetMessageTableStats!(handle, username, outJson)
        )
        stores = this.parseMessageStores(rows)
      } catch (error) {
        // 公众号与企业微信插件会话在 native 统计侧没有对应分片元数据，失败属预期；
        // 统一回退到基于文件枚举 + sqlite_master 探测的 fallback 路径。
        if (!this.isBizSession(username)) throw error
      }
    }
    if (stores.length > 0 && this.isNativeHandleOpen()) {
      if (!this.isEnterpriseSession(username)) {
        stores = stores.map((store) => {
          if (store.senderTableName) return store
          const senderTableName = this.resolveSenderTableName(store.dbPath)
          return senderTableName ? { ...store, senderTableName } : store
        })
      }
      this.writeCachedMessageStores(username, stores)
      return stores
    }
    if (stores.length > 0) return stores
    const fallbackStores = this.listFallbackMessageStores(username)
    if (fallbackStores.length > 0 && this.isNativeHandleOpen()) {
      this.writeCachedMessageStores(username, fallbackStores)
    }
    return fallbackStores
  }

  private async listMessageStoresAsync(
    username: string,
    strict = false
  ): Promise<Wcdb4MessageStore[]> {
    if (this.isNativeHandleOpen()) {
      const cached = this.readCachedMessageStores(username)
      if (cached) return cached
    }
    let stores: Wcdb4MessageStore[] = []
    if (this.wcdbGetMessageTableStats) {
      try {
        const rows = await this.callJsonAsync<Record<string, unknown>[]>(
          this.wcdbGetMessageTableStats as unknown as KoffiAsyncFunction,
          username
        )
        if (strict && !Array.isArray(rows)) throw new Error('消息分片目录返回格式无效')
        stores = this.parseMessageStores(rows)
      } catch (error) {
        // 公众号与企业微信插件会话在 native 统计侧没有对应分片元数据，失败属预期；
        // 统一回退到基于文件枚举 + sqlite_master 探测的 fallback 路径。
        if (!this.isBizSession(username)) throw error
      }
    }
    if (stores.length > 0 && this.isNativeHandleOpen()) {
      if (!this.isEnterpriseSession(username)) {
        const enriched: Wcdb4MessageStore[] = []
        for (const store of stores) {
          if (store.senderTableName) {
            enriched.push(store)
            continue
          }
          const senderTableName = await this.resolveSenderTableNameAsync(store.dbPath)
          enriched.push(senderTableName ? { ...store, senderTableName } : store)
        }
        stores = enriched
      }
      this.writeCachedMessageStores(username, stores)
      return stores
    }
    if (stores.length > 0) return stores
    const fallbackStores = await this.listFallbackMessageStoresAsync(username, strict)
    if (fallbackStores.length > 0 && this.isNativeHandleOpen()) {
      this.writeCachedMessageStores(username, fallbackStores)
    }
    return fallbackStores
  }

  private parseMessageStores(rows: Record<string, unknown>[]): Wcdb4MessageStore[] {
    return (Array.isArray(rows) ? rows : [])
      .map((row) => ({
        tableName: this.pickString(row, ['table_name', 'tableName', 'name']),
        dbPath: this.pickString(row, ['db_path', 'dbPath', 'path'])
      }))
      .filter((row) => row.tableName && row.dbPath)
  }

  /**
   * 是否为「业务消息」会话 —— 消息落在 biz_message_*.db 分片，而非 message_*.db。
   *
   * - 公众号 `gh_*`：既有逻辑已路由到 biz_message_*.db。
   * - 企业微信插件群 `*@qy_g`：企业群消息，正文库为 biz_message_*.db。
   * - 企业微信插件单聊/成员 `*@qy_u`：企业单聊消息，同样落在 biz_message_*.db。
   *
   * 其余（普通好友、`@chatroom` 群）仍走 message_*.db，保持原有行为。
   */
  private isBizSession(username: string): boolean {
    const value = String(username || '').trim()
    return value.startsWith('gh_') || value.endsWith('@qy_g') || value.endsWith('@qy_u')
  }

  /**
   * 是否为企业微信插件会话（群 `*@qy_g` 或单聊/成员 `*@qy_u`）。
   *
   * 与 `isBizSession` 的区别：`isBizSession` 还包含公众号 `gh_*`（其消息也落在
   * biz_message_*.db，但发送者走本库 Name2Id 联表即可）。企业会话的
   * `real_sender_id` 指向 bizchat.db 的统一 id 空间（user_info / chat_group 交错），
   * 与本库 Name2Id 的 rowid 不一致，因此不能做 sender 联表，发送者必须从
   * source XML 的 enterprise_info 解析。
   */
  private isEnterpriseSession(username: string): boolean {
    const value = String(username || '').trim()
    return value.endsWith('@qy_g') || value.endsWith('@qy_u')
  }

  private getMessageDatabasePaths(username: string, strict = false): string[] {
    // Native shard discovery can return no stores on Windows even when SQL reads work.
    // Enumerate only canonical databases; sync-conflict copies are not message shards.
    const messageRoot = path.join(this.dbStoragePath, 'message')
    const pattern = this.isBizSession(username)
      ? /^biz_message(?:_\d+)?\.db$/i
      : /^message(?:_\d+)?\.db$/i
    try {
      return fs
        .readdirSync(messageRoot)
        .filter((name) => pattern.test(name))
        .sort()
        .map((name) => path.join(messageRoot, name))
    } catch (error) {
      if (strict) throw error
      return []
    }
  }

  private listFallbackMessageStores(username: string): Wcdb4MessageStore[] {
    if (!this.wcdbExecQuery) return []
    const tableName = `Msg_${this.md5(username)}`
    const escapedTableName = tableName.replace(/'/g, "''")
    const stores: Wcdb4MessageStore[] = []
    for (const dbPath of this.getMessageDatabasePaths(username)) {
      try {
        const rows = this.callJson<Record<string, unknown>[]>((handle, outJson) =>
          this.wcdbExecQuery!(
            handle,
            'message',
            dbPath,
            `SELECT name FROM sqlite_master WHERE type='table' AND (name='${escapedTableName}' OR name LIKE 'Name2Id%') ORDER BY name DESC`,
            outJson
          )
        )
        if (Array.isArray(rows) && rows.some((row) => row.name === tableName)) {
          // 企业会话的 real_sender_id 指向 bizchat.db 的统一 id 空间，本库 Name2Id
          // 的 rowid 与之不对应，联表会产生错位/空 sender；发送者改从 source XML
          // 解析（见 normalizeMessage），故此处不记录 senderTableName。
          const senderTableName = this.isEnterpriseSession(username)
            ? undefined
            : rows.find((row) => /^Name2Id/i.test(String(row.name)))?.name
          stores.push({
            tableName,
            dbPath,
            ...(senderTableName ? { senderTableName: String(senderTableName) } : {})
          })
        }
      } catch {
        // A shard may use a different key; continue checking the other databases.
      }
    }
    return stores
  }

  private async listFallbackMessageStoresAsync(
    username: string,
    strict = false
  ): Promise<Wcdb4MessageStore[]> {
    if (!this.wcdbExecQuery) {
      if (strict) throw new Error('当前 WCDB 数据服务不支持消息分片查询')
      return []
    }
    const tableName = `Msg_${this.md5(username)}`
    const escapedTableName = tableName.replace(/'/g, "''")
    const stores: Wcdb4MessageStore[] = []
    for (const dbPath of this.getMessageDatabasePaths(username, strict)) {
      try {
        const rows = await this.callJsonAsync<Record<string, unknown>[]>(
          this.wcdbExecQuery as unknown as KoffiAsyncFunction,
          'message',
          dbPath,
          `SELECT name FROM sqlite_master WHERE type='table' AND (name='${escapedTableName}' OR name LIKE 'Name2Id%') ORDER BY name DESC`
        )
        if (strict && !Array.isArray(rows)) throw new Error('消息分片目录返回格式无效')
        if (Array.isArray(rows) && rows.some((row) => row.name === tableName)) {
          // 企业会话发送者从 source XML 解析，本库 Name2Id 联表无效，见同步路径说明。
          const senderTableName = this.isEnterpriseSession(username)
            ? undefined
            : rows.find((row) => /^Name2Id/i.test(String(row.name)))?.name
          stores.push({
            tableName,
            dbPath,
            ...(senderTableName ? { senderTableName: String(senderTableName) } : {})
          })
        }
      } catch (error) {
        if (strict) throw error
        // A shard may use a different key; continue checking the other databases.
      }
    }
    return stores
  }

  private messageTableSelect(store: Wcdb4MessageStore): string {
    const table = this.quoteSqlIdentifier(store.tableName)
    if (!store.senderTableName) return `SELECT * FROM ${table}`
    return `SELECT m.*, n.user_name AS sender_username FROM ${table} AS m LEFT JOIN ${this.quoteSqlIdentifier(store.senderTableName)} AS n ON n.rowid = m.real_sender_id`
  }

  private executeMessageSql(store: Wcdb4MessageStore, sql: string): Record<string, unknown>[] {
    if (!this.wcdbExecQuery) throw new Error('当前 WCDB 数据服务不支持 SQL 通道')
    const rows = this.callJson<Record<string, unknown>[]>((handle, outJson) =>
      this.wcdbExecQuery!(handle, 'message', store.dbPath, sql, outJson)
    )
    return Array.isArray(rows) ? rows : []
  }

  private readMessageColumns(store: Wcdb4MessageStore): { name: string; declaration: string }[] {
    const rows = this.executeMessageSql(
      store,
      `PRAGMA table_info(${this.quoteSqlIdentifier(store.tableName)})`
    )
    return rows
      .map((row) => {
        const name = this.pickString(row, ['name'])
        const type = this.pickString(row, ['type']).toUpperCase()
        const declaration = /^(INTEGER|REAL|TEXT|BLOB|NUMERIC)$/.test(type) ? type : 'BLOB'
        return { name, declaration }
      })
      .filter((column) => column.name)
  }

  private ensureRecallJournalTable(
    store: Wcdb4MessageStore,
    columns: { name: string; declaration: string }[]
  ): void {
    const journal = this.quoteSqlIdentifier(this.recallJournalTableName(store.tableName))
    const definitions = columns
      .map((column) => `${this.quoteSqlIdentifier(column.name)} ${column.declaration}`)
      .join(', ')
    this.executeMessageSql(
      store,
      `CREATE TABLE IF NOT EXISTS ${journal} (${definitions}, "_wxe_source_table" TEXT NOT NULL, "_wxe_captured_at" INTEGER NOT NULL)`
    )
  }

  private createRecallJournalTrigger(
    store: Wcdb4MessageStore,
    columns: { name: string; declaration: string }[]
  ): void {
    const table = this.quoteSqlIdentifier(store.tableName)
    const triggerName = this.quoteSqlIdentifier(
      `_wxe_capture_${crypto.createHash('sha1').update(store.tableName).digest('hex').slice(0, 16)}`
    )
    const journal = this.quoteSqlIdentifier(this.recallJournalTableName(store.tableName))
    const targetColumns = [
      ...columns.map((column) => this.quoteSqlIdentifier(column.name)),
      '"_wxe_source_table"',
      '"_wxe_captured_at"'
    ].join(', ')
    const sourceValues = [
      ...columns.map((column) => `OLD.${this.quoteSqlIdentifier(column.name)}`),
      `'${store.tableName.replace(/'/g, "''")}'`,
      `CAST(strftime('%s', 'now') AS INTEGER)`
    ].join(', ')
    this.executeMessageSql(
      store,
      `CREATE TRIGGER IF NOT EXISTS ${triggerName} BEFORE DELETE ON ${table} BEGIN INSERT INTO ${journal} (${targetColumns}) VALUES (${sourceValues}); END`
    )
  }

  private readRecallJournal(
    username: string,
    startTime?: number,
    endTime?: number
  ): Wcdb4Message[] {
    const recoveredRows: Record<string, unknown>[] = []
    for (const store of this.listMessageStores(username)) {
      try {
        const begin = this.normalizeTimestamp(startTime || 0)
        const end = this.normalizeTimestamp(endTime || 0)
        const where = [
          `"_wxe_source_table" = '${store.tableName.replace(/'/g, "''")}'`,
          begin > 0 ? `"create_time" >= ${begin}` : '',
          end > 0 ? `"create_time" <= ${end}` : ''
        ].filter(Boolean)
        const rows = this.executeMessageSql(
          store,
          `SELECT *, 1 AS "_wxe_recovered" FROM ${this.quoteSqlIdentifier(this.recallJournalTableName(store.tableName))} WHERE ${where.join(' AND ')} ORDER BY "create_time" ASC LIMIT 500`
        )
        recoveredRows.push(...rows)
      } catch {
        // The journal is optional until installation has completed for this store.
      }
    }
    return this.finalizeMessages(username, recoveredRows, startTime, endTime)
  }

  private async readRecallJournalAsync(
    username: string,
    startTime?: number,
    endTime?: number
  ): Promise<Wcdb4Message[]> {
    const recoveredRows: Record<string, unknown>[] = []
    for (const store of await this.listMessageStoresAsync(username)) {
      try {
        const begin = this.normalizeTimestamp(startTime || 0)
        const end = this.normalizeTimestamp(endTime || 0)
        const where = [
          `"_wxe_source_table" = '${store.tableName.replace(/'/g, "''")}'`,
          begin > 0 ? `"create_time" >= ${begin}` : '',
          end > 0 ? `"create_time" <= ${end}` : ''
        ].filter(Boolean)
        const rows = await this.callJsonAsync<Record<string, unknown>[]>(
          this.wcdbExecQuery as unknown as KoffiAsyncFunction,
          'message',
          store.dbPath,
          `SELECT *, 1 AS "_wxe_recovered" FROM ${this.quoteSqlIdentifier(this.recallJournalTableName(store.tableName))} WHERE ${where.join(' AND ')} ORDER BY "create_time" ASC LIMIT 500`
        )
        if (Array.isArray(rows)) recoveredRows.push(...rows)
      } catch {
        // Like the sync path, the optional journal may not exist on every store.
      }
    }
    return this.finalizeMessages(username, recoveredRows, startTime, endTime)
  }

  private mergeMessageRows(
    current: Wcdb4Message[],
    recovered: Wcdb4Message[],
    limit?: number
  ): Wcdb4Message[] {
    const merged = new Map<string, Wcdb4Message>()
    // local_id + create_time 索引：同一行可能先以「缺 server_id 的中间态」到达，
    // 再以回填后的快照到达，靠这条索引对齐到当前主键（而不是靠 server_id）。
    const localKeyToPrimary = new Map<string, string>()

    const hasUsableServerId = (value?: string): boolean => {
      const normalized = String(value || '').trim()
      return Boolean(normalized && normalized !== '0')
    }

    // server_id 可能跨会话/跨时间复用（企业插件库尤其明显）；只有在
    // (create_time, local_id, server_id) 完全一致时才视为同一条消息的快照，
    // 避免不同消息被错误合并。server_key 仅作为已匹配快照的次级索引。
    const snapshotKey = (message: Wcdb4Message): string => {
      const serverId = String(message.serverId || '').trim()
      return [
        String(message.msgCreateTime || 0),
        String(message.mesLocalID || ''),
        hasUsableServerId(serverId) ? serverId : ''
      ].join(':')
    }
    // 同一条消息的两个快照合并时，不能用缺发送者或未回填的旧快照覆盖已确定的本人身份。
    const mergePair = (older: Wcdb4Message, newer: Wcdb4Message): Wcdb4Message => ({
      ...older,
      ...newer,
      serverId: hasUsableServerId(newer.serverId)
        ? newer.serverId
        : hasUsableServerId(older.serverId)
          ? older.serverId
          : newer.serverId || older.serverId,
      mesDes: newer.mesDes === 0 || older.mesDes === 0 ? 0 : newer.mesDes,
      sender: newer.sender || older.sender,
      senderNickname: newer.senderNickname || older.senderNickname,
      senderAvatar: newer.senderAvatar || older.senderAvatar,
      raw:
        older.raw && newer.raw
          ? {
              ...older.raw,
              ...newer.raw
            }
          : newer.raw || older.raw
    })

    for (const message of [...recovered, ...current]) {
      const recoveredRow = Boolean(message.raw?.['_wxe_recovered'])
      const localIdentity = message.mesLocalID
        ? `local:${message.mesLocalID}:${message.msgCreateTime || 0}`
        : ''
      // 只有快照身份完全一致才合并；local_id 仅用于同库两路读取
      // （cursor / table scan）的同一行对齐。缺 local_id 时退回原文本身份，
      // 不再仅凭可能复用的 server_id 把不同消息折叠。
      const key = recoveredRow
        ? `recovered:${snapshotKey(message)}`
        : snapshotKey(message)
      const fallbackKey = recoveredRow
        ? `recovered:${localIdentity || `${message.msgCreateTime}:${message.msgContent}`}`
        : localIdentity || `${message.msgCreateTime}:${message.msgContent}`
      const localLookupKey = !recoveredRow && localIdentity ? localIdentity : ''
      const indexedLocalKey = localLookupKey ? localKeyToPrimary.get(localLookupKey) : undefined
      const existingKey = [key, fallbackKey, indexedLocalKey].find(
        (candidate) => candidate && merged.has(candidate)
      )
      const existing = existingKey ? merged.get(existingKey) : undefined
      if (existing && existingKey) {
        const combined = mergePair(existing, message)
        if (existingKey !== key) merged.delete(existingKey)
        merged.set(key, combined)
      } else {
        merged.set(key, message)
      }
      if (localLookupKey) localKeyToPrimary.set(localLookupKey, key)
    }
    const messages = Array.from(merged.values()).sort(
      (left, right) =>
        Number(left.msgCreateTime || 0) - Number(right.msgCreateTime || 0) ||
        Number(left.mesLocalID || 0) - Number(right.mesLocalID || 0)
    )
    return limit && messages.length > limit ? messages.slice(-limit) : messages
  }

  private recallJournalTableName(messageTableName: string): string {
    return `_wxe_recall_journal_${crypto
      .createHash('sha1')
      .update(messageTableName)
      .digest('hex')
      .slice(0, 16)}`
  }

  /**
   * 只读扫描：老版防撤回保护在微信库里留下的 `_wxe_capture_*` 触发器与老日志表。
   *
   * 认领规则（保守：只认本应用装的）：触发器名以 `_wxe_capture_` 开头、挂在 `Msg_*`
   * 上、且触发器体里同时出现 `_wxe_source_table` / `_wxe_captured_at` 私有列名；
   * 表则要求名字以 `_wxe_recall_journal_` 开头。WeFlow 的 `anti_revoke_*`、新机制的
   * `_tm_msg_insert_*`、微信自己的触发器都不在结果里。
   *
   * 顺带按触发器体判行为（blocking* / passive，见返回值）。纯只读；没有残留时不写库。
   */
  scanLegacyRecallResidue(): LegacyRecallResidueReport {
    const shards: LegacyRecallResidueShard[] = []
    let triggerCount = 0
    let journalCount = 0
    let blockingDeleteCount = 0
    let blockingInsertCount = 0
    let passiveCount = 0
    for (const dbPath of this.listMessageShardPaths()) {
      const triggers: string[] = []
      const journals: string[] = []
      for (const row of this.queryShardSqliteMaster(dbPath)) {
        const name = String(row.name || '')
        const type = String(row.type || '')
        const tblName = String(row.tbl_name || '')
        const sql = String(row.sql || '')
        if (
          type === 'trigger' &&
          name.startsWith(LEGACY_RECALL_TRIGGER_PREFIX) &&
          /^Msg_/i.test(tblName) &&
          LEGACY_RECALL_TRIGGER_MARKERS.every((marker) => sql.includes(marker))
        ) {
          triggers.push(name)
          /* 分类只看定义文本，不执行任何语句。合并空白便于匹配多行写法。 */
          const normalized = sql.replace(/\s+/g, ' ').toUpperCase()
          const blocks = normalized.includes('RAISE(IGNORE)')
          if (normalized.includes('BEFORE DELETE')) {
            if (blocks) blockingDeleteCount += 1
            else passiveCount += 1
          } else if (normalized.includes('BEFORE INSERT') && blocks) {
            blockingInsertCount += 1
          } else {
            passiveCount += 1
          }
          continue
        }
        if (type === 'table' && name.startsWith(LEGACY_RECALL_JOURNAL_PREFIX)) {
          journals.push(name)
        }
      }
      if (triggers.length === 0 && journals.length === 0) continue
      triggerCount += triggers.length
      journalCount += journals.length
      shards.push({ shard: path.basename(dbPath), dbPath, triggers, journals })
    }
    return {
      found: triggerCount > 0 || journalCount > 0,
      shards,
      triggerCount,
      journalCount,
      blockingDeleteCount,
      blockingInsertCount,
      passiveCount
    }
  }

  /*
   * DROP 不在本进程做：对分片只有只读连接，发 DDL 必然失败。删除由 native 在其可写
   * 连接里顺手完成（见 dll 侧 `_wxe_capture_*` 清理段）；调用方只做扫描与复核。
   */

  /**
   * 读分片 sqlite_master 里可能属于老防撤回的对象。用 GLOB 而非 LIKE：
   * `_` 在 LIKE 里是单字符通配，会误伤相似名字。
   */
  private queryShardSqliteMaster(dbPath: string): Record<string, unknown>[] {
    if (!this.wcdbExecQuery) throw new Error('当前 WCDB 数据服务不支持 SQL 通道')
    const sql =
      "SELECT name, type, tbl_name, COALESCE(sql, '') AS sql FROM sqlite_master" +
      ` WHERE (type = 'trigger' AND name GLOB '${LEGACY_RECALL_TRIGGER_PREFIX}*')` +
      ` OR (type = 'table' AND name GLOB '${LEGACY_RECALL_JOURNAL_PREFIX}*')`
    const rows = this.callJson<Record<string, unknown>[]>((handle, outJson) =>
      this.wcdbExecQuery!(handle, 'message', dbPath, sql, outJson)
    )
    return Array.isArray(rows) ? rows : []
  }

  getMyAvatarUrl(): string | undefined {
    const candidates = this.getMyUsernameCandidates()
    this.hydrateAvatarUrls(candidates)

    for (const candidate of candidates) {
      const avatar = this.avatarCache.get(candidate)
      if (avatar) return avatar
    }

    return undefined
  }

  getAvatarUrls(usernames: string[]): Record<string, string> {
    const normalized = this.uniq(usernames)
    this.hydrateAvatarUrls(normalized)
    const result: Record<string, string> = {}
    for (const username of normalized) {
      const avatar = this.avatarCache.get(username)
      if (avatar) result[username] = avatar
    }
    return result
  }

  async getAvatarUrlsAsync(usernames: string[]): Promise<Record<string, string>> {
    const normalized = this.uniq(usernames)
    await this.hydrateAvatarUrlsAsync(normalized)
    const localCandidates = normalized.filter((username) => {
      const avatar = this.avatarCache.get(username)
      return !avatar || !avatar.startsWith('data:')
    })
    if (localCandidates.length && this.wcdbGetHeadImageBuffers) {
      try {
        const buffers = await this.callJsonAsync<Record<string, string>>(
          this.wcdbGetHeadImageBuffers as unknown as KoffiAsyncFunction,
          JSON.stringify(localCandidates)
        )
        for (const [username, hex] of Object.entries(buffers || {})) {
          const avatar = this.avatarHexToDataUrl(hex)
          if (avatar) this.avatarCache.set(username, avatar)
        }
      } catch (error) {
        console.warn('[WCDB4] local avatar fallback failed:', error)
      }
    }

    const result: Record<string, string> = {}
    for (const username of normalized) {
      const avatar = this.avatarCache.get(username)
      if (avatar) result[username] = avatar
    }
    return result
  }

  private avatarHexToDataUrl(value: string): string | undefined {
    const hex = String(value || '').trim()
    if (!hex || hex.length % 2 !== 0 || !/^[a-f0-9]+$/i.test(hex)) return undefined
    const buffer = Buffer.from(hex, 'hex')
    let mime = 'image/jpeg'
    if (buffer.length >= 8 && buffer.subarray(1, 4).toString('ascii') === 'PNG') mime = 'image/png'
    if (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      mime = 'image/webp'
    }
    return `data:${mime};base64,${buffer.toString('base64')}`
  }

  getMyGroupNickname(chatroomId: string): string | undefined {
    const groupNicknames = this.getGroupNicknames(chatroomId)
    for (const candidate of this.getMyUsernameCandidates()) {
      const nickname = groupNicknames.get(candidate)
      if (nickname) return nickname
    }
    return undefined
  }

  private getMessagesByCursor(
    username: string,
    startTime?: number,
    endTime?: number,
    limit?: number
  ): Wcdb4Message[] | null {
    if (
      !this.wcdbOpenMessageCursor ||
      !this.wcdbFetchMessageBatch ||
      !this.wcdbCloseMessageCursor
    ) {
      return null
    }

    const handle = this.ensureHandle()
    const batchSize = limit ? Math.min(500, limit) : 1000
    const cursorOut: WcdbHandleOut = [0]
    const begin = this.normalizeTimestamp(startTime || 0)
    const end = this.normalizeTimestamp(endTime || 0)
    const ascending = limit ? 0 : 1
    const openResult = this.wcdbOpenMessageCursor(
      handle,
      username,
      batchSize,
      ascending,
      begin,
      end,
      cursorOut
    )
    if (openResult !== 0 || cursorOut[0] <= 0) {
      return null
    }

    const cursor = cursorOut[0]
    const allRows: Record<string, unknown>[] = []

    try {
      while (true) {
        const outJson: WcdbVoidOut = [null]
        const outHasMore: [number] = [0]
        const fetchResult = this.wcdbFetchMessageBatch!(handle, cursor, outJson, outHasMore)
        if (fetchResult !== 0 || !outJson[0]) break

        try {
          const json = this.koffi!.decode(outJson[0], 'char', -1)
          const batch = JSON.parse(json) as Record<string, unknown>[]
          if (Array.isArray(batch)) allRows.push(...batch)
        } finally {
          this.wcdbFreeString?.(outJson[0])
        }

        if (!outHasMore[0]) break
        if (limit && allRows.length >= limit) break
      }
    } finally {
      try {
        this.wcdbCloseMessageCursor?.(handle, cursor)
      } catch {
        // Best effort cleanup; a stale cursor is less harmful than blocking UI.
      }
    }

    return this.mergeMessageRows(
      this.finalizeMessages(username, allRows, startTime, endTime),
      [],
      limit
    )
  }

  /** 分页必须走这里：`finalizeMessages` 的排序与截断作用在整段行集上，对一页调用语义不同。 */
  private formatMessageRows(
    username: string,
    rows: Record<string, unknown>[]
  ): Wcdb4Message[] {
    const messages = rows.map((row) => this.normalizeMessage(row))

    // Message rows carry a sender id, while the group-local display name lives
    // in the separate group nickname map. Resolve that map once per group
    // snapshot so chat bubbles do not fall back to the contact nickname.
    const groupNicknames = username.endsWith('@chatroom')
      ? this.getGroupNicknames(username)
      : undefined

    return messages.map((message) => {
      if (!message.sender) return message
      const senderNickname =
        groupNicknames?.get(message.sender) ||
        this.displayNameCache.get(message.sender) ||
        message.senderNickname
      const senderAvatar = this.avatarCache.get(message.sender) || message.senderAvatar
      const shouldPrefixSender =
        username.endsWith('@chatroom') &&
        message.mesDes === 1 &&
        message.sender &&
        message.msgContent &&
        !message.msgContent.startsWith(`${message.sender}:`)
      return {
        ...message,
        senderNickname,
        senderAvatar,
        msgContent: shouldPrefixSender
          ? `${message.sender}:\n${message.msgContent}`
          : message.msgContent
      }
    })
  }

  private finalizeMessages(
    username: string,
    rows: Record<string, unknown>[],
    startTime?: number,
    endTime?: number,
    limit?: number
  ): Wcdb4Message[] {
    const messages = this.formatMessageRows(username, rows)

    const sorted = messages
      .filter((message) => {
        const createTime = Number(message.msgCreateTime)
        if (startTime && createTime < startTime) return false
        if (endTime && createTime > endTime) return false
        return true
      })
      .sort(
        (a, b) =>
          Number(a.msgCreateTime || 0) - Number(b.msgCreateTime || 0) ||
          Number(a.mesLocalID || 0) - Number(b.mesLocalID || 0)
      )

    return limit && sorted.length > limit ? sorted.slice(-limit) : sorted
  }

  private normalizeMessageLimit(limit?: number): number | undefined {
    const normalized = Number(limit)
    if (!Number.isFinite(normalized) || normalized <= 0) return undefined
    return Math.max(1, Math.min(5000, Math.floor(normalized)))
  }

  getGroupMembers(chatroomId: string): Wcdb4GroupMember[] {
    if (!this.wcdbGetGroupMembers || !chatroomId) return []

    try {
      const groupNicknames = this.getGroupNicknames(chatroomId)
      const rows = this.callJson<Record<string, unknown>[]>((handle, outJson) =>
        this.wcdbGetGroupMembers!(handle, chatroomId, outJson)
      )
      const memberRows = Array.isArray(rows) ? rows : []
      const contactNames = this.readContactMemberNames(this.groupMemberUsernames(memberRows))
      const members = this.normalizeGroupMembers(memberRows, groupNicknames, contactNames)
      this.hydrateAvatarUrls(
        members
          .filter((member) => !member.m_nsHeadImgUrl)
          .map((member) => member.m_nsUsrName)
          .filter(Boolean)
      )
      return this.withCachedGroupMemberAvatars(members)
    } catch {
      return []
    }
  }

  private async getMessagesByCursorAsync(
    username: string,
    startTime?: number,
    endTime?: number,
    limit?: number,
    requestId = 'NO-REQUEST'
  ): Promise<Wcdb4Message[]> {
    if (
      !this.wcdbOpenMessageCursor ||
      !this.wcdbFetchMessageBatch ||
      !this.wcdbCloseMessageCursor
    ) {
      throw new Error('当前 WCDB 数据服务不支持消息游标')
    }

    const handle = this.ensureHandle()
    const batchSize = limit ? Math.min(500, limit) : 1000
    const cursorOut: WcdbHandleOut = [0]
    const begin = this.normalizeTimestamp(startTime || 0)
    const end = this.normalizeTimestamp(endTime || 0)
    const ascending = limit ? 0 : 1
    wcdbDebugLog(
      `[${requestId}] WCDB open_message_cursor start username=${username} batchSize=${batchSize} ascending=${ascending} begin=${begin} end=${end}`
    )
    const openStartedAt = Date.now()
    const openResult = await this.callAsyncCode(
      this.wcdbOpenMessageCursor as unknown as KoffiAsyncFunction,
      handle,
      username,
      batchSize,
      ascending,
      begin,
      end,
      cursorOut
    )
    wcdbDebugLog(
      `[${requestId}] WCDB open_message_cursor end code=${openResult} cursor=${cursorOut[0]} cost=${Date.now() - openStartedAt}ms`
    )
    if (openResult !== 0 || cursorOut[0] <= 0) {
      throw new Error(`无法打开消息游标：${openResult}`)
    }

    const cursor = cursorOut[0]
    const allRows: Record<string, unknown>[] = []
    let fetchIndex = 0
    try {
      while (true) {
        fetchIndex += 1
        const outJson: WcdbVoidOut = [null]
        const outHasMore: [number] = [0]
        const fetchStartedAt = Date.now()
        const fetchResult = await this.callAsyncCode(
          this.wcdbFetchMessageBatch as unknown as KoffiAsyncFunction,
          handle,
          cursor,
          outJson,
          outHasMore
        )
        const fetchNativeCost = Date.now() - fetchStartedAt
        if (fetchResult !== 0 || !outJson[0]) {
          wcdbDebugLog(
            `[${requestId}] WCDB fetch_message_batch #${fetchIndex} code=${fetchResult} nativeCost=${fetchNativeCost}ms output=${Boolean(outJson[0])}`
          )
          if (outJson[0]) this.wcdbFreeString?.(outJson[0])
          throw new Error(`消息游标读取失败：${fetchResult}`)
        }
        try {
          const decodeStartedAt = Date.now()
          const json = this.koffi!.decode(outJson[0], 'char', -1)
          const batch = JSON.parse(json) as Record<string, unknown>[]
          if (!Array.isArray(batch)) throw new Error('消息游标返回格式无效')
          allRows.push(...batch)
          wcdbDebugLog(
            `[${requestId}] WCDB fetch_message_batch #${fetchIndex} code=${fetchResult} nativeCost=${fetchNativeCost}ms jsonCost=${Date.now() - decodeStartedAt}ms batchRows=${Array.isArray(batch) ? batch.length : 0} hasMore=${outHasMore[0]}`
          )
        } finally {
          this.wcdbFreeString?.(outJson[0])
        }
        if (!outHasMore[0] || (limit && allRows.length >= limit)) break
      }
    } finally {
      const closeStartedAt = Date.now()
      try {
        await this.callAsyncCode(
          this.wcdbCloseMessageCursor as unknown as KoffiAsyncFunction,
          handle,
          cursor
        )
      } catch {
        // Best-effort cursor cleanup.
      }
      wcdbDebugLog(
        `[${requestId}] WCDB close_message_cursor cursor=${cursor} cost=${Date.now() - closeStartedAt}ms fetches=${fetchIndex}`
      )
    }
    const finalizeStartedAt = Date.now()
    const result = this.finalizeMessages(username, allRows, startTime, endTime, limit)
    wcdbDebugLog(
      `[${requestId}] WCDB finalizeMessages cost=${Date.now() - finalizeStartedAt}ms rows=${result.length}`
    )
    return result
  }

  /** 点查定位：结果不唯一时返回 `ambiguous`，不许退化成读整个会话再 findIndex。 */
  async locateMessageAsync(
    md5OrUsername: string,
    messageId: string
  ): Promise<{ status: 'found'; location: Wcdb4MessageCursor } | { status: 'not_found' | 'ambiguous' | 'unsupported' }> {
    if (!this.wcdbExecQuery) return { status: 'unsupported' }
    const text = String(messageId || '').trim().replace(/^local:/, '')
    const parts = text.split(':')
    let wantedTime: number | null = null
    let wantedLocalId: number | null = null
    if (parts.length === 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
      wantedTime = Number(parts[0])
      wantedLocalId = Number(parts[1])
    } else if (/^\d+$/.test(text)) {
      wantedLocalId = Number(text)
    } else {
      return { status: 'unsupported' }
    }
    if (wantedLocalId === null) return { status: 'unsupported' }

    const username = this.resolveMessageUsername(md5OrUsername)
    if (!username) return { status: 'not_found' }
    let stores: Wcdb4MessageStore[] = []
    try {
      stores = await this.listMessageStoresAsync(username, true)
    } catch {
      return { status: 'not_found' }
    }

    const hits: Wcdb4MessageCursor[] = []
    for (const store of stores) {
      const table = this.quoteSqlIdentifier(store.tableName)
      try {
        const rows = await this.callJsonAsync<Record<string, unknown>[]>(
          this.wcdbExecQuery as unknown as KoffiAsyncFunction,
          'message',
          store.dbPath,
          `SELECT "create_time" AS t, "local_id" AS l FROM ${table} WHERE "local_id" = ${wantedLocalId} LIMIT 5`
        )
        for (const row of Array.isArray(rows) ? rows : []) {
          const createTime = Number(row.t)
          const localId = Number(row.l)
          if (Number.isFinite(createTime) && Number.isFinite(localId)) {
            hits.push({ createTime, localId })
          }
        }
      } catch {
        // 单个分片读不到时继续找其余分片；全都没命中会走 not_found。
      }
    }

    return selectMessageLocation(hits, wantedTime)
  }

  private rowCreateTimeSeconds(row: Record<string, unknown>): number {
    const value = this.pickValue(row, [
      'create_time',
      'createTime',
      'msg_create_time',
      'msgCreateTime',
      'time',
      'WCDB_CT_create_time'
    ])
    const parsed = Number(value)
    if (!Number.isFinite(parsed)) return 0
    // 毫秒形态的旧库按秒归一，与 `pickNumber` 同一口径。
    return Math.floor(parsed > 1e12 ? parsed / 1000 : parsed)
  }

  private rowLocalId(row: Record<string, unknown>): number {
    const value = this.pickValue(row, [
      'local_id',
      'localId',
      'msg_local_id',
      'msgLocalId',
      'mesLocalID',
      'id'
    ])
    const parsed = Number(value)
    return Number.isFinite(parsed) ? Math.floor(parsed) : 0
  }

  /** 跨分片 keyset 分页：内存上限是「分片数 × pageSize」，与会话总条数无关。 */
  async *iterateMessagePagesAsync(
    md5OrUsername: string,
    options: {
      pageSize?: number
      /** 秒，闭区间下界。 */
      sinceSec?: number
      /** 秒，闭区间上界。 */
      untilSec?: number
      requestId?: string
    } = {}
  ): AsyncGenerator<Wcdb4MessagePage, void, void> {
    if (!this.wcdbExecQuery) throw new Error('当前 WCDB 数据服务不支持消息分片查询')
    const requestId = options.requestId ?? 'NO-REQUEST'
    const pageSize = Math.max(50, Math.min(5000, Math.floor(options.pageSize ?? 1000)))
    const username = this.resolveMessageUsername(md5OrUsername)
    if (!username) {
      yield { messages: [], cursor: null, hasMore: false, failedStores: [] }
      return
    }

    const sinceSec =
      typeof options.sinceSec === 'number' && Number.isFinite(options.sinceSec)
        ? Math.max(0, Math.floor(options.sinceSec))
        : 0
    const untilSec =
      typeof options.untilSec === 'number' && Number.isFinite(options.untilSec)
        ? Math.floor(options.untilSec)
        : 0

    let stores: Wcdb4MessageStore[] = []
    try {
      stores = await this.listMessageStoresAsync(username, true)
    } catch (error) {
      console.warn(`[WCDB4] paged message store lookup failed username=${username}:`, error)
      yield { messages: [], cursor: null, hasMore: false, failedStores: [] }
      return
    }
    if (!stores.length) {
      yield { messages: [], cursor: null, hasMore: false, failedStores: [] }
      return
    }

    type Shard = {
      store: Wcdb4MessageStore
      alias: string
      rows: Wcdb4Message[]
      index: number
      cursor: Wcdb4MessageCursor
      exhausted: boolean
      failed: boolean
    }

    const shards: Shard[] = stores.map((store) => ({
      store,
      // JOIN sender 表时必须限定列名，否则 `create_time` 可能歧义。
      alias: store.senderTableName ? 'm' : '',
      rows: [],
      index: 0,
      cursor: { createTime: 0, localId: 0 },
      exhausted: false,
      failed: false
    }))

    const failedStores = new Set<string>()
    const column = (shard: Shard, name: string): string =>
      shard.alias
        ? `${shard.alias}.${this.quoteSqlIdentifier(name)}`
        : this.quoteSqlIdentifier(name)

    const refill = async (shard: Shard): Promise<void> => {
      const cursor = shard.cursor
      const keyset =
        `(${column(shard, 'create_time')} > ${cursor.createTime} OR ` +
        `(${column(shard, 'create_time')} = ${cursor.createTime} AND ` +
        `${column(shard, 'local_id')} > ${cursor.localId}))`
      const where = [
        keyset,
        sinceSec > 0 ? `${column(shard, 'create_time')} >= ${sinceSec}` : '',
        untilSec > 0 ? `${column(shard, 'create_time')} <= ${untilSec}` : ''
      ]
        .filter(Boolean)
        .join(' AND ')
      const sql =
        `${this.messageTableSelect(shard.store)} WHERE ${where} ` +
        `ORDER BY ${column(shard, 'create_time')} ASC, ${column(shard, 'local_id')} ASC ` +
        `LIMIT ${pageSize}`
      const startedAt = Date.now()
      try {
        const rows = await this.callJsonAsync<Record<string, unknown>[]>(
          this.wcdbExecQuery as unknown as KoffiAsyncFunction,
          'message',
          shard.store.dbPath,
          sql
        )
        const page = Array.isArray(rows) ? rows : []
        shard.rows = this.formatMessageRows(username, page)
        shard.index = 0
        const lastRow = page[page.length - 1]
        if (lastRow) {
          shard.cursor = {
            createTime: this.rowCreateTimeSeconds(lastRow),
            localId: this.rowLocalId(lastRow)
          }
        }
        if (page.length < pageSize) shard.exhausted = true
        wcdbDebugLog(
          `[${requestId}] WCDB page table=${shard.store.tableName} rows=${page.length} ` +
            `cursor=${shard.cursor.createTime}:${shard.cursor.localId} cost=${Date.now() - startedAt}ms`
        )
      } catch (error) {
        console.warn(
          `[WCDB4] paged message read failed username=${username} ` +
            `db=${shard.store.dbPath} table=${shard.store.tableName}:`,
          error
        )
        shard.failed = true
        shard.exhausted = true
        shard.rows = []
        shard.index = 0
        failedStores.add(shard.store.tableName)
      }
    }

    const hasPending = (): boolean =>
      shards.some((shard) => !shard.exhausted || shard.index < shard.rows.length)

    // 只有 (create_time, server_id) 都相同才判副本：server_id 会被复用，无 id 时不去重。
    const DEDUPE_WINDOW_LIMIT = 50_000
    let dedupeSecond = -1
    let dedupeServers = new Set<string>()

    const serverIdOf = (message: Wcdb4Message): string => {
      const value = String(message.serverId || '').trim()
      return value && value !== '0' ? value : ''
    }

    let page: Wcdb4Message[] = []
    let pageCursor: Wcdb4MessageCursor | null = null

    while (true) {
      for (const shard of shards) {
        if (shard.exhausted || shard.failed) continue
        if (shard.index < shard.rows.length) continue
        await refill(shard)
      }

      let pickedShard: Shard | null = null
      let pickedMessage: Wcdb4Message | null = null
      let pickedTime = 0
      let pickedLocalId = 0
      for (const shard of shards) {
        if (shard.index >= shard.rows.length) continue
        const candidate = shard.rows[shard.index]
        const candidateTime = Number(candidate.msgCreateTime) || 0
        const candidateLocalId = Number(candidate.mesLocalID) || 0
        // 并列时保留先遍历到的分片（shards 顺序稳定），这是跨页唯一确定的 tie-break：
        // `(create_time, local_id)` 在不同分片之间并不唯一，缺了它翻页顺序会随查询计划漂移。
        if (
          !pickedShard ||
          candidateTime < pickedTime ||
          (candidateTime === pickedTime && candidateLocalId < pickedLocalId)
        ) {
          pickedShard = shard
          pickedMessage = candidate
          pickedTime = candidateTime
          pickedLocalId = candidateLocalId
        }
      }

      if (!pickedShard || !pickedMessage) break
      pickedShard.index += 1

      if (pickedTime !== dedupeSecond) {
        dedupeSecond = pickedTime
        dedupeServers = new Set<string>()
      }
      const serverId = serverIdOf(pickedMessage)
      if (serverId) {
        if (dedupeServers.has(serverId)) continue
        if (dedupeServers.size < DEDUPE_WINDOW_LIMIT) dedupeServers.add(serverId)
      }

      page.push(pickedMessage)
      pageCursor = { createTime: pickedTime, localId: pickedLocalId }

      if (page.length >= pageSize) {
        yield {
          messages: page,
          cursor: pageCursor,
          hasMore: hasPending(),
          failedStores: Array.from(failedStores)
        }
        page = []
        pageCursor = null
      }
    }

    if (page.length || failedStores.size === 0) {
      yield {
        messages: page,
        cursor: pageCursor,
        hasMore: false,
        failedStores: Array.from(failedStores)
      }
    } else {
      // 全部批次都失败时仍要发出一页，让调用方看到失败分片而不是"零消息"。
      yield { messages: [], cursor: null, hasMore: false, failedStores: Array.from(failedStores) }
    }
  }

  /** 只读 COUNT(*)；`count: null` 是「未知」（有分片读不到），不是 0。 */
  async countConversationMessagesAsync(
    md5OrUsername: string,
    options: { sinceMs?: number } = {}
  ): Promise<Wcdb4ConversationMessageCount> {
    const failedStores: string[] = []
    if (!this.wcdbExecQuery) {
      return { count: null, approximate: false, failedStores }
    }
    const username = this.resolveMessageUsername(md5OrUsername)
    if (!username) return { count: null, approximate: false, failedStores }

    let stores: Wcdb4MessageStore[] = []
    try {
      stores = await this.listMessageStoresAsync(username, true)
    } catch {
      return { count: null, approximate: false, failedStores }
    }
    if (!stores.length) return { count: 0, approximate: false, failedStores }

    const sinceSec =
      typeof options.sinceMs === 'number' && Number.isFinite(options.sinceMs) && options.sinceMs > 0
        ? Math.floor(options.sinceMs / 1000)
        : 0
    const whereSql = sinceSec > 0 ? ` WHERE "create_time" >= ${sinceSec}` : ''

    let total = 0
    const ranges: Array<{ min: number; max: number }> = []
    for (const store of stores) {
      const table = this.quoteSqlIdentifier(store.tableName)
      try {
        const rows = await this.callJsonAsync<Record<string, unknown>[]>(
          this.wcdbExecQuery as unknown as KoffiAsyncFunction,
          'message',
          store.dbPath,
          `SELECT COUNT(*) AS "row_count", MIN("create_time") AS "min_time", ` +
            `MAX("create_time") AS "max_time" FROM ${table}${whereSql}`
        )
        const row = rows[0] || {}
        const count = Number(this.pickValue(row, ['row_count', 'count', 'COUNT(*)']))
        if (!Number.isFinite(count)) throw new Error('计数返回格式无效')
        total += count
        const min = Number(this.pickValue(row, ['min_time', 'MIN("create_time")']))
        const max = Number(this.pickValue(row, ['max_time', 'MAX("create_time")']))
        if (Number.isFinite(min) && Number.isFinite(max) && max >= min) {
          ranges.push({ min, max })
        }
      } catch (error) {
        console.warn(
          `[WCDB4] message count failed username=${username} table=${store.tableName}:`,
          error
        )
        failedStores.push(store.tableName)
      }
    }

    if (failedStores.length) {
      return { count: null, approximate: false, failedStores }
    }

    ranges.sort((left, right) => left.min - right.min)
    const approximate = ranges.some(
      (range, index) => index > 0 && range.min <= ranges[index - 1].max
    )
    return { count: total, approximate, failedStores }
  }

  async getGroupMembersAsync(chatroomId: string): Promise<Wcdb4GroupMember[]> {
    if (!this.wcdbGetGroupMembers || !chatroomId) return []

    try {
      const groupNicknames = await this.getGroupNicknamesAsync(chatroomId)
      const rows = await this.callJsonAsync<Record<string, unknown>[]>(
        this.wcdbGetGroupMembers as unknown as KoffiAsyncFunction,
        chatroomId
      )
      const memberRows = Array.isArray(rows) ? rows : []
      const contactNames = await this.readContactMemberNamesAsync(
        this.groupMemberUsernames(memberRows)
      )
      const members = this.normalizeGroupMembers(memberRows, groupNicknames, contactNames)
      const missingAvatars = members
        .filter((member) => !member.m_nsHeadImgUrl)
        .map((member) => member.m_nsUsrName)
        .filter(Boolean)
      await this.hydrateAvatarUrlsAsync(missingAvatars)
      return this.withCachedGroupMemberAvatars(members)
    } catch (error) {
      console.warn(`[WCDB4] async group members failed chatroom=${chatroomId}:`, error)
      return []
    }
  }

  /**
   * 退群检测热路径：只读取原始成员行并提取 wxid，不补群昵称、联系人资料或头像。
   * null 表示读取失败，避免调用方把失败误判为成员列表为空。
   */
  async getGroupMemberIdsAsync(chatroomId: string): Promise<string[] | null> {
    if (!this.wcdbGetGroupMembers || !chatroomId) return null

    try {
      const rows = await this.callJsonAsync<Record<string, unknown>[]>(
        this.wcdbGetGroupMembers as unknown as KoffiAsyncFunction,
        chatroomId
      )
      const memberRows = Array.isArray(rows) ? rows : []
      return Array.from(new Set(this.groupMemberUsernames(memberRows)))
    } catch (error) {
      console.warn(`[WCDB4] async group member ids failed chatroom=${chatroomId}:`, error)
      return null
    }
  }

  /**
   * 只取「成员显示名」的轻量路径（Evidence sender enrichment 专用）。
   *
   * 与 `getGroupMembersAsync` 的关键差别是它**不做**重活：不 materialize 整群成员行、
   * 不 hydrate 任何头像、contact 表只查**请求到的** wxid。只做两件必要的事 ——
   * 群昵称表（native 没有"按成员过滤"的接口，但有 client 级缓存）+ 少量 contact 名称。
   *
   * 名称字段与 `normalizeGroupMembers` 同源同优先级
   * （`nickname = wechatNickname || groupNickname || username`），所以调用方复用同一套
   * 显示名规则时，语义不会比完整快照差。
   */
  async getGroupMemberNamesAsync(
    chatroomId: string,
    usernames: string[]
  ): Promise<Wcdb4GroupMember[]> {
    const requested = this.uniq(usernames.filter(Boolean))
    if (requested.length === 0) return []
    if (!chatroomId) return []

    // 企业群：成员显示名来自 bizchat.user_info，走企业成员通道（复用 Name2Id 之外的映射）。
    if (chatroomId.endsWith('@qy_g')) {
      // 读取失败（null）时退回占位名，而不是把「读不到」伪装成「群已空」。
      const members = (await this.getEnterpriseGroupMembersAsync(chatroomId)) || []
      const byId = new Map(members.map((member) => [member.m_nsUsrName, member]))
      return requested.map((username) => {
        const member = byId.get(username)
        return (
          member || {
            m_nsUsrName: username,
            nickname: username,
            groupNickname: '',
            wechatNickname: '',
            remark: '',
            m_nsHeadImgUrl: ''
          }
        )
      })
    }
    if (!chatroomId.endsWith('@chatroom')) return []

    try {
      const groupNicknames = await this.getGroupNicknamesAsync(chatroomId)
      const contactNames = await this.readContactMemberNamesAsync(requested)
      return requested.map((username) => {
        const groupNickname = groupNicknames.get(username) || ''
        const contact = contactNames.get(username)
        const wechatNickname = contact?.wechatNickname || ''
        const remark = contact?.remark || ''
        return {
          m_nsUsrName: username,
          nickname: wechatNickname || groupNickname || username,
          groupNickname,
          wechatNickname,
          remark,
          // 刻意留空：Evidence 只需要 displayName。头像若将来需要，另走 lazy UI 路径，
          // 绝不让 Query Tool 为"可能显示头像"付整群 hydration 的成本。
          m_nsHeadImgUrl: ''
        }
      })
    } catch (error) {
      console.warn(`[WCDB4] async group member names failed chatroom=${chatroomId}:`, error)
      return []
    }
  }

  isGroupMemberIdsBatchAvailable(): boolean {
    return Boolean(this.wcdbGetGroupMembersBatch)
  }

  /**
   * native 批量群成员读取（`wcdb_get_group_members_batch`）。
   *
   * **只接受 `@chatroom`**：实测只要请求里混进一个 `@qy_g`，整批查询就会失败
   * （nativeCode -2001），普通群的结果也会一起丢掉。企业群成员必须走
   * bizchat 通道（`getEnterpriseGroupMembersAsync`），分流由
   * `chat-service.getGroupMemberIdsBatchAsync` 负责，这里不做静默过滤 ——
   * 免得调用方以为企业群已经被读到了。
   */
  async getGroupMemberIdsBatchAsync(
    roomIds: string[]
  ): Promise<Wcdb4GroupMemberIdsBatchItem[] | null> {
    const requestedRoomIds = Array.from(
      new Set(
        (Array.isArray(roomIds) ? roomIds : [])
          .map((roomId) => String(roomId || '').trim())
          .filter(Boolean)
      )
    )
    if (requestedRoomIds.length === 0) return []
    if (!this.wcdbGetGroupMembersBatch) return null

    try {
      const raw = await this.callJsonAsync<unknown>(
        this.wcdbGetGroupMembersBatch as unknown as KoffiAsyncFunction,
        JSON.stringify(requestedRoomIds)
      )
      return normalizeGroupMemberIdsBatch(raw, requestedRoomIds)
    } catch (error) {
      console.warn('[WCDB4] async group member ids batch failed:', error)
      return null
    }
  }

  /**
   * 将群成员接口与联系人表组装为语义明确的成员快照。
   *
   * 群昵称只接受群聊数据；微信昵称与通讯录备注只接受 contact 表。即使群成员
   * 接口返回了 nickname，也不能作为名称字段的回退，以免把通讯录备注误展示为微信昵称。
   */
  private normalizeGroupMembers(
    rows: Record<string, unknown>[],
    groupNicknames: Map<string, string>,
    contactNames: Map<string, Wcdb4ContactMemberNames>
  ): Wcdb4GroupMember[] {
    return rows.map((row) => {
      const username = this.pickString(row, [
        'username',
        'userName',
        'user_name',
        'member_username',
        'm_nsUsrName'
      ])
      const rowGroupNickname = this.pickString(row, [
        'groupNickname',
        'group_nickname',
        'displayName',
        'display_name'
      ])
      const groupNickname = groupNicknames.get(username) || rowGroupNickname
      const contact = contactNames.get(username)
      const wechatNickname = contact?.wechatNickname || ''
      const remark = contact?.remark || ''
      const avatar = this.pickString(row, [
        'avatarUrl',
        'avatar_url',
        'headImgUrl',
        'm_nsHeadImgUrl'
      ])

      if (username && avatar) this.avatarCache.set(username, avatar)

      return {
        m_nsUsrName: username,
        // nickname 是旧调用方使用的通用显示字段，保持安全的名称优先级。
        nickname: wechatNickname || groupNickname || username,
        groupNickname,
        wechatNickname,
        remark,
        m_nsHeadImgUrl: avatar
      }
    })
  }

  /**
   * 从原始群成员行提取联系人查询键，避免把空值传进 SQL IN 条件。
   */
  private groupMemberUsernames(rows: Record<string, unknown>[]): string[] {
    return rows
      .map((row) =>
        this.pickString(row, [
          'username',
          'userName',
          'user_name',
          'member_username',
          'm_nsUsrName'
        ])
      )
      .filter(Boolean)
  }

  /**
   * 为已标准化的成员补充头像缓存，不参与名称字段的回退。
   */
  private withCachedGroupMemberAvatars(members: Wcdb4GroupMember[]): Wcdb4GroupMember[] {
    return members.map((member) => ({
      ...member,
      m_nsHeadImgUrl: member.m_nsHeadImgUrl || this.avatarCache.get(member.m_nsUsrName) || ''
    }))
  }

  getGroupNicknames(chatroomId: string): Map<string, string> {
    const cached = this.groupNicknameCache.get(chatroomId)
    if (cached) return cached

    const nicknames = new Map<string, string>()
    if (!this.wcdbGetGroupNicknames || !chatroomId) return nicknames

    try {
      const rows = this.callJson<Record<string, string> | Record<string, unknown>[]>(
        (handle, outJson) => this.wcdbGetGroupNicknames!(handle, chatroomId, outJson)
      )
      this.readStringMap(rows, [
        'nickname',
        'nickName',
        'displayName',
        'display_name',
        'groupNickname',
        'group_nickname',
        'name'
      ]).forEach((nickname, username) => nicknames.set(username, nickname))
      this.groupNicknameCache.set(chatroomId, nicknames)
    } catch (error) {
      console.warn(`[WCDB4] failed to get group nicknames for ${chatroomId}:`, error)
    }

    return nicknames
  }

  private async getGroupNicknamesAsync(chatroomId: string): Promise<Map<string, string>> {
    const cached = this.groupNicknameCache.get(chatroomId)
    if (cached) return cached
    const nicknames = new Map<string, string>()
    if (!this.wcdbGetGroupNicknames || !chatroomId) return nicknames

    const rows = await this.callJsonAsync<Record<string, string> | Record<string, unknown>[]>(
      this.wcdbGetGroupNicknames as unknown as KoffiAsyncFunction,
      chatroomId
    )
    this.readStringMap(rows, [
      'nickname',
      'nickName',
      'displayName',
      'display_name',
      'groupNickname',
      'group_nickname',
      'name'
    ]).forEach((nickname, username) => nicknames.set(username, nickname))
    this.groupNicknameCache.set(chatroomId, nicknames)
    return nicknames
  }

  async getVoiceData(
    sessionId: string,
    createTime: number,
    candidates: string[],
    localId: number = 0,
    svrId: string | number = 0
  ): Promise<{ success: boolean; hex?: string; error: string }> {
    if (!this.wcdbGetVoiceData) {
      return { success: false, error: '当前 DLL 版本不支持获取语音数据' }
    }

    const handle = this.ensureHandle()
    const fn = this.wcdbGetVoiceData as unknown as KoffiAsyncFunction
    const result = await this.createTrackedNativeCall<Wcdb4VoiceDataResult>((resolve, reject) => {
      const outHex: WcdbVoidOut = [null]
      fn.async(
        handle,
        sessionId,
        createTime,
        localId,
        BigInt(svrId || 0),
        JSON.stringify(candidates),
        outHex,
        (error: unknown, code: unknown) => {
          if (error) {
            reject(error)
            return
          }
          try {
            const result = Number(code)
            if (result !== 0 || !outHex[0]) {
              resolve({ success: false, error: `获取语音数据失败: ${result}` })
              return
            }
            const hex = this.decodeHexPtr(outHex[0])
            resolve(
              hex === null
                ? { success: false, error: '解析语音数据失败' }
                : hex
                  ? { success: true, hex, error: '' }
                  : { success: false, error: '语音数据为空' }
            )
          } finally {
            this.wcdbFreeString?.(outHex[0])
          }
        }
      )
    })
    if (result.success) return result
    return (
      (await this.getVoiceDataFromMediaShards(sessionId, createTime, candidates, localId, svrId)) || result
    )
  }

  private async getVoiceDataFromMediaShards(
    sessionId: string,
    createTime: number,
    candidates: string[],
    localId: number,
    svrId: string | number
  ): Promise<Wcdb4VoiceDataResult | null> {
    if (!this.wcdbExecQuery || !sessionId) return null
    const serverId = String(svrId || 0)
    const identity = /^-?[1-9]\d*$/.test(serverId)
      ? `v.svr_id = ${serverId}`
      : Number.isSafeInteger(localId) &&
          localId > 0 &&
          Number.isSafeInteger(createTime) &&
          createTime > 0
        ? `v.local_id = ${localId} AND v.create_time = ${createTime}`
        : ''
    if (!identity) return null
    const sessions = this.uniq([sessionId, ...candidates])
      .map((name) => `'${name.replace(/'/g, "''")}'`)
      .join(',')
    const messageRoot = path.join(this.dbStoragePath, 'message')
    if (!fs.existsSync(messageRoot)) return null
    // 部分 native 版本漏读后续媒体分片；按完整消息身份查询，避免同秒语音串条。
    const shards = fs.readdirSync(messageRoot).filter((file) => /^media_\d+\.db$/.test(file)).sort()
    for (const name of shards) {
      try {
        const rows = await this.callJsonAsync<{ hex?: string }[]>(
          this.wcdbExecQuery as unknown as KoffiAsyncFunction,
          'message',
          path.join(messageRoot, name),
          `SELECT hex(v.voice_data) AS hex FROM VoiceInfo v JOIN Name2Id n ON n.rowid = v.chat_name_id WHERE n.user_name IN (${sessions}) AND ${identity} AND length(v.voice_data) > 0 LIMIT 1`
        )
        if (rows[0]?.hex) return { success: true, hex: rows[0].hex, error: '' }
      } catch (error) {
        console.warn(`[WCDB4] voice lookup failed in ${name}:`, error)
      }
    }
    return null
  }

  async getVoiceDataBatch(requests: Wcdb4VoiceDataRequest[]): Promise<Wcdb4VoiceDataResult[]> {
    if (!requests.length) return []
    if (!this.wcdbGetVoiceDataBatch) {
      return this.getVoiceDataIndividually(requests)
    }

    try {
      const rows = await this.callJsonAsync<Record<string, unknown>[]>(
        this.wcdbGetVoiceDataBatch,
        JSON.stringify(
          requests.map((request, index) => ({
            session_id: request.sessionId,
            create_time: request.createTime,
            local_id: request.localId || 0,
            svr_id: String(request.svrId || 0),
            candidates: request.candidates,
            index
          }))
        )
      )
      const byIndex = new Map(
        (Array.isArray(rows) ? rows : []).map((row) => [Number(row.index), row])
      )
      return requests.map((_, index) => {
        const row = byIndex.get(index)
        const rawHex = row?.hex ?? row?.data
        const rawSuccess = row?.success ?? row?.Success
        const hex = typeof rawHex === 'string' ? rawHex : undefined
        const success = (rawSuccess === true || Number(rawSuccess) === 1) && Boolean(hex)
        return {
          success,
          hex: success ? hex : undefined,
          error:
            typeof row?.error === 'string' && row.error
              ? row.error
              : success
                ? ''
                : '获取语音数据失败'
        }
      })
    } catch (error) {
      console.warn('[WCDB4] batch voice lookup failed, using single-item fallback:', error)
      return this.getVoiceDataIndividually(requests)
    }
  }

  private async getVoiceDataIndividually(
    requests: Wcdb4VoiceDataRequest[]
  ): Promise<Wcdb4VoiceDataResult[]> {
    const results: Wcdb4VoiceDataResult[] = []
    for (const request of requests) {
      results.push(
        await this.getVoiceData(
          request.sessionId,
          request.createTime,
          request.candidates,
          request.localId,
          request.svrId
        )
      )
    }
    return results
  }

  private decodeHexPtr(ptr: unknown): string | null {
    if (!ptr || !this.koffi) return null
    try {
      const hex = this.koffi.decode(ptr, 'char', -1)
      return typeof hex === 'string' ? hex : null
    } catch {
      return null
    }
  }

  getUsernameByMd5(md5: string): string | undefined {
    return this.getSessions().find((session) => this.md5(session.username) === md5)?.username
  }

  getAccountRoot(): string {
    return this.accountRoot
  }

  getKey(): string {
    return this.key
  }

  /** 按 (localId, createTime) 取回一条消息的原始 content。 */
  getRawMessageContent(username: string, localId: number, createTime?: number): string | null {
    if (!this.wcdbExecQuery) return null
    const targetId = Math.trunc(Number(localId) || 0)
    if (!username || targetId <= 0) return null
    const anchorTime = Math.trunc(Number(createTime) || 0)

    let stores: Wcdb4MessageStore[] = []
    try {
      stores = this.listMessageStores(username)
    } catch {
      return null
    }

    const candidates: string[] = []
    for (const store of stores) {
      const conditions = [`"local_id" = ${targetId}`]
      if (anchorTime > 0) {
        conditions.push(`"create_time" = ${anchorTime}`)
      }
      const sql = `${this.messageTableSelect(store)} WHERE ${conditions.join(' AND ')} LIMIT 5`
      let rows: Record<string, unknown>[] = []
      try {
        rows = this.executeMessageSql(store, sql)
      } catch {
        continue
      }
      for (const row of rows) {
        try {
          const message = this.normalizeMessage(row)
          if (typeof message.msgContent === 'string' && message.msgContent.trim()) {
            candidates.push(message.msgContent)
          }
        } catch {
          // 单行解析失败不影响其它分片；定位信息不全时这里本来就可能拿不到。
        }
      }
    }

    if (candidates.length === 0) return null
    candidates.sort((left, right) => right.length - left.length)
    return candidates[0]
  }

  resolveImageHardlink(md5: string): Wcdb4ImageHardlink | null {
    const normalizedMd5 = String(md5 || '')
      .trim()
      .toLowerCase()
    if (!normalizedMd5) return null

    const sqlHit = this.resolveImageHardlinkViaSql(normalizedMd5)
    if (sqlHit) return sqlHit

    if (!this.wcdbResolveImageHardlink) return null
    try {
      return this.callJson<Wcdb4ImageHardlink>((handle, outJson) =>
        this.wcdbResolveImageHardlink!(handle, normalizedMd5, this.nativeAccountRoot, outJson)
      )
    } catch (error) {
      console.warn('[WCDB4] resolve image hardlink failed:', error)
      return null
    }
  }

  async resolveImageHardlinkAsync(md5: string): Promise<Wcdb4ImageHardlink | null> {
    const normalizedMd5 = String(md5 || '')
      .trim()
      .toLowerCase()
    if (!normalizedMd5) return null

    const sqlHit = await this.resolveImageHardlinkViaSqlAsync(normalizedMd5)
    if (sqlHit) return sqlHit

    if (!this.wcdbResolveImageHardlink) return null
    try {
      return await this.callJsonAsync<Wcdb4ImageHardlink>(
        this.wcdbResolveImageHardlink as unknown as KoffiAsyncFunction,
        normalizedMd5,
        this.nativeAccountRoot
      )
    } catch (error) {
      console.warn('[WCDB4] async image hardlink resolve failed:', error)
      return null
    }
  }

  private findHardlinkDb(): string {
    const candidates = [
      path.join(this.dbStoragePath, 'hardlink', 'hardlink.db'),
      path.join(this.dbStoragePath, 'hardlink.db')
    ]
    return candidates.find((candidate) => fs.existsSync(candidate)) || ''
  }

  private buildImageHardlinkSql(normalizedMd5: string): string {
    const escaped = normalizedMd5.replace(/'/g, "''")
    return (
      `SELECT f.md5, f.type AS link_kind, f.file_name, f.file_size, f.modify_time, ` +
      `hex(f.extra_buffer) AS extra_hex, IFNULL(d1.username, '') AS dir1, IFNULL(d2.username, '') AS dir2 ` +
      `FROM image_hardlink_info_v4 f ` +
      `LEFT JOIN dir2id d1 ON d1.rowid = f.dir1 ` +
      `LEFT JOIN dir2id d2 ON d2.rowid = f.dir2 ` +
      `WHERE f.md5 = '${escaped}' OR f.file_name LIKE '${escaped}%'`
    )
  }

  /**
   * 解析 image_hardlink_info_v4.extra_buffer 中的 Protobuf 字段，提取合并转发 Rec 子目录名（如 16 位 hex 目录名）。
   */
  private decodeRecSubdirTokens(extraHex: string): string[] {
    const trimmed = String(extraHex || '').trim()
    if (!trimmed || trimmed.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(trimmed)) return []
    const buf = Buffer.from(trimmed, 'hex')
    const tokens: string[] = []
    const collectTokens = (text: string): void => {
      const matches = text.match(/[a-zA-Z0-9_-]+/g)
      if (!matches) return
      for (const token of matches) {
        if (token.trim()) tokens.push(token.trim())
      }
    }
    const isAsciiText = (slice: Buffer): boolean => {
      if (slice.length === 0) return false
      for (let i = 0; i < slice.length; i += 1) {
        if (slice[i] < 0x20 || slice[i] >= 0x7f) return false
      }
      return true
    }

    if (isAsciiText(buf)) {
      collectTokens(buf.toString('ascii'))
      return tokens
    }

    let offset = 0
    while (offset < buf.length) {
      const tag = buf[offset]
      offset += 1
      const wireType = tag & 0x07
      if (wireType === 0) {
        while (offset < buf.length && (buf[offset] & 0x80) !== 0) offset += 1
        offset += 1
      } else if (wireType === 1) {
        offset += 8
      } else if (wireType === 2) {
        let length = 0
        let shift = 0
        while (offset < buf.length) {
          const byte = buf[offset]
          offset += 1
          length |= (byte & 0x7f) << shift
          if ((byte & 0x80) === 0) break
          shift += 7
        }
        if (length < 0 || offset + length > buf.length) break
        const value = buf.subarray(offset, offset + length)
        offset += length
        if (isAsciiText(value)) {
          collectTokens(value.toString('ascii'))
        }
      } else if (wireType === 5) {
        offset += 4
      } else {
        break
      }
    }
    return tokens
  }

  private pickImageHardlinkFromRows(
    normalizedMd5: string,
    rows: Record<string, unknown>[]
  ): Wcdb4ImageHardlink | null {
    if (!Array.isArray(rows) || rows.length === 0) return null

    const candidates: Array<{
      fullPath: string
      fileName: string
      dir1: string
      dir2: string
      linkKind: number
      fileSize: number
      modifyTime: number
      exists: boolean
    }> = []

    for (const row of rows) {
      const fileName = String(row.file_name || '').trim()
      const dir1 = String(row.dir1 || '').trim()
      const dir2 = String(row.dir2 || '').trim()
      if (!fileName || !dir1 || !dir2) continue
      const linkKind = Number(row.link_kind || row.type || 0)
      const fileSize = Number(row.file_size || 0)
      const modifyTime = Number(row.modify_time || 0)
      const subdirTokens = this.decodeRecSubdirTokens(String(row.extra_hex || ''))

      const fullPath =
        linkKind === 4 && subdirTokens.length > 0
          ? path.join(this.accountRoot, 'msg', 'attach', dir1, dir2, 'Rec', subdirTokens[0], 'Img', fileName)
          : path.join(this.accountRoot, 'msg', 'attach', dir1, dir2, 'Img', fileName)

      candidates.push({
        fullPath,
        fileName,
        dir1,
        dir2,
        linkKind,
        fileSize,
        modifyTime,
        exists: fs.existsSync(fullPath)
      })
    }

    if (candidates.length === 0) return null
    candidates.sort((left, right) => {
      if (left.exists !== right.exists) return left.exists ? -1 : 1
      if (left.fileSize !== right.fileSize) return right.fileSize - left.fileSize
      return right.modifyTime - left.modifyTime
    })

    const best = candidates[0]
    if (!best.exists) return null
    return {
      success: true,
      md5: normalizedMd5,
      dir1: best.dir1,
      dir2: best.dir2,
      link_kind: best.linkKind,
      file_name: best.fileName,
      full_path: best.fullPath
    }
  }

  private resolveImageHardlinkViaSql(normalizedMd5: string): Wcdb4ImageHardlink | null {
    if (!this.wcdbExecQuery || this.handle === null) return null
    const hardlinkDb = this.findHardlinkDb()
    if (!hardlinkDb) return null
    try {
      const rows = this.callJson<Record<string, unknown>[]>((handle, outJson) =>
        this.wcdbExecQuery!(
          handle,
          'media',
          hardlinkDb,
          this.buildImageHardlinkSql(normalizedMd5),
          outJson
        )
      )
      return this.pickImageHardlinkFromRows(normalizedMd5, rows)
    } catch {
      return null
    }
  }

  private async resolveImageHardlinkViaSqlAsync(
    normalizedMd5: string
  ): Promise<Wcdb4ImageHardlink | null> {
    if (!this.wcdbExecQuery || this.handle === null) return null
    const hardlinkDb = this.findHardlinkDb()
    if (!hardlinkDb) return null
    try {
      const rows = await this.callJsonAsync<Record<string, unknown>[]>(
        this.wcdbExecQuery as unknown as KoffiAsyncFunction,
        'media',
        hardlinkDb,
        this.buildImageHardlinkSql(normalizedMd5)
      )
      return this.pickImageHardlinkFromRows(normalizedMd5, rows)
    } catch {
      return null
    }
  }

  resolveVideoHardlink(md5: string, dbPath: string): Wcdb4VideoHardlink | null {
    if (!this.wcdbResolveVideoHardlink) return null
    const normalizedMd5 = String(md5 || '')
      .trim()
      .toLowerCase()
    if (!/^[a-f0-9]{32}$/.test(normalizedMd5) || !dbPath) return null

    try {
      return this.callJson<Wcdb4VideoHardlink>((handle, outJson) =>
        this.wcdbResolveVideoHardlink!(handle, normalizedMd5, dbPath, outJson)
      )
    } catch (error) {
      console.warn('[WCDB4] resolve video hardlink failed:', error)
      return null
    }
  }

  resolveFileHardlink(md5: string): Wcdb4FileHardlink | null {
    if (!this.wcdbExecQuery || this.handle === null) return null
    const normalizedMd5 = String(md5 || '')
      .trim()
      .toLowerCase()
    if (!/^[a-f0-9]{32}$/.test(normalizedMd5)) return null

    const hardlinkDb = this.findHardlinkDb()
    if (!hardlinkDb) return null

    try {
      const escaped = normalizedMd5.replace(/'/g, "''")
      const sql =
        `SELECT f.md5, f.file_name, f.file_size, f.modify_time, ` +
        `IFNULL(d1.username, '') AS dir1, IFNULL(d2.username, '') AS dir2 ` +
        `FROM file_hardlink_info_v4 f ` +
        `LEFT JOIN dir2id d1 ON d1.rowid = f.dir1 ` +
        `LEFT JOIN dir2id d2 ON d2.rowid = f.dir2 ` +
        `WHERE lower(f.md5) = '${escaped}' ` +
        `ORDER BY f.modify_time DESC`
      const rows = this.callJson<Record<string, unknown>[]>((handle, outJson) =>
        this.wcdbExecQuery!(handle, 'media', hardlinkDb, sql, outJson)
      )
      if (!Array.isArray(rows) || rows.length === 0) return null

      const fileRoot = path.resolve(this.accountRoot, 'msg', 'file')
      if (!fs.existsSync(fileRoot)) return null
      const realRoot = fs.realpathSync(fileRoot)

      for (const row of rows) {
        const fileName = path.basename(String(row.file_name || '').trim().replace(/\\/g, '/'))
        if (!fileName) continue
        const dir1 = String(row.dir1 || '').trim()
        const dir2 = String(row.dir2 || '').trim()
        const candidates: string[] = []
        if (dir1 && dir2) candidates.push(path.resolve(realRoot, dir1, dir2, fileName))
        if (dir1) candidates.push(path.resolve(realRoot, dir1, fileName))
        candidates.push(path.resolve(realRoot, fileName))

        for (const candidate of candidates) {
          if (candidate !== realRoot && !candidate.startsWith(`${realRoot}${path.sep}`)) continue
          try {
            if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) continue
            const realPath = fs.realpathSync(candidate)
            if (realPath !== realRoot && !realPath.startsWith(`${realRoot}${path.sep}`)) continue
            const parsedSize = Number(row.file_size)
            return {
              md5: normalizedMd5,
              file_name: fileName,
              file_size: Number.isFinite(parsedSize) && parsedSize > 0 ? parsedSize : undefined,
              dir1: dir1 || undefined,
              dir2: dir2 || undefined,
              full_path: realPath
            }
          } catch {
            continue
          }
        }
      }
      return null
    } catch {
      return null
    }
  }

  resolveEmoticonCdnUrl(md5: string): string | undefined {
    if (!this.wcdbGetEmoticonCdnUrl) {
      console.warn(`[WCDB4] wcdb_get_emoticon_cdn_url unavailable for md5=${md5}`)
      return undefined
    }
    const normalizedMd5 = String(md5 || '')
      .trim()
      .toLowerCase()
    if (!/^[a-f0-9]{32}$/.test(normalizedMd5)) return undefined

    const dbPath = this.findEmoticonDb()
    if (!dbPath) {
      console.warn(`[WCDB4] emoticon.db not found for md5=${normalizedMd5}`)
      return undefined
    }

    const outUrl: WcdbVoidOut = [null]
    try {
      const result = this.wcdbGetEmoticonCdnUrl(this.ensureHandle(), dbPath, normalizedMd5, outUrl)
      if (result !== 0 || !outUrl[0] || !this.koffi) {
        console.warn(
          `[WCDB4] emoticon CDN URL lookup miss: result=${result}; md5=${normalizedMd5}; db=${dbPath}`
        )
        return undefined
      }
      const url = this.koffi.decode(outUrl[0], 'char', -1).trim()
      return url || undefined
    } catch (error) {
      console.warn('[WCDB4] resolve emoticon CDN URL failed:', error)
      return undefined
    } finally {
      this.wcdbFreeString?.(outUrl[0])
    }
  }

  md5(value: string): string {
    return crypto.createHash('md5').update(value).digest('hex')
  }

  private loadNativeLibrary(): void {
    if (this.koffi) return

    const koffi = nodeRequire('koffi') as KoffiModule
    this.koffi = koffi

    const libPath = this.findNativeLibrary()
    const libDir = path.dirname(libPath)
    console.log(
      `[WCDB4] loadNativeLibrary platform=${process.platform} arch=${process.arch} libPath=${libPath} cwd=${process.cwd()} resourcesPath=${process.resourcesPath || ''} WCDB_RESOURCES_PATH=${process.env.WCDB_RESOURCES_PATH || ''}`
    )

    // Reuse the module-level bootstrap if main.ts already performed
    // InitProtection + wcdb_init; WCDB returns -1006 if wcdb_init is called
    // twice in the same process.
    let lib: KoffiLibrary
    if (wcdbBootstrapLib) {
      console.log('[WCDB4] reusing bootstrap lib, skip koffi.load and wcdb_init')
      lib = wcdbBootstrapLib
    } else {
      const preloadLibraries =
        process.platform === 'win32'
          ? ['WCDB.dll', 'SDL2.dll']
          : process.platform === 'darwin'
            ? ['libWCDB.dylib']
            : []
      for (const name of preloadLibraries) {
        const preloadPath = path.join(libDir, name)
        if (!fs.existsSync(preloadPath)) continue
        try {
          koffi.load(preloadPath)
          console.log(`[WCDB4] preload ok ${preloadPath}`)
        } catch {
          console.warn(`[WCDB4] preload failed ${preloadPath}`)
          // Some builds resolve dependencies through the platform loader path.
        }
      }

      console.log(`[WCDB4] koffi.load begin ${libPath}`)
      lib = koffi.load(libPath)
      console.log(`[WCDB4] koffi.load ok ${libPath}`)
      this.initProtection(lib, libDir)
      const wcdbInit = lib.func('int32 wcdb_init()') as () => number
      console.log('[WCDB4] wcdb_init begin')
      const initResult = wcdbInit()
      console.log(`[WCDB4] wcdb_init rc=${initResult}`)
      if (initResult !== 0) {
        console.warn(`[WCDB4] wcdb_init 返回 ${initResult}，继续尝试 wcdb_open_account`)
      }
      wcdbBootstrapLib = lib
    }

    this.wcdbInit = lib.func('int32 wcdb_init()') as () => number
    this.wcdbShutdown = lib.func('int32 wcdb_shutdown()') as () => number
    const openAccount = lib.func(
      'int32 wcdb_open_account(const char* path, const char* key, _Out_ int64* handle)'
    ) as (sessionDbPath: string, key: string, handleOut: WcdbHandleOut) => number
    this.wcdbOpenAccount = openAccount
    this.wcdbOpenAccountAsync = openAccount as unknown as KoffiAsyncFunction
    this.wcdbFreeString = lib.func('void wcdb_free_string(void* ptr)') as (ptr: unknown) => void
    this.wcdbGetSessions = lib.func(
      'int32 wcdb_get_sessions(int64 handle, _Out_ void** outJson)'
    ) as (handle: number, outJson: WcdbVoidOut) => number
    this.wcdbGetMessages = lib.func(
      'int32 wcdb_get_messages(int64 handle, const char* username, int32 limit, int32 offset, _Out_ void** outJson)'
    ) as (
      handle: number,
      username: string,
      limit: number,
      offset: number,
      outJson: WcdbVoidOut
    ) => number
    try {
      this.wcdbGetMessageTableStats = lib.func(
        'int32 wcdb_get_message_table_stats(int64 handle, const char* sessionId, _Out_ void** outJson)'
      ) as (handle: number, username: string, outJson: WcdbVoidOut) => number
    } catch {
      this.wcdbGetMessageTableStats = null
    }
    this.wcdbGetDisplayNames = lib.func(
      'int32 wcdb_get_display_names(int64 handle, const char* usernamesJson, _Out_ void** outJson)'
    ) as (handle: number, usernamesJson: string, outJson: WcdbVoidOut) => number

    try {
      this.wcdbSetMyWxid = lib.func('int32 wcdb_set_my_wxid(int64 handle, const char* wxid)') as (
        handle: number,
        wxid: string
      ) => number
    } catch {
      this.wcdbSetMyWxid = null
    }

    try {
      this.wcdbGetAvatarUrls = lib.func(
        'int32 wcdb_get_avatar_urls(int64 handle, const char* usernamesJson, _Out_ void** outJson)'
      ) as (handle: number, usernamesJson: string, outJson: WcdbVoidOut) => number
    } catch {
      this.wcdbGetAvatarUrls = null
    }

    try {
      this.wcdbGetContactStatus = lib.func(
        'int32 wcdb_get_contact_status(int64 handle, const char* usernamesJson, _Out_ void** outJson)'
      ) as (handle: number, usernamesJson: string, outJson: WcdbVoidOut) => number
    } catch {
      this.wcdbGetContactStatus = null
    }

    try {
      this.wcdbGetHeadImageBuffers = lib.func(
        'int32 wcdb_get_head_image_buffers(int64 handle, const char* usernamesJson, _Out_ void** outJson)'
      ) as (handle: number, usernamesJson: string, outJson: WcdbVoidOut) => number
    } catch {
      this.wcdbGetHeadImageBuffers = null
    }

    try {
      this.wcdbExecQuery = lib.func(
        'int32 wcdb_exec_query(int64 handle, const char* kind, const char* path, const char* sql, _Out_ void** outJson)'
      ) as (
        handle: number,
        kind: string,
        dbPath: string,
        sql: string,
        outJson: WcdbVoidOut
      ) => number
    } catch {
      this.wcdbExecQuery = null
    }

    try {
      this.wcdbGetGroupMembers = lib.func(
        'int32 wcdb_get_group_members(int64 handle, const char* chatroomId, _Out_ void** outJson)'
      ) as (handle: number, chatroomId: string, outJson: WcdbVoidOut) => number
    } catch {
      this.wcdbGetGroupMembers = null
    }

    try {
      this.wcdbGetGroupMembersBatch = lib.func(
        'int32 wcdb_get_group_members_batch(int64 handle, const char* chatroomIdsJson, _Out_ void** outJson)'
      ) as (handle: number, chatroomIdsJson: string, outJson: WcdbVoidOut) => number
    } catch {
      this.wcdbGetGroupMembersBatch = null
    }

    try {
      this.wcdbMsgInsertSetSwitch = lib.func(
        'int32 wcdb_msg_insert_set_switch(int64 handle, const char* dbPath, const char* name, int32 enabled)'
      ) as (handle: number, dbPath: string, name: string, enabled: number) => number
    } catch {
      this.wcdbMsgInsertSetSwitch = null
    }

    try {
      this.wcdbMsgInsertGetSwitches = lib.func(
        'int32 wcdb_msg_insert_get_switches(int64 handle, const char* dbPath, _Out_ void** outJson)'
      ) as (handle: number, dbPath: string, outJson: WcdbVoidOut) => number
    } catch {
      this.wcdbMsgInsertGetSwitches = null
    }

    try {
      this.wcdbGetGroupNicknames = lib.func(
        'int32 wcdb_get_group_nicknames(int64 handle, const char* chatroomId, _Out_ void** outJson)'
      ) as (handle: number, chatroomId: string, outJson: WcdbVoidOut) => number
    } catch {
      this.wcdbGetGroupNicknames = null
    }

    try {
      this.wcdbOpenMessageCursor = lib.func(
        'int32 wcdb_open_message_cursor(int64 handle, const char* sessionId, int32 batchSize, int32 ascending, int32 beginTimestamp, int32 endTimestamp, _Out_ int64* outCursor)'
      ) as (
        handle: number,
        username: string,
        batchSize: number,
        ascending: number,
        beginTimestamp: number,
        endTimestamp: number,
        cursorOut: WcdbHandleOut
      ) => number
      this.wcdbFetchMessageBatch = lib.func(
        'int32 wcdb_fetch_message_batch(int64 handle, int64 cursor, _Out_ void** outJson, _Out_ int32* outHasMore)'
      ) as (handle: number, cursor: number, outJson: WcdbVoidOut, outHasMore: [number]) => number
      this.wcdbCloseMessageCursor = lib.func(
        'int32 wcdb_close_message_cursor(int64 handle, int64 cursor)'
      ) as (handle: number, cursor: number) => number
    } catch {
      this.wcdbOpenMessageCursor = null
      this.wcdbFetchMessageBatch = null
      this.wcdbCloseMessageCursor = null
    }

    try {
      this.wcdbGetVoiceData = lib.func(
        'int32 wcdb_get_voice_data(int64 handle, const char* sessionId, int32 createTime, int32 localId, int64 svrId, const char* candidatesJson, _Out_ void** outHex)'
      ) as (
        handle: number,
        sessionId: string,
        createTime: number,
        localId: number,
        svrId: bigint,
        candidatesJson: string,
        outHex: WcdbVoidOut
      ) => number
    } catch {
      this.wcdbGetVoiceData = null
    }

    try {
      this.wcdbGetVoiceDataBatch = lib.func(
        'int32 wcdb_get_voice_data_batch(int64 handle, const char* requestsJson, _Out_ void** outJson)'
      )
    } catch {
      this.wcdbGetVoiceDataBatch = null
    }

    try {
      this.wcdbResolveImageHardlink = lib.func(
        'int32 wcdb_resolve_image_hardlink(int64 handle, const char* md5, const char* accountDir, _Out_ void** outJson)'
      ) as (handle: number, md5: string, accountDir: string, outJson: WcdbVoidOut) => number
    } catch {
      this.wcdbResolveImageHardlink = null
    }

    try {
      this.wcdbResolveVideoHardlink = lib.func(
        'int32 wcdb_resolve_video_hardlink_md5(int64 handle, const char* md5, const char* dbPath, _Out_ void** outJson)'
      ) as (handle: number, md5: string, dbPath: string, outJson: WcdbVoidOut) => number
    } catch {
      this.wcdbResolveVideoHardlink = null
    }

    try {
      this.wcdbGetEmoticonCdnUrl = lib.func(
        'int32 wcdb_get_emoticon_cdn_url(int64 handle, const char* dbPath, const char* md5, _Out_ void** outUrl)'
      ) as (handle: number, dbPath: string, md5: string, outUrl: WcdbVoidOut) => number
    } catch {
      console.warn('[WCDB4] wcdb_get_emoticon_cdn_url symbol unavailable')
      this.wcdbGetEmoticonCdnUrl = null
    }

    try {
      this.wcdbStartMonitorPipe = lib.func('int32 wcdb_start_monitor_pipe()') as () => number
      this.wcdbStopMonitorPipe = lib.func('void wcdb_stop_monitor_pipe()') as () => void
      this.wcdbGetMonitorPipeName = lib.func(
        'int32 wcdb_get_monitor_pipe_name(_Out_ void** outName)'
      ) as (outName: WcdbVoidOut) => number
    } catch {
      console.warn('[WCDB4] monitor pipe symbols unavailable')
      this.wcdbStartMonitorPipe = null
      this.wcdbStopMonitorPipe = null
      this.wcdbGetMonitorPipeName = null
    }
  }

  private initProtection(lib: KoffiLibrary, libDir: string): void {
    const initProtection = lib.func('int32 InitProtection(const char* resourcePath)') as (
      resourcePath: string
    ) => number

    const resourceRoots = Array.from(
      new Set(
        [
          libDir,
          path.dirname(libDir),
          process.env.WCDB_RESOURCES_PATH || '',
          ...getResourceRoots()
        ].filter(Boolean)
      )
    )

    let lastCode = -1
    for (const resourceRoot of resourceRoots) {
      try {
        console.log(`[WCDB4] InitProtection call ${resourceRoot}`)
        lastCode = initProtection(resourceRoot)
        console.log(`[WCDB4] InitProtection rc=${lastCode} path=${resourceRoot}`)
        if (lastCode === 0) {
          console.log(`[WCDB4] InitProtection ok path=${resourceRoot}`)
          return
        }
      } catch (error) {
        console.warn(`[WCDB4] InitProtection exception path=${resourceRoot}`, error)
        // Try next candidate.
      }
    }

    console.warn(
      `[WCDB4] InitProtection 返回 ${lastCode}，继续尝试 wcdb_init/open; tried=${resourceRoots.join(' | ')}`
    )
  }

  private findNativeLibrary(): string {
    return Wcdb4Client.resolveNativeLibrary()
  }

  static resolveNativeLibrary(): string {
    if (process.platform === 'darwin') {
      const library = resolveWcdbLibrary()
      if (library) return library
      throw new Error('找不到当前发行版对应的 WCDB native 库')
    }
    const libName = process.platform === 'linux' ? 'libwcdb_api.so' : 'wcdb_api.dll'
    const platformDir =
      process.platform === 'win32'
          ? 'win32'
          : process.platform
    const archDir = process.arch === 'arm64' ? 'arm64' : 'x64'
    const resourceRoots = getResourceRoots()
    const candidates = [
      process.env.WCDB_DLL_PATH,
      ...resourceRoots.flatMap((root) => [
        path.join(root, 'wcdb', platformDir, archDir, libName),
        path.join(root, 'wcdb', platformDir, 'x64', libName),
        path.join(root, platformDir, libName),
        path.join(root, libName)
      ])
    ].filter(Boolean) as string[]

    const found = candidates.find((candidate) => fs.existsSync(candidate))
    if (!found) {
      throw new Error(`找不到 WCDB native 库: ${candidates.join(', ')}`)
    }
    if (process.platform === 'win32') {
      const runtimeDir = resourceRoots
        .map((root) => path.join(root, 'runtime', 'win32'))
        .find((candidate) => fs.existsSync(candidate))
      const dllDir = path.dirname(found)
      process.env.PATH = [dllDir, runtimeDir || '', process.env.PATH || '']
        .filter(Boolean)
        .join(path.delimiter)
    }
    return found
  }

  private findSessionDb(): string {
    const direct = path.join(this.dbStoragePath, 'session', 'session.db')
    if (fs.existsSync(direct)) return direct
    return this.findFile(this.dbStoragePath, 'session.db') || ''
  }

  private findEmoticonDb(): string {
    const candidates = [
      path.join(this.dbStoragePath, 'emoticon', 'emoticon.db'),
      path.join(this.dbStoragePath, 'emotion', 'emoticon.db'),
      path.join(this.nativeAccountRoot, this.wxid, 'db_storage', 'emoticon', 'emoticon.db'),
      path.join(this.nativeAccountRoot, this.wxid, 'db_storage', 'emotion', 'emoticon.db')
    ]
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate
    }
    return this.findFile(this.dbStoragePath, 'emoticon.db') || ''
  }

  private findFile(dir: string, filename: string, depth = 0): string | null {
    if (!fs.existsSync(dir) || depth > 5) return null

    const entries = fs.readdirSync(dir)
    for (const entry of entries) {
      const fullPath = path.join(dir, entry)
      if (entry.toLowerCase() === filename.toLowerCase() && fs.statSync(fullPath).isFile()) {
        return fullPath
      }
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry)
      if (fs.statSync(fullPath).isDirectory()) {
        const found = this.findFile(fullPath, filename, depth + 1)
        if (found) return found
      }
    }

    return null
  }

  private callJson<T>(call: (handle: number, outJson: WcdbVoidOut) => number): T {
    const handle = this.ensureHandle()
    const outJson: WcdbVoidOut = [null]
    const result = call(handle, outJson)
    if (result !== 0 || !outJson[0]) {
      if (isWcdbDebugEnabled()) {
        console.warn(`[WCDB4] native query rc=${result} handle=${handle}`)
      }
      throw new NativeWcdbError(result)
    }

    try {
      const json = this.koffi!.decode(outJson[0], 'char', -1)
      return JSON.parse(json) as T
    } finally {
      this.wcdbFreeString?.(outJson[0])
    }
  }

  private callJsonAsync<T>(fn: KoffiAsyncFunction, ...args: unknown[]): Promise<T> {
    const handle = this.ensureHandle()
    const outJson: WcdbVoidOut = [null]
    return this.createTrackedNativeCall<T>((resolve, reject) => {
      fn.async(handle, ...args, outJson, (error: unknown, result: unknown) => {
        if (error) {
          reject(error)
          return
        }
        const code = Number(result)
        if (code !== 0 || !outJson[0]) {
          if (isWcdbDebugEnabled()) {
            console.warn(`[WCDB4] native query(async) rc=${code} handle=${handle}`)
          }
          reject(new NativeWcdbError(code))
          return
        }
        try {
          const json = this.koffi!.decode(outJson[0], 'char', -1)
          resolve(JSON.parse(json) as T)
        } catch (decodeError) {
          reject(decodeError)
        } finally {
          this.wcdbFreeString?.(outJson[0])
        }
      })
    })
  }

  private callAsyncCode(fn: KoffiAsyncFunction, ...args: unknown[]): Promise<number> {
    return this.createTrackedNativeCall<number>((resolve, reject) => {
      fn.async(...args, (error: unknown, result: unknown) => {
        if (error) reject(error)
        else resolve(Number(result))
      })
    })
  }

  private createTrackedNativeCall<T>(
    executor: (resolve: (value: T) => void, reject: (reason?: unknown) => void) => void
  ): Promise<T> {
    if (this.closing) return Promise.reject(new Error('微信数据库正在关闭'))
    const promise = new Promise<T>(executor)
    this.nativeCallsInFlight.add(promise)
    void promise.then(
      () => this.nativeCallsInFlight.delete(promise),
      () => this.nativeCallsInFlight.delete(promise)
    )
    return promise
  }

  private ensureHandle(): number {
    if (this.closing) throw new Error('微信数据库正在关闭')
    if (!this.handle) throw new Error('微信 4.0 数据库未打开')
    return this.handle
  }

  private normalizeSession(row: Record<string, unknown>): Wcdb4Session {
    const username = this.pickString(row, [
      'username',
      'user_name',
      'userName',
      'm_nsUsrName',
      'usrName',
      'UsrName',
      'talker',
      'talker_id',
      'talkerId',
      'sessionId',
      'session_id'
    ])
    const nickname = this.pickString(row, [
      'nickname',
      'nickName',
      'displayName',
      'display_name',
      'remark',
      'm_nsNickName',
      'name'
    ])
    const wechatNickname = this.pickString(row, [
      'wechatNickname',
      'wechat_nickname',
      'nickname',
      'nickName',
      'm_nsNickName',
      'name'
    ])
    const remark = this.pickString(row, [
      'remark',
      'remarkName',
      'remark_name',
      'contactRemark',
      'contact_remark'
    ])
    const alias = this.pickString(row, ['alias', 'aliasName', 'alias_name', 'm_nsAlias'])
    const wechatId = this.pickString(row, [
      'wechatId',
      'wechat_id',
      'wechatID',
      'wxAccount',
      'wx_account',
      'account'
    ])
    const wxid = this.pickString(row, ['wxid', 'wx_id', 'internalWxid']) || username
    const legacyIdentifier = this.pickString(row, [
      'legacyIdentifier',
      'legacy_identifier',
      'originalIdentifier',
      'original_identifier',
      'originalUsername',
      'original_username',
      'initialIdentifier',
      'initial_identifier'
    ])
    const status = this.sessionStatusCache.get(username)
    return {
      username,
      nickname,
      wechatNickname,
      remark,
      alias,
      wechatId: wechatId || alias,
      wxid,
      legacyIdentifier: legacyIdentifier || undefined,
      isFolded: status?.isFolded,
      isMuted: status?.isMuted,
      raw: row
    }
  }

  private normalizeMessage(row: Record<string, unknown>): Wcdb4Message {
    const contentRaw = this.pickValue(row, [
      'message_content',
      'messageContent',
      'content',
      'msg_content',
      'msgContent',
      'WCDB_CT_message_content'
    ])
    const compressRaw = this.pickValue(row, [
      'compress_content',
      'compressContent',
      'compressed_content',
      'msg_compress_content',
      'msgCompressContent',
      'WCDB_CT_compress_content',
      'WCDB_CT_compressContent'
    ])
    const content = this.decodeMessageContent(contentRaw, compressRaw)
    const contentSender = this.extractSenderFromMessageContent(content)
    const enterpriseSource = this.parseEnterpriseSource(row)
    const sender =
      this.pickString(row, [
        'sender_username',
        'senderUsername',
        'sender',
        'fromUsername',
        'from_username',
        'WCDB_CT_sender_username'
      ]) ||
      enterpriseSource.senderId ||
      contentSender
    const createTime = this.pickNumber(row, [
      'create_time',
      'createTime',
      'msg_create_time',
      'msgCreateTime',
      'time',
      'WCDB_CT_create_time'
    ])
    const localId = this.pickString(row, [
      'local_id',
      'localId',
      'msg_local_id',
      'msgLocalId',
      'mesLocalID',
      'id'
    ])
    const serverId = this.pickString(row, [
      'server_id',
      'serverId',
      'svr_id',
      'svrId',
      'msg_svr_id',
      'msgSvrId',
      'message_id',
      'messageId',
      'new_msg_id',
      'newMsgId',
      'WCDB_CT_server_id'
    ])
    const messageType = this.pickString(row, [
      'local_type',
      'localType',
      'message_type',
      'messageType',
      'msg_type',
      'msgType',
      'type',
      'WCDB_CT_local_type'
    ])
    const rawIsSend = this.pickValue(row, [
      'computed_is_send',
      'computedIsSend',
      'is_send',
      'isSend',
      'WCDB_CT_is_send'
    ])
    const rawMesDes = this.pickValue(row, ['mesDes', 'mes_des'])
    // mesDes=0 表示本人发出，与 is_send 布尔语义相反，必须分开解析。
    const parsedIsSend =
      rawIsSend !== undefined && rawIsSend !== null
        ? this.pickBoolean(row, [
            'computed_is_send',
            'computedIsSend',
            'is_send',
            'isSend',
            'WCDB_CT_is_send'
          ])
        : rawMesDes !== undefined && rawMesDes !== null
          ? Number(rawMesDes) === 0
          : false
    const isSelfSender = sender
      ? this.getMyUsernameCandidates().some((candidate) => {
          const left = String(candidate || '')
            .trim()
            .toLowerCase()
          const right = String(sender || '')
            .trim()
            .toLowerCase()
          return Boolean(
            left &&
            right &&
            (left === right || left.startsWith(`${right}_`) || right.startsWith(`${left}_`))
          )
        })
      : false
    const isSend = isSelfSender || parsedIsSend

    return {
      mesLocalID: localId || `${createTime}-${this.md5(JSON.stringify(row))}`,
      serverId: serverId || undefined,
      mesDes: isSend ? 0 : 1,
      messageType: messageType || '1',
      msgCreateTime: String(createTime),
      msgContent: content,
      sender,
      senderNickname: sender
        ? enterpriseSource.senderNickname || this.displayNameCache.get(sender)
        : undefined,
      senderAvatar: sender ? this.avatarCache.get(sender) : undefined,
      raw: row
    }
  }

  /** 解决群里自己的消息被识别成 user */
  private extractSenderFromMessageContent(content: string): string {
    const firstLine = String(content || '')
      .split(/\r?\n/, 1)[0]
      .trim()
    if (!firstLine || firstLine.length > 128 || /[<>]/.test(firstLine)) return ''
    const candidate = firstLine.replace(/:$/, '').trim()
    if (!candidate || /\s/.test(candidate)) return ''
    if (candidate.includes('@') || candidate.startsWith('wxid_') || candidate.startsWith('gh_'))
      return candidate
    return this.getMyUsernameCandidates().includes(candidate) ? candidate : ''
  }

  /**
   * 企业微信插件的 source 列为 zstd 压缩的 XML（魔数 0xfd2fb528），
   * 其中 enterprise_info 携带发送者 user_id（格式 ww_*_<cropid>_<userid>@qy_u）、
   * user_nickname（发送者昵称）与 bizchat_id（群归属 = 完整 @qy_g）。
   * real_sender_id 指向 bizchat.db 的统一 id 空间，本库 Name2Id 联表对企业消息无效，
   * 故发送者/昵称必须从这里解析。
   */
  private parseEnterpriseSource(row: Record<string, unknown>): {
    senderId: string
    senderNickname: string
    bizChatId: string
  } {
    const sourceRaw = this.pickValue(row, [
      'source',
      'origin_source',
      'msg_source',
      'msgSource',
      'WCDB_CT_source'
    ])
    const xml = this.decodeMaybeCompressed(sourceRaw)
    if (!xml || !xml.trim().startsWith('<')) {
      return { senderId: '', senderNickname: '', bizChatId: '' }
    }
    const userId = this.extractXmlTag(xml, 'user_id')
    const userNickname = this.extractXmlTag(xml, 'user_nickname')
    const bizChatId = this.extractXmlTag(xml, 'bizchat_id')
    // 仅接受企业发送者标识（@qy_u），避免把普通 XML 源误判为企业消息。
    const senderId = userId.endsWith('@qy_u') ? userId : ''
    if (senderId && userNickname) this.displayNameCache.set(senderId, userNickname)
    return { senderId, senderNickname: userNickname, bizChatId }
  }

  private extractXmlTag(xml: string, tag: string): string {
    const match = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`))
    if (!match) return ''
    return match[1]
      .replace(/^<!\[CDATA\[/, '')
      .replace(/\]\]>$/, '')
      .trim()
  }

  private shouldHydrateSessionDisplayName(session: Wcdb4Session): boolean {
    const username = String(session.username || '').trim()
    const nickname = String(session.nickname || '').trim()
    if (!username) return false
    if (!nickname) return true
    if (nickname === username) return true
    if (nickname.endsWith('@chatroom')) return true
    if (nickname.startsWith('Group_') || nickname.startsWith('Unknown_')) return true
    return false
  }

  /**
   * 从 bizchat/bizchat.db 的 chat_group 表读取企业群真实群名（chat_name），
   * 注入 displayNameCache。native wcdbGetDisplayNames 不认识 @qy_g 会话，
   * 企业群名缺失时会被显示为 raw username，故单独走 SQL 通道补齐。
   * chat_group.group_id 即完整会话键（`ww{cropid}_{id}@qy_g`）。
   */
  /**
   * 同步解析单个企业群名（冷启动 / 同步快照路径专用）。
   *
   * 群名 hydration 是异步批量的，但 `getGroupSnapshot()` 这类同步读路径不能 await；
   * 若只读 displayNameCache，第一次调用（缓存为空）就会把 `ww...@qy_g` 当成群名。
   * 这里先查缓存，未命中时按 bizchat 通道同步取一次并回填缓存，使同步与异步两条
   * 路径的结果与调用顺序无关。
   */
  /**
   * 会话显示名的唯一解析入口：企业群名 → displayNameCache → 原始昵称 → username。
   *
   * 同步 `getSessions()` 与异步 hydration 都走这里，保证「冷启动第一次读会话列表」
   * 与「hydration 之后再读」得到同一个群名，而不是 raw `ww...@qy_g`。
   */
  private resolveSessionNickname(session: Wcdb4Session): string {
    const username = String(session.username || '')
    const enterpriseName = this.getEnterpriseGroupName(username)
    return (
      enterpriseName || this.displayNameCache.get(username) || session.nickname || username
    )
  }

  getEnterpriseGroupName(roomId: string): string {
    if (!roomId || !roomId.endsWith('@qy_g')) return ''
    const cached = this.displayNameCache.get(roomId)
    if (cached) return cached
    if (!this.wcdbExecQuery || this.enterpriseGroupNameMisses.has(roomId)) return ''
    const bizchatPath = path.join(this.dbStoragePath, 'bizchat', 'bizchat.db')
    try {
      const rows = this.callJson<Record<string, unknown>[]>((handle, outJson) =>
        this.wcdbExecQuery!(
          handle,
          'message',
          bizchatPath,
          `SELECT chat_name FROM chat_group WHERE group_id = '${roomId.replace(/'/g, "''")}'`,
          outJson
        )
      )
      const chatName = Array.isArray(rows) && rows.length > 0
        ? this.pickString(rows[0], ['chat_name', 'chatName'])
        : ''
      if (!chatName) {
        this.enterpriseGroupNameMisses.add(roomId)
        return ''
      }
      this.displayNameCache.set(roomId, chatName)
      return chatName
    } catch {
      // 群名可选；失败时调用方回退到会话昵称或 raw username。
      return ''
    }
  }

  private async hydrateEnterpriseGroupNamesAsync(usernames: string[]): Promise<void> {
    if (!this.wcdbExecQuery) return
    const groupIds = this.uniq(usernames).filter((username) => username.endsWith('@qy_g'))
    if (groupIds.length === 0) return

    const bizchatPath = path.join(this.dbStoragePath, 'bizchat', 'bizchat.db')
    const inList = groupIds.map((id) => `'${id.replace(/'/g, "''")}'`).join(',')
    try {
      const rows = await this.callJsonAsync<Record<string, unknown>[]>(
        this.wcdbExecQuery as unknown as KoffiAsyncFunction,
        'message',
        bizchatPath,
        `SELECT group_id, chat_name FROM chat_group WHERE group_id IN (${inList})`
      )
      if (!Array.isArray(rows)) return
      for (const row of rows) {
        const groupId = this.pickString(row, ['group_id', 'groupId', 'brand_user_name'])
        const chatName = this.pickString(row, ['chat_name', 'chatName'])
        if (groupId && chatName) {
          this.displayNameCache.set(groupId, chatName)
          this.enterpriseGroupNameMisses.delete(groupId)
        }
      }
    } catch {
      // 企业群名可选；读取失败时回退到 raw username，不影响消息读取。
    }
  }

  private async hydrateDisplayNamesAsync(usernames: string[]): Promise<void> {
    if (!this.wcdbGetDisplayNames) return
    const missing = this.uniq(usernames).filter((username) => !this.displayNameCache.has(username))
    if (missing.length === 0) return
    try {
      const rows = await this.callJsonAsync<Record<string, string> | Record<string, unknown>[]>(
        this.wcdbGetDisplayNames as unknown as KoffiAsyncFunction,
        JSON.stringify(missing)
      )
      this.readStringMap(rows, [
        'nickname',
        'displayName',
        'display_name',
        'remark',
        'name'
      ]).forEach((name, username) => this.displayNameCache.set(username, name))
    } catch {
      // Names are optional; usernames remain usable.
    }
  }

  private async ensureSessionDisplayNamesAsync(): Promise<void> {
    if (this.sessionDisplayNamesHydrated || !this.cachedSessions) return
    if (this.sessionDisplayNamesInFlight) return this.sessionDisplayNamesInFlight

    const generation = this.sessionCacheGeneration
    const sessions = this.cachedSessions
    const request = (async (): Promise<void> => {
      await this.hydrateEnterpriseGroupNamesAsync(
        sessions.map((session) => session.username)
      )
      await this.hydrateDisplayNamesAsync(
        sessions
          .filter((session) => this.shouldHydrateSessionDisplayName(session))
          .map((session) => session.username)
      )
      if (generation !== this.sessionCacheGeneration || this.cachedSessions !== sessions) return
      this.cachedSessions = sessions.map((session) => ({
        ...session,
        nickname: this.resolveSessionNickname(session)
      }))
      this.sessionDisplayNamesHydrated = true
    })()
    this.sessionDisplayNamesInFlight = request
    try {
      await request
    } finally {
      if (this.sessionDisplayNamesInFlight === request) this.sessionDisplayNamesInFlight = null
    }
  }

  /**
   * 企业微信群成员（bizchat 通道，同步）。
   *
   * native wcdbGetGroupMembers 只认 `@chatroom`，对 `@qy_g` 返回空。企业群成员清单
   * 存在 bizchat.db 的 `chat_group.user_list`（分号分隔的 username 文本），成员显示名
   * 存在 `user_info.user_name`。这里走既有 `wcdbExecQuery('message', bizchatPath, sql)`
   * 按路径键式开库读取，与 P1 的群名注入同源。
   */
  getEnterpriseGroupMembers(roomId: string): Wcdb4GroupMember[] | null {
    return this.readEnterpriseGroupMembers(roomId)
  }

  async getEnterpriseGroupMembersAsync(roomId: string): Promise<Wcdb4GroupMember[] | null> {
    return this.readEnterpriseGroupMembersAsync(roomId)
  }

  private readEnterpriseGroupMembers(roomId: string): Wcdb4GroupMember[] | null {
    if (!this.wcdbExecQuery || !roomId || !roomId.endsWith('@qy_g')) return null
    const bizchatPath = path.join(this.dbStoragePath, 'bizchat', 'bizchat.db')
    try {
      const groupRows = this.callJson<Record<string, unknown>[]>((handle, outJson) =>
        this.wcdbExecQuery!(
          handle,
          'message',
          bizchatPath,
          `SELECT user_list FROM chat_group WHERE group_id = '${roomId.replace(/'/g, "''")}'`,
          outJson
        )
      )
      const memberIds = this.enterpriseMemberIdsFromRows(groupRows)
      if (memberIds.length === 0) return []
      const inList = memberIds.map((id) => `'${id.replace(/'/g, "''")}'`).join(',')
      const nameRows = this.callJson<Record<string, unknown>[]>((handle, outJson) =>
        this.wcdbExecQuery!(
          handle,
          'message',
          bizchatPath,
          `SELECT user_id, user_name FROM user_info WHERE user_id IN (${inList})`,
          outJson
        )
      )
      return this.enterpriseMembersFromRows(memberIds, nameRows)
    } catch (error) {
      console.warn(`[WCDB4] enterprise group members failed groupId=${roomId}:`, error)
      return null
    }
  }

  private async readEnterpriseGroupMembersAsync(roomId: string): Promise<Wcdb4GroupMember[] | null> {
    if (!this.wcdbExecQuery || !roomId || !roomId.endsWith('@qy_g')) return null
    const bizchatPath = path.join(this.dbStoragePath, 'bizchat', 'bizchat.db')
    try {
      const groupRows = await this.callJsonAsync<Record<string, unknown>[]>(
        this.wcdbExecQuery as unknown as KoffiAsyncFunction,
        'message',
        bizchatPath,
        `SELECT user_list FROM chat_group WHERE group_id = '${roomId.replace(/'/g, "''")}'`
      )
      const memberIds = this.enterpriseMemberIdsFromRows(groupRows)
      if (memberIds.length === 0) return []
      const inList = memberIds.map((id) => `'${id.replace(/'/g, "''")}'`).join(',')
      const nameRows = await this.callJsonAsync<Record<string, unknown>[]>(
        this.wcdbExecQuery as unknown as KoffiAsyncFunction,
        'message',
        bizchatPath,
        `SELECT user_id, user_name FROM user_info WHERE user_id IN (${inList})`
      )
      return this.enterpriseMembersFromRows(memberIds, nameRows)
    } catch (error) {
      console.warn(`[WCDB4] enterprise group members failed groupId=${roomId}:`, error)
      return null
    }
  }

  private enterpriseMemberIdsFromRows(rows: Record<string, unknown>[] | null | undefined): string[] {
    if (!Array.isArray(rows) || rows.length === 0) return []
    const userList = this.pickString(rows[0], ['user_list', 'userList'])
    return this.uniq(
      userList
        .split(';')
        .map((id) => id.trim())
        .filter(Boolean)
    )
  }

  private enterpriseMembersFromRows(
    memberIds: string[],
    nameRows: Record<string, unknown>[] | null | undefined
  ): Wcdb4GroupMember[] {
    const names = new Map<string, string>()
    if (Array.isArray(nameRows)) {
      for (const row of nameRows) {
        const userId = this.pickString(row, ['user_id', 'userId', 'brand_user_name'])
        const name = this.pickString(row, ['user_name', 'userName'])
        if (userId && name) names.set(userId, name)
      }
    }
    return memberIds.map((memberId) => {
      const name = names.get(memberId) || ''
      return {
        m_nsUsrName: memberId,
        nickname: name || memberId,
        groupNickname: '',
        wechatNickname: name,
        remark: '',
        m_nsHeadImgUrl: ''
      }
    })
  }

  private hydrateAvatarUrls(usernames: string[]): void {
    const missing = this.uniq(usernames).filter((username) => !this.avatarCache.has(username))
    if (missing.length === 0) return

    if (this.wcdbGetAvatarUrls) {
      try {
        const rows = this.callJson<Record<string, string> | Record<string, unknown>[]>(
          (handle, outJson) => this.wcdbGetAvatarUrls!(handle, JSON.stringify(missing), outJson)
        )
        this.readStringMap(rows, [
          'avatarUrl',
          'avatar_url',
          'headImgUrl',
          'm_nsHeadImgUrl',
          'big_head_img_url',
          'small_head_img_url'
        ]).forEach((avatar, username) => this.avatarCache.set(username, avatar))
      } catch {
        // Try the contact database below.
      }
    }

    const stillMissing = missing.filter((username) => !this.avatarCache.has(username))
    if (stillMissing.length === 0) return

    try {
      this.readContactAvatarUrls(stillMissing).forEach((avatar, username) =>
        this.avatarCache.set(username, avatar)
      )
    } catch {
      // Avatars are optional.
    }
  }

  private async hydrateAvatarUrlsAsync(usernames: string[]): Promise<void> {
    if (!this.wcdbGetAvatarUrls) return
    const missing = this.uniq(usernames).filter((username) => !this.avatarCache.has(username))
    if (missing.length === 0) return
    try {
      const rows = await this.callJsonAsync<Record<string, string> | Record<string, unknown>[]>(
        this.wcdbGetAvatarUrls as unknown as KoffiAsyncFunction,
        JSON.stringify(missing)
      )
      this.readStringMap(rows, [
        'avatarUrl',
        'avatar_url',
        'headImgUrl',
        'm_nsHeadImgUrl',
        'big_head_img_url',
        'small_head_img_url'
      ]).forEach((avatar, username) => this.avatarCache.set(username, avatar))
    } catch {
      // Avatars are optional.
    }
  }

  /**
   * 从 contact 表读取群成员的微信昵称与通讯录备注。
   *
   * 查询失败时返回空映射：群成员快照仍可用，并由调用方回退到群昵称或 wxid；
   * 不得使用群成员接口的 nickname，因为该字段可能实际保存的是通讯录备注。
   */
  private readContactMemberNames(usernames: string[]): Map<string, Wcdb4ContactMemberNames> {
    const result = new Map<string, Wcdb4ContactMemberNames>()
    if (!this.wcdbExecQuery || usernames.length === 0) return result

    const inList = this.uniq(usernames)
      .map((username) => `'${username.replace(/'/g, "''")}'`)
      .join(',')
    if (!inList) return result

    try {
      const rows = this.callJson<Record<string, unknown>[]>((handle, outJson) =>
        this.wcdbExecQuery!(
          handle,
          'contact',
          '',
          `SELECT username, nick_name, remark FROM contact WHERE username IN (${inList})`,
          outJson
        )
      )
      return this.contactMemberNamesFromRows(rows)
    } catch {
      return result
    }
  }

  /**
   * 异步读取 contact 表的成员名称字段，语义与同步路径保持一致。
   */
  private async readContactMemberNamesAsync(
    usernames: string[]
  ): Promise<Map<string, Wcdb4ContactMemberNames>> {
    const result = new Map<string, Wcdb4ContactMemberNames>()
    if (!this.wcdbExecQuery || usernames.length === 0) return result

    const inList = this.uniq(usernames)
      .map((username) => `'${username.replace(/'/g, "''")}'`)
      .join(',')
    if (!inList) return result

    try {
      const rows = await this.callJsonAsync<Record<string, unknown>[]>(
        this.wcdbExecQuery as unknown as KoffiAsyncFunction,
        'contact',
        '',
        `SELECT username, nick_name, remark FROM contact WHERE username IN (${inList})`
      )
      return this.contactMemberNamesFromRows(rows)
    } catch {
      return result
    }
  }

  /**
   * 将 contact 查询行转换为按 wxid 索引的名称映射。
   */
  private contactMemberNamesFromRows(
    rows: Record<string, unknown>[]
  ): Map<string, Wcdb4ContactMemberNames> {
    const result = new Map<string, Wcdb4ContactMemberNames>()
    if (!Array.isArray(rows)) return result

    for (const row of rows) {
      const username = this.pickString(row, ['username', 'user_name', 'userName', 'm_nsUsrName'])
      if (!username) continue
      result.set(username, {
        wechatNickname: this.pickString(row, ['nick_name', 'nickName', 'm_nsNickName']),
        remark: this.pickString(row, ['remark', 'remark_name', 'remarkName'])
      })
    }

    return result
  }

  private contactIdentitiesFromRows(rows: Record<string, unknown>[]): Wcdb4ContactIdentity[] {
    if (!Array.isArray(rows)) return []
    return rows.flatMap((row) => {
      const username = this.pickString(row, ['username', 'user_name', 'userName', 'm_nsUsrName'])
      if (!username) return []
      const alias = this.pickString(row, ['alias', 'aliasName', 'alias_name', 'm_nsAlias'])
      const wechatId = this.pickString(row, [
        'wechatId',
        'wechat_id',
        'wechatID',
        'wxAccount',
        'wx_account',
        'account'
      ])
      const wxid = this.pickString(row, ['wxid', 'wx_id', 'internalWxid']) || username
      const legacyIdentifier = this.pickString(row, [
        'legacyIdentifier',
        'legacy_identifier',
        'originalIdentifier',
        'original_identifier',
        'originalUsername',
        'original_username',
        'initialIdentifier',
        'initial_identifier'
      ])
      return [
        {
          username,
          wechatId: wechatId || alias || undefined,
          wxid,
          legacyIdentifier: legacyIdentifier || undefined
        }
      ]
    })
  }

  private readContactAvatarUrls(usernames: string[]): Map<string, string> {
    const result = new Map<string, string>()
    if (!this.wcdbExecQuery || usernames.length === 0) return result

    const inList = this.uniq(usernames)
      .map((username) => `'${username.replace(/'/g, "''")}'`)
      .join(',')
    if (!inList) return result

    const sql = `SELECT * FROM contact WHERE username IN (${inList})`
    const rows = this.callJson<Record<string, unknown>[]>((handle, outJson) =>
      this.wcdbExecQuery!(handle, 'contact', '', sql, outJson)
    )

    if (!Array.isArray(rows)) return result

    for (const row of rows) {
      const username = this.pickString(row, ['username', 'user_name', 'userName'])
      const avatar = this.pickString(row, [
        'big_head_img_url',
        'bigHeadImgUrl',
        'bigHeadUrl',
        'big_head_url',
        'small_head_img_url',
        'smallHeadImgUrl',
        'smallHeadUrl',
        'small_head_url',
        'head_img_url',
        'headImgUrl',
        'avatar_url',
        'avatarUrl'
      ])
      if (username && avatar) result.set(username, avatar)
    }

    return result
  }

  private readStringMap(
    rows: Record<string, string> | Record<string, unknown>[],
    valueKeys: string[]
  ): Map<string, string> {
    const result = new Map<string, string>()

    if (Array.isArray(rows)) {
      for (const row of rows) {
        const username = this.pickString(row, ['username', 'userName', 'user_name', 'm_nsUsrName'])
        const value = this.pickString(row, valueKeys)
        if (username && value) result.set(username, value)
      }
      return result
    }

    for (const [username, value] of Object.entries(rows || {})) {
      if (username && value) result.set(username, String(value))
    }

    return result
  }

  private pickString(row: Record<string, unknown>, keys: string[]): string {
    for (const key of keys) {
      const value = this.pickValue(row, [key])
      if (typeof value === 'string' && value.trim()) return value.trim()
      if (typeof value === 'number' && Number.isFinite(value)) return String(value)
    }
    return ''
  }

  private pickValue(row: Record<string, unknown>, keys: string[]): unknown {
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(row, key)) return row[key]
      const foundKey = Object.keys(row).find(
        (candidate) => candidate.toLowerCase() === key.toLowerCase()
      )
      if (foundKey) return row[foundKey]
    }
    return undefined
  }

  private decodeMessageContent(messageContent: unknown, compressContent: unknown): string {
    const compressed = this.decodeMaybeCompressed(compressContent)
    if (compressed) return compressed
    return this.decodeMaybeCompressed(messageContent)
  }

  private decodeMaybeCompressed(raw: unknown): string {
    if (raw === null || raw === undefined) return ''
    if (Buffer.isBuffer(raw)) return this.decodeBinaryContent(raw)
    if (raw instanceof Uint8Array) return this.decodeBinaryContent(Buffer.from(raw))
    if (Array.isArray(raw)) return this.decodeBinaryContent(Buffer.from(raw))

    if (typeof raw === 'number') return Number.isFinite(raw) ? String(raw) : ''
    if (typeof raw !== 'string') {
      const data = (raw as { data?: unknown })?.data
      if (Array.isArray(data)) return this.decodeBinaryContent(Buffer.from(data))
      return ''
    }

    const trimmed = raw.trim()
    if (!trimmed) return ''
    if (/^[0-9]+$/.test(trimmed)) return trimmed

    if (trimmed.length > 16 && this.looksLikeHex(trimmed)) {
      try {
        const decoded = this.decodeBinaryContent(Buffer.from(trimmed, 'hex'))
        if (decoded) return decoded
      } catch {
        // Fall back to the original string below.
      }
    }

    if (trimmed.length > 16 && this.looksLikeBase64(trimmed)) {
      try {
        const decoded = this.decodeBinaryContent(Buffer.from(trimmed, 'base64'))
        if (decoded) return decoded
      } catch {
        // Fall back to the original string below.
      }
    }

    return trimmed
  }

  private decodeBinaryContent(data: Buffer): string {
    if (data.length === 0) return ''

    try {
      if (data.length >= 4 && data.readUInt32LE(0) === 0xfd2fb528) {
        const fzstd = nodeRequire('fzstd') as { decompress: (input: Buffer) => Uint8Array }
        const decompressed = fzstd.decompress(data)
        return Buffer.from(decompressed).toString('utf-8')
      }
    } catch {
      return ''
    }

    const decoded = data.toString('utf-8')
    const replacementCount = (decoded.match(/\uFFFD/g) || []).length
    if (replacementCount < decoded.length * 0.2 && this.isMostlyReadableText(decoded)) {
      return decoded.replace(/\uFFFD/g, '')
    }
    return ''
  }

  private looksLikeHex(value: string): boolean {
    return value.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(value)
  }

  private looksLikeBase64(value: string): boolean {
    if (value.length % 4 !== 0) return false
    return /^[A-Za-z0-9+/]+={0,2}$/.test(value)
  }

  private isMostlyReadableText(value: string): boolean {
    if (!value) return false
    const readable = Array.from(value).filter((char) => {
      const code = char.charCodeAt(0)
      return code === 0x09 || code === 0x0a || code === 0x0d || code >= 0x20
    }).length
    return readable / value.length > 0.85
  }

  private pickNumber(row: Record<string, unknown>, keys: string[]): number {
    for (const key of keys) {
      const value = this.pickValue(row, [key])
      const parsed =
        typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
      if (Number.isFinite(parsed)) {
        return parsed > 1e12 ? Math.floor(parsed / 1000) : Math.floor(parsed)
      }
    }
    return 0
  }

  private pickBoolean(row: Record<string, unknown>, keys: string[]): boolean {
    for (const key of keys) {
      const value = this.pickValue(row, [key])
      if (typeof value === 'boolean') return value
      if (typeof value === 'number') return value === 1
      if (typeof value === 'string') return value === '1' || value.toLowerCase() === 'true'
    }
    return false
  }

  private uniq(values: string[]): string[] {
    return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)))
  }

  getMyUsernameCandidates(): string[] {
    const rawAccountName = path.basename(this.accountRoot)
    return this.uniq([this.wxid, rawAccountName, Wcdb4Client.cleanAccountDirName(rawAccountName)])
  }

  private normalizeTimestamp(input: number): number {
    if (!input || input <= 0) return 0
    const normalized = input > 1e12 ? Math.floor(input / 1000) : Math.floor(input)
    return Math.min(Math.max(normalized, 0), 2147483647)
  }

  private quoteSqlIdentifier(identifier: string): string {
    return `"${String(identifier || '').replace(/"/g, '""')}"`
  }
}
