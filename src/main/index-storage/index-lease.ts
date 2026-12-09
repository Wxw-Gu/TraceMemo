import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

/**
 * 索引写租约：writer 表示实例正在使用索引，exclusive 由迁移独占。
 * 迁移要求没有活着的 writer；迁移期间 writer 必须放弃打开索引。
 */

const LEASE_DIR = '.tracememo-lease'
const WRITER_PREFIX = 'writer-'
const EXCLUSIVE_FILE = 'exclusive.json'
const STALE_MS = 30_000

export interface IndexLeaseDeps {
  root: string
  /** 显式指定租约目录（目标索引根尚未启用时，用 userData 下的旁路目录占位）。 */
  leaseDir?: string
  now?: () => number
  isProcessAlive?: (pid: number) => boolean
  staleMs?: number
}

interface LeaseRecord {
  pid: number
  startedAt: number
}

export type LeaseAcquireResult =
  | { ok: true }
  | { ok: false; reason: 'exclusive' | 'writers'; holders: number[] }

function defaultIsProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export class IndexLease {
  private readonly now: () => number
  private readonly isAlive: (pid: number) => boolean
  private readonly staleMs: number
  private readonly dir: string

  constructor(deps: IndexLeaseDeps) {
    this.now = deps.now ?? (() => Date.now())
    this.isAlive = deps.isProcessAlive ?? defaultIsProcessAlive
    this.staleMs = deps.staleMs ?? STALE_MS
    this.dir = deps.leaseDir ?? path.join(deps.root, LEASE_DIR)
  }

  private ensureDir(): boolean {
    try {
      fs.mkdirSync(this.dir, { recursive: true })
      return true
    } catch {
      // 索引根不可写（拔盘/只读）时租约不可用：调用方按"无法确认"处理，不要假装独占。
      return false
    }
  }

  private isFresh(filePath: string, record: LeaseRecord): boolean {
    if (!this.isAlive(record.pid)) return false
    try {
      const age = this.now() - fs.statSync(filePath).mtimeMs
      return age <= this.staleMs
    } catch {
      return false
    }
  }

  private readRecord(filePath: string): LeaseRecord | null {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<LeaseRecord>
      const pid = Number(raw?.pid ?? 0)
      if (!Number.isInteger(pid) || pid <= 0) return null
      return { pid, startedAt: Number(raw?.startedAt ?? 0) }
    } catch {
      return null
    }
  }

  private writeRecord(filePath: string): boolean {
    try {
      const payload = JSON.stringify({ pid: process.pid, startedAt: this.now() })
      const fd = fs.openSync(filePath, 'w')
      try {
        fs.writeFileSync(fd, payload, 'utf8')
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      return true
    } catch {
      return false
    }
  }

  /** 列出仍活着的写者（顺带清掉陈旧文件）。 */
  liveWriters(excludePid = process.pid): number[] {
    const result: number[] = []
    let entries: string[]
    try {
      entries = fs.readdirSync(this.dir)
    } catch {
      return result
    }
    for (const name of entries) {
      if (!name.startsWith(WRITER_PREFIX) || !name.endsWith('.json')) continue
      const filePath = path.join(this.dir, name)
      const record = this.readRecord(filePath)
      if (!record) {
        this.removeQuietly(filePath)
        continue
      }
      if (!this.isFresh(filePath, record)) {
        this.removeQuietly(filePath)
        continue
      }
      if (record.pid !== excludePid) result.push(record.pid)
    }
    return result
  }

  exclusiveHolder(): number | null {
    const filePath = path.join(this.dir, EXCLUSIVE_FILE)
    const record = this.readRecord(filePath)
    if (!record) return null
    if (!this.isFresh(filePath, record)) {
      this.removeQuietly(filePath)
      return null
    }
    return record.pid
  }

  /** 迁移独占期间拒绝进入，调用方必须放弃打开索引。 */
  acquireWriter(): LeaseAcquireResult {
    if (!this.ensureDir()) return { ok: true }
    const writerFile = path.join(this.dir, `${WRITER_PREFIX}${process.pid}.json`)
    const before = this.exclusiveHolder()
    if (before !== null && before !== process.pid) {
      return { ok: false, reason: 'exclusive', holders: [before] }
    }
    const ok = this.writeRecord(writerFile)
    if (!ok) return { ok: true }
    // 写完后复查 exclusive：迁移可能在我们检查之后完成了排他创建。
    const after = this.exclusiveHolder()
    if (after !== null && after !== process.pid) {
      this.removeQuietly(writerFile)
      return { ok: false, reason: 'exclusive', holders: [after] }
    }
    return { ok: true }
  }

  heartbeat(): void {
    this.writeRecord(path.join(this.dir, `${WRITER_PREFIX}${process.pid}.json`))
  }

  releaseWriter(): void {
    this.removeQuietly(path.join(this.dir, `${WRITER_PREFIX}${process.pid}.json`))
  }

  /** 迁移前独占：任何一个活着的写者都意味着源库可能正在被改。 */
  acquireExclusive(): LeaseAcquireResult {
    if (!this.ensureDir()) {
      // 目录都建不出来，说明索引根不可用：绝对不能默认继续。
      return { ok: false, reason: 'writers', holders: [] }
    }
    const exclusiveFile = path.join(this.dir, EXCLUSIVE_FILE)
    const payload = JSON.stringify({ pid: process.pid, startedAt: this.now() })

    for (let attempt = 0; attempt < 4; attempt += 1) {
      let fd: number
      try {
        // 用 O_EXCL 创建：这一步是原子的，解决"检查完却发现别人也拿到了"的竞态。
        fd = fs.openSync(exclusiveFile, 'wx')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          return { ok: false, reason: 'writers', holders: [] }
        }
        const holder = this.exclusiveHolder()
        if (holder !== null && holder !== process.pid) {
          return { ok: false, reason: 'exclusive', holders: [holder] }
        }
        // 陈旧独占：原子挪走再抢，绝不"先删后建"。
        const stale = `${exclusiveFile}.stale-${process.pid}-${randomUUID().slice(0, 8)}`
        try {
          fs.renameSync(exclusiveFile, stale)
          fs.rmSync(stale, { force: true })
        } catch {
          // 别人先抢走了：下一轮重新判断。
        }
        continue
      }
      try {
        fs.writeFileSync(fd, payload, 'utf8')
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      // 排他标记已就位，再确认没有写者在我们创建标记之前落下。
      const writers = this.liveWriters()
      if (writers.length > 0) {
        this.removeQuietly(exclusiveFile)
        return { ok: false, reason: 'writers', holders: writers }
      }
      return { ok: true }
    }
    return { ok: false, reason: 'exclusive', holders: this.exclusiveHolder() ? [this.exclusiveHolder() as number] : [] }
  }

  releaseExclusive(): void {
    const filePath = path.join(this.dir, EXCLUSIVE_FILE)
    const record = this.readRecord(filePath)
    if (record && record.pid !== process.pid) return
    this.removeQuietly(filePath)
  }

  private removeQuietly(filePath: string): void {
    try {
      fs.rmSync(filePath, { force: true })
    } catch {
      // 清不掉就算了：陈旧判断下次还会把它当空气。
    }
  }
}
