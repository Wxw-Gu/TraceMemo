import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'node:child_process'
import {
  INDEX_STORAGE_IMAGE_TEXT_DIR,
  INDEX_STORAGE_KNOWLEDGE_DIR,
  INDEX_STORAGE_MARKER_APP,
  INDEX_STORAGE_MARKER_FILE,
  INDEX_STORAGE_ROOT_DIR_NAME,
  type IndexStorageAvailability,
  type IndexStorageDiskSpace,
  type IndexStorageFailure,
  type IndexStorageLocationKind,
  type IndexStorageUsage
} from '../../shared/index-storage'

/**
 * 索引存储位置的**唯一**路径解析入口（Issue #86）。
 *
 * 为什么必须是唯一入口：`knowledge` 与 `image-text-index` 原先在 4 个地方各自
 * `join(userData, ...)` —— knowledge-service、cache-service、index.ts 的
 * imageTextIndexService.bind、以及容量统计。任何一处漏改，用户就会得到
 * 「迁移成功了但搜索还是旧的」这种最难查的分裂状态。
 */

export interface IndexStorageLayoutInput {
  userDataPath: string
  /** settings.indexStorageRoot；空串 / 空白 = 使用默认位置。 */
  configuredRoot?: string | null
}

export interface IndexStorageLayout {
  kind: IndexStorageLocationKind
  root: string
  knowledgeRoot: string
  imageTextRoot: string
  availability: IndexStorageAvailability
  availabilityDetail?: string
  /** 是否可以把索引目录建在该位置（不可用时为 false，服务应停摆而不是回退）。 */
  usable: boolean
}

function normalizeRoot(value: string | null | undefined): string {
  return String(value ?? '').trim()
}

export function knowledgeRootOf(root: string): string {
  return path.join(root, INDEX_STORAGE_KNOWLEDGE_DIR)
}

export function imageTextRootOf(root: string): string {
  return path.join(root, INDEX_STORAGE_IMAGE_TEXT_DIR)
}

/**
 * 判断目录可用性。
 *
 * 刻意**不**在这里创建目录：`missing` 必须是可观测状态，而不是被一次 mkdir
 * 掩盖掉。真正创建目录只发生在迁移提交与用户显式操作里。
 */
export function inspectRootAvailability(root: string): {
  availability: IndexStorageAvailability
  detail?: string
} {
  let stat: fs.Stats
  try {
    stat = fs.statSync(root)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EACCES' || code === 'EPERM') {
      return { availability: 'permission-denied', detail: '没有访问该目录的权限' }
    }
    return { availability: 'missing', detail: '目录不存在或所在磁盘未连接' }
  }
  if (!stat.isDirectory()) {
    return { availability: 'not-directory', detail: '该路径不是目录' }
  }
  try {
    fs.accessSync(root, fs.constants.W_OK)
  } catch {
    return { availability: 'permission-denied', detail: '目录不可写' }
  }
  return { availability: 'available' }
}

export function resolveIndexStorageLayout(input: IndexStorageLayoutInput): IndexStorageLayout {
  const userDataPath = path.resolve(input.userDataPath)
  const configured = normalizeRoot(input.configuredRoot)
  if (!configured) {
    return {
      kind: 'default',
      root: userDataPath,
      knowledgeRoot: knowledgeRootOf(userDataPath),
      imageTextRoot: imageTextRootOf(userDataPath),
      availability: 'available',
      usable: true
    }
  }
  const root = path.resolve(configured)
  const inspected = inspectRootAvailability(root)
  return {
    kind: root === userDataPath ? 'default' : 'custom',
    root,
    knowledgeRoot: knowledgeRootOf(root),
    imageTextRoot: imageTextRootOf(root),
    availability: inspected.availability,
    ...(inspected.detail ? { availabilityDetail: inspected.detail } : {}),
    usable: inspected.availability === 'available'
  }
}

/** Windows 上路径比较必须忽略大小写与尾部分隔符，否则 `D:\A` 与 `d:\a\` 会被当成两个目录。 */
export function isSamePath(first: string, second: string): boolean {
  const a = path.resolve(first)
  const b = path.resolve(second)
  /*
   * 顺序是「先看真实身份，再退回字符串比较」：
   * 1. 两边都存在 → 用 dev + ino。这是唯一能穿过挂载别名、硬链接与**大小写差异**的判据
   *    （`/Volumes/SSD/x` 与 `/volumes/ssd/x` 在默认 APFS 上是同一个目录）。
   * 2. 有一边还不存在（目标目录尚未创建）→ Windows / macOS 按大小写不敏感比较。
   *
   * macOS 必须走第 1 条：APFS 默认大小写不敏感，而 `path.relative` 是大小写敏感的。
   * 只靠字符串会得出"两个目录不一样"的错误结论，最坏的后果是允许把索引
   * "迁移到它自己身上"，然后 copyTree 往源目录里无限复制。
   */
  try {
    const statA = fs.statSync(a)
    const statB = fs.statSync(b)
    if (statA.ino !== 0 && statA.dev === statB.dev && statA.ino === statB.ino) return true
    // 两边都真实存在且 inode 不同 → 确定是两个不同的目录，不必再猜字符串。
    return false
  } catch {
    // 有一边不存在：只能靠字符串规则。
  }
  if (process.platform === 'win32' || process.platform === 'darwin') {
    return a.toLowerCase() === b.toLowerCase()
  }
  return a === b
}

/** `child` 是否等于 `parent` 或位于其下。用 `path.relative` 而不是字符串前缀，避免 `D:\A` 命中 `D:\AB`。 */
function relativeIsInside(relative: string): boolean {
  if (relative === '') return true
  if (relative === '..') return false
  if (relative.startsWith(`..${path.sep}`)) return false
  return !path.isAbsolute(relative)
}

export function isInsidePath(child: string, parent: string): boolean {
  const resolvedChild = path.resolve(child)
  const resolvedParent = path.resolve(parent)
  if (relativeIsInside(path.relative(resolvedParent, resolvedChild))) return true
  /*
   * macOS 兜底：`path.relative` 在 POSIX 上大小写敏感，而默认 APFS 不是。
   * 判定为"不在里面"时再折叠大小写比一次 —— 宁可多拦一次，也不要放过
   * `/Volumes/SSD/a` 与 `/volumes/ssd/A` 这种同一目录的嵌套逃逸。
   */
  if (process.platform === 'win32' || process.platform === 'darwin') {
    return relativeIsInside(
      path.relative(resolvedParent.toLowerCase(), resolvedChild.toLowerCase())
    )
  }
  return false
}

/**
 * 解析真实路径后再判嵌套（穿过符号链接、junction 与挂载别名）。
 *
 * 用户选的外置盘目录完全可能是指向用户主目录的链接：
 * 纯字符串判定会认为"毫不相干"，实际是同一棵树 —— 那样清理旧副本时就会删到自己。
 */
export function isInsideRealPath(child: string, parent: string): boolean {
  return isInsidePath(realpathOfNearestExisting(child), realpathOfNearestExisting(parent))
}

/** 取最近一个存在的祖先的真实路径，用于在目标尚未创建时也能做符号链接逃逸判定。 */
export function realpathOfNearestExisting(target: string): string {
  let current = path.resolve(target)
  /*
   * 不存在的部分必须原样拼回去。
   *
   * 早期实现只返回"最近一个存在的祖先"的真实路径 —— 目标目录还没创建时，
   * `D:\TraceMemo-Indexes` 会被解析成 `D:\`，于是"是否在某目录内"的判定变成
   * 几乎恒真。迁移目标恰恰经常还不存在，这个尾巴不能丢。
   */
  const missing: string[] = []
  for (let depth = 0; depth < 64; depth += 1) {
    try {
      const real = fs.realpathSync.native(current)
      return missing.length > 0 ? path.join(real, ...missing.reverse()) : real
    } catch {
      const parent = path.dirname(current)
      if (parent === current) break
      missing.push(path.basename(current))
      current = parent
    }
  }
  return path.resolve(target)
}

function isNetworkPath(input: string): boolean {
  // `\\server\share`（Windows UNC）与 POSIX 的 `//host/share`。
  if (input.startsWith('\\\\') || input.startsWith('//')) return true
  // 盘符形式的映射网络驱动器无法可靠识别，按本地盘处理（文档里已声明不支持 NAS）。
  return false
}

function protectedRoots(): string[] {
  const roots = new Set<string>()
  const push = (value: string | undefined): void => {
    const normalized = String(value ?? '').trim()
    if (!normalized) return
    roots.add(path.resolve(normalized))
  }
  push(os.homedir())
  push(os.tmpdir())
  if (process.platform === 'win32') {
    push(process.env['SystemRoot'])
    push(process.env['windir'])
    push(process.env['ProgramFiles'])
    push(process.env['ProgramFiles(x86)'])
    push(process.env['ProgramData'])
    push(path.join(os.homedir(), 'AppData'))
    push(path.join(process.env['SystemRoot'] || 'C:\\Windows', 'System32'))
  } else {
    push('/System')
    push('/Library')
    push('/Applications')
    push('/usr')
    push('/etc')
    push('/var')
    push('/bin')
    push('/sbin')
    // 刻意不把 /Volumes 整棵子树列入保护：macOS 的外置盘就挂在这里，
    // 而「本地外置盘」正是本功能要支持的存储位置。
  }
  return Array.from(roots)
}

export interface ValidateTargetInput {
  /** 用户在原生目录选择框里选的父目录。 */
  parentDirectory: string
  userDataPath: string
  /** 当前生效的索引根。 */
  currentRoot: string
  /** 微信原始数据根（settings.dbRoot / imageKeyRoot），禁止把索引放进微信目录里。 */
  wechatRoots?: string[]
  /** 仅测试注入：替换系统保护目录列表（生产环境不传，走默认列表）。 */
  protectedRoots?: string[]
  /** 仅测试注入：替换文件系统探测（macOS 的挂载表在 Windows 上造不出来）。 */
  filesystem?: (target: string) => FilesystemKind
}

export interface ValidatedTarget {
  parentDirectory: string
  targetRoot: string
  /** 目标根是否本来就已经存在（存在则要求是空的或带 TraceMemo 标记）。 */
  existed: boolean
}

/**
 * 把用户选的「父目录」解析成**专用索引目录**：
 * 用户选 `D:\` 或 `D:\Data`，实际使用 `D:\TraceMemo-Indexes` / `D:\Data\TraceMemo-Indexes`。
 *
 * 绝不让用户把 `D:\` 或 `D:\我的资料` 直接当成可递归删除的索引根 —— 那正是
 * 一次误清理就能删掉别人整块盘的经典事故。
 */
export function resolveDedicatedTargetRoot(parentDirectory: string): string {
  const parent = path.resolve(parentDirectory)
  if (path.basename(parent).toLowerCase() === INDEX_STORAGE_ROOT_DIR_NAME.toLowerCase()) {
    return parent
  }
  return path.join(parent, INDEX_STORAGE_ROOT_DIR_NAME)
}

export function validateIndexStorageTarget(
  input: ValidateTargetInput
): { ok: true; value: ValidatedTarget } | IndexStorageFailure {
  const raw = String(input.parentDirectory ?? '').trim()
  if (!raw) {
    return { ok: false, code: 'EMPTY_PATH', error: '请选择索引存储位置' }
  }
  if (!path.isAbsolute(raw)) {
    return { ok: false, code: 'NOT_ABSOLUTE', error: '请选择绝对路径' }
  }
  if (isNetworkPath(raw)) {
    return {
      ok: false,
      code: 'NETWORK_PATH',
      error: '暂不支持网络共享或 NAS 目录',
      hint: 'SQLite 的 WAL 在网络文件系统上不可靠，请选择本地磁盘或本地外置磁盘。'
    }
  }
  const parent = path.resolve(raw)
  const parentParsed = path.parse(parent)
  if (parentParsed.root === parent) {
    return {
      ok: false,
      code: 'DRIVE_ROOT',
      error: '不能直接使用磁盘根目录',
      hint: '请选择磁盘下的一个文件夹，TraceMemo 会在其中创建专用索引目录。'
    }
  }
  const userData = path.resolve(input.userDataPath)
  const currentRoot = path.resolve(input.currentRoot)

  for (const guarded of input.protectedRoots ?? protectedRoots()) {
    if (isSamePath(parent, guarded) || isInsidePath(parent, guarded)) {
      return {
        ok: false,
        code: 'PROTECTED_PATH',
        error: '该位置属于系统或用户目录，不能作为索引存储位置',
        hint: '请选择另一块磁盘下的自定义文件夹。'
      }
    }
  }
  if (isInsidePath(parent, userData) || isSamePath(parent, userData)) {
    return {
      ok: false,
      code: 'INSIDE_USER_DATA',
      error: '不能把索引放在应用数据目录内部',
      hint: '索引位置的意义是把数据搬出应用数据目录，放进去等于没搬。'
    }
  }
  for (const wechatRoot of input.wechatRoots ?? []) {
    const trimmed = String(wechatRoot ?? '').trim()
    if (!trimmed) continue
    const resolved = path.resolve(trimmed)
    if (isSamePath(parent, resolved) || isInsidePath(parent, resolved)) {
      return {
        ok: false,
        code: 'INSIDE_WECHAT_DATA',
        error: '不能把索引放进微信原始数据目录',
        hint: '微信目录由微信自己管理，混放会让原始数据面临风险。'
      }
    }
  }
  // 目标与源互相嵌套 = 复制自己进自己，或者清理旧副本时删到新副本。
  // 用真实路径判定：macOS 上外置盘目录很可能是指向用户主目录的链接，
  // 纯字符串会认为两者无关，而它们其实是同一棵树。
  if (isInsideRealPath(parent, currentRoot) || isInsideRealPath(currentRoot, parent)) {
    return {
      ok: false,
      code: 'NESTED_WITH_SOURCE',
      error: '目标位置与当前索引目录存在嵌套关系',
      hint: '请选择与当前索引目录互不包含的位置。'
    }
  }

  const targetRoot = resolveDedicatedTargetRoot(parent)
  if (isSamePath(targetRoot, currentRoot)) {
    return { ok: false, code: 'NESTED_WITH_SOURCE', error: '索引已经在这个位置了' }
  }

  let existed = false
  try {
    const lstat = fs.lstatSync(targetRoot)
    existed = true
    if (lstat.isSymbolicLink()) {
      return {
        ok: false,
        code: 'SYMLINK',
        error: '目标目录是符号链接或 junction',
        hint: '为避免路径逃逸，请直接在本地磁盘上选择目录。'
      }
    }
    if (!lstat.isDirectory()) {
      return { ok: false, code: 'NOT_A_DIRECTORY', error: '目标路径已存在且不是目录' }
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') {
      return {
        ok: false,
        code: 'UNKNOWN',
        error: `无法检查目标目录：${error instanceof Error ? error.message : String(error)}`
      }
    }
    existed = false
  }

  // 父目录必须真实存在（不让用户在盘符不存在的路径上建索引）。
  if (!fs.existsSync(parent)) {
    return {
      ok: false,
      code: 'TARGET_UNAVAILABLE',
      error: '所选目录不存在或磁盘未连接',
      hint: '外置磁盘请先连接，再重新选择。'
    }
  }

  // 符号链接逃逸：父目录本身可能是指向别处的链接。
  // 网络卷（macOS 的 SMB/NFS 挂在 /Volumes 下，前缀判断拦不住）。
  const filesystem = (input.filesystem ?? describeFilesystem)(parent)
  if (filesystem.network) {
    return {
      ok: false,
      code: 'NETWORK_PATH',
      error: `暂不支持网络文件系统（${filesystem.fsType}）`,
      hint: 'SQLite 的 WAL 与文件锁在网络盘上不可靠，请选择本地磁盘或本地外置磁盘。'
    }
  }

  const realParent = realpathOfNearestExisting(parent)
  const realTargetParent = realpathOfNearestExisting(path.dirname(targetRoot))
  if (!isSamePath(realParent, realTargetParent) && !isInsidePath(realTargetParent, realParent)) {
    return {
      ok: false,
      code: 'SYMLINK',
      error: '目标路径解析后越过了所选目录',
      hint: '请选择普通本地目录，不要使用符号链接或 junction。'
    }
  }

  if (existed) {
    const marker = readIndexRootMarker(targetRoot)
    let entries: string[] = []
    try {
      entries = fs.readdirSync(targetRoot).filter((name) => name !== INDEX_STORAGE_MARKER_FILE)
    } catch (error) {
      return {
        ok: false,
        code: 'UNKNOWN',
        error: `无法读取目标目录：${error instanceof Error ? error.message : String(error)}`
      }
    }
    if (!marker && entries.length > 0) {
      return {
        ok: false,
        code: 'OCCUPIED',
        error: '目标目录已有其他内容',
        hint: `请选择空目录，或确认该目录确实是 TraceMemo 的索引目录。`
      }
    }
  }

  return { ok: true, value: { parentDirectory: parent, targetRoot, existed } }
}

export interface IndexRootMarker {
  app: string
  createdAt: number
  schema: 1
  /** 用于清理前二次确认「这个目录确实属于本应用」。 */
  owner: 'index-storage'
  /**
   * 存储实例身份：每次迁移提交生成一个新 UUID。
   *
   * 为什么不能只看路径：`D:` 完全可能是另一块盘。只靠"目录存在"判断，
   * 换盘后会把别人（或上一台机器）的旧索引当成自己的当前索引用起来。
   */
  instanceId: string
  /** 写入时的卷设备号，用于识别"同盘符换了磁盘"。 */
  deviceId: string
}

export function readIndexRootMarker(root: string): IndexRootMarker | null {
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.join(root, INDEX_STORAGE_MARKER_FILE), 'utf8')
    ) as Partial<IndexRootMarker>
    if (raw?.app !== INDEX_STORAGE_MARKER_APP || raw?.owner !== 'index-storage') return null
    return {
      app: INDEX_STORAGE_MARKER_APP,
      owner: 'index-storage',
      schema: 1,
      createdAt: Number(raw.createdAt ?? 0),
      // 旧版本写的标记没有这两项：视为"未绑定身份"，由调用方决定是否重新绑定。
      instanceId: String(raw.instanceId ?? ''),
      deviceId: String(raw.deviceId ?? '')
    }
  } catch {
    return null
  }
}

/** 卷设备号（Windows 是卷序列号类标识，POSIX 是 dev）。用于识别换盘。 */
export function describeDeviceId(target: string): string {
  try {
    return String(fs.statSync(target).dev ?? '')
  } catch {
    return ''
  }
}

export function writeIndexRootMarker(
  root: string,
  options: { now?: number; instanceId: string } = { instanceId: '' }
): void {
  fs.mkdirSync(root, { recursive: true })
  const marker: IndexRootMarker = {
    app: INDEX_STORAGE_MARKER_APP,
    owner: 'index-storage',
    schema: 1,
    createdAt: options.now ?? Date.now(),
    instanceId: options.instanceId,
    deviceId: describeDeviceId(root)
  }
  const target = path.join(root, INDEX_STORAGE_MARKER_FILE)
  const temp = `${target}.tmp`
  fs.writeFileSync(temp, `${JSON.stringify(marker, null, 2)}\n`, 'utf8')
  fs.renameSync(temp, target)
}

/** 写探针：权限位说可写不等于真能写（Windows 上 ACL 与只读盘符都会骗人）。 */
export function probeWritable(directory: string): boolean {
  const probe = path.join(directory, `.tracememo-write-probe-${process.pid}-${Date.now()}`)
  try {
    fs.mkdirSync(directory, { recursive: true })
    fs.writeFileSync(probe, 'ok', 'utf8')
    fs.unlinkSync(probe)
    return true
  } catch {
    try {
      fs.unlinkSync(probe)
    } catch {
      // 探针没建起来或者已经删掉，忽略。
    }
    return false
  }
}

export function getDiskSpace(targetPath: string): IndexStorageDiskSpace | null {
  try {
    const stats = fs.statfsSync(targetPath)
    const blockSize = Number(stats.bsize ?? 0)
    return {
      path: targetPath,
      totalBytes: Number(stats.blocks ?? 0) * blockSize,
      freeBytes: Number(stats.bavail ?? stats.bfree ?? 0) * blockSize
    }
  } catch {
    return null
  }
}

export function measureDirectory(directory: string): { bytes: number; files: number } {
  if (!fs.existsSync(directory)) return { bytes: 0, files: 0 }
  let bytes = 0
  let files = 0
  const walk = (current: string, depth: number): void => {
    if (depth > 12) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const target = path.join(current, entry.name)
      if (entry.isDirectory()) {
        walk(target, depth + 1)
      } else if (entry.isFile()) {
        try {
          bytes += fs.statSync(target).size
          files += 1
        } catch {
          // 文件在扫描过程中消失（迁移清理），忽略。
        }
      }
    }
  }
  walk(directory, 0)
  return { bytes, files }
}

export function measureIndexUsage(layout: { knowledgeRoot: string; imageTextRoot: string }): IndexStorageUsage {
  const knowledge = measureDirectory(layout.knowledgeRoot)
  const imageText = measureDirectory(layout.imageTextRoot)
  return {
    knowledgeBytes: knowledge.bytes,
    knowledgeFiles: knowledge.files,
    imageTextBytes: imageText.bytes,
    imageTextFiles: imageText.files,
    totalBytes: knowledge.bytes + imageText.bytes
  }
}

/* ---------------------------------------------------------------- 文件系统类型 */

/** 账号目录名：32 位十六进制（accountId 的 sha256 前缀）。 */
const ACCOUNT_SEGMENT = /^[a-f0-9]{32}$/

export interface MountEntry {
  mountPoint: string
  fsType: string
  source: string
}

export interface FilesystemKind {
  fsType: string | null
  /** 网络/云同步类文件系统：SQLite 的 WAL 与文件锁在其上不可靠。 */
  network: boolean
}

/** `mount` 输出里必须拒绝的类型（macOS 的 SMB/NFS/AFP/WebDAV 都挂成普通目录）。 */
const NETWORK_FILESYSTEMS = new Set([
  'smbfs',
  'smb',
  'cifs',
  'nfs',
  'nfs4',
  'afpfs',
  'webdav',
  'osxfuse',
  'macfuse',
  'fuse.sshfs',
  'sshfs',
  '9p',
  'davfs'
])

/**
 * 解析 `mount` 输出。
 *
 * 交给纯函数是为了能在 Windows 上跑 macOS 的用例 —— 不然这段逻辑只能靠
 * "上了 Mac 才知道"来验证，而它决定的是"会不会把 SQLite 放上 NAS"。
 */
export function parseMountTable(text: string): MountEntry[] {
  const entries: MountEntry[] = []
  for (const line of text.split(/\r?\n/)) {
    // 形如：`//me@nas/Share on /Volumes/Share (smbfs, nodev, nosuid)`
    //      `/dev/disk3s1 on / (apfs, local, journaled)`
    const match = /^(.+?) on (.+?) \(([^)]*)\)\s*$/.exec(line.trim())
    if (!match) continue
    const fsType = String(match[3]).split(',')[0]?.trim().toLowerCase() ?? ''
    if (!fsType) continue
    entries.push({
      source: match[1].trim(),
      mountPoint: match[2].trim(),
      fsType
    })
  }
  return entries
}

/** 取覆盖该路径的最长挂载点（嵌套挂载时决定真实所在卷）。 */
export function resolveMountEntry(
  target: string,
  entries: MountEntry[]
): MountEntry | null {
  const resolved = path.resolve(target)
  let best: MountEntry | null = null
  for (const entry of entries) {
    if (!isInsidePath(resolved, entry.mountPoint)) continue
    if (!best || entry.mountPoint.length > best.mountPoint.length) best = entry
  }
  return best
}

function readMountTable(): MountEntry[] {
  try {
    if (process.platform === 'darwin') {
      // 用挂载表而不是路径前缀：macOS 的 SMB/NFS 与本地外置盘都在 /Volumes 下。
      return parseMountTable(execFileSync('mount', [], { encoding: 'utf8' }))
    }
    if (process.platform === 'linux') {
      return parseMountTable(
        fs
          .readFileSync('/proc/mounts', 'utf8')
          .split(/\r?\n/)
          .map((line) => {
            const parts = line.split(' ')
            // /proc/mounts 是 `src mountpoint fstype opts 0 0`
            return parts.length >= 3
              ? `${parts[0].replace(/\\040/g, ' ')} on ${parts[1].replace(/\\040/g, ' ')} (${parts[2]})`
              : ''
          })
          .join('\n')
      )
    }
  } catch {
    // 拿不到挂载表时不做网络卷判定：宁可让校验阶段兜住，也不要误拒本地磁盘。
  }
  return []
}

/**
 * 判断目标所在文件系统。
 *
 * Windows 的 UNC 路径在 `isNetworkPath` 里已经拦掉了；macOS 的外置盘与 NAS
 * 都长成 `/Volumes/xxx`，只能靠挂载表区分 —— 这正是第一版"只支持本地磁盘"
 * 在 macOS 上必须补的一刀。
 */
/** 解析 net use 输出中的本地盘符。 */
export function parseNetUseDrives(text: string): string[] {
  const drives = new Set<string>()
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:OK|Unavailable)\s+([A-Za-z]:)\s+(\\\\|$)/.exec(line)
    if (match) drives.add(match[1].toUpperCase())
  }
  return Array.from(drives)
}

function readNetworkDrives(): string[] {
  try {
    // cmd.exe 只在 Windows 分支调用；输出是系统当前真实映射表，不依赖 realpath 行为。
    return parseNetUseDrives(
      execFileSync('cmd.exe', ['/c', 'net use'], { encoding: 'utf8', timeout: 5000 })
    )
  } catch {
    return []
  }
}

export function describeFilesystem(target: string): FilesystemKind {
  if (process.platform === 'win32') {
  /* realpath 与 net use 两道判据：映射盘不一定会解析成 UNC。 */
    try {
      const resolved = fs.realpathSync.native(target)
      if (/^\\\\/.test(resolved)) {
        return { fsType: 'unc', network: true }
      }
    } catch {
      // 解析不出来时继续走映射表与 UNC 前缀检查。
    }
    const parsed = path.parse(path.resolve(target))
    const drive = parsed.root.toUpperCase()
    if (/^[A-Z]:\\?$/.test(drive) && readNetworkDrives().includes(drive.slice(0, 2))) {
      return { fsType: 'mapped-drive', network: true }
    }
    return { fsType: null, network: false }
  }
  const entry = resolveMountEntry(target, readMountTable())
  if (!entry) return { fsType: null, network: false }
  return {
    fsType: entry.fsType,
    network: NETWORK_FILESYSTEMS.has(entry.fsType)
  }
}

/**
 * 目录归属校验：只认「一个或多个 32 位十六进制子目录 + 每个子目录里那个固定库名」。
 *
 * 用户完全可能把索引根选在一个已经有别的东西的目录里（比如手动拷过备份）。
 * 只要出现一个不认识的条目，就整体拒绝 —— 宁可让用户手动删，也不做"尽力删"。
 */
export function assertOwnedIndexDirectory(
  directory: string,
  expectedDatabaseName: string
): { ok: true } | IndexStorageFailure {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true })
  } catch (error) {
    return {
      ok: false,
      code: 'PROTECTED_PATH',
      error: `无法读取目录：${error instanceof Error ? error.message : String(error)}`
    }
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !ACCOUNT_SEGMENT.test(entry.name)) {
      return {
        ok: false,
        code: 'PROTECTED_PATH',
        error: `目录 ${directory} 中存在不属于索引的条目（${entry.name}），已阻止删除`
      }
    }
    const accountDir = path.join(directory, entry.name)
    let files: string[]
    try {
      files = fs.readdirSync(accountDir)
    } catch {
      continue
    }
    for (const file of files) {
      const allowed = file === expectedDatabaseName || file === `${expectedDatabaseName}-wal` || file === `${expectedDatabaseName}-shm`
      if (!allowed) {
        return {
          ok: false,
          code: 'PROTECTED_PATH',
          error: `账号目录 ${entry.name} 中存在意外文件（${file}），已阻止删除`
        }
      }
    }
  }
  return { ok: true }
}
