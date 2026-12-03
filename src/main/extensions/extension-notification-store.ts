import fs from 'fs-extra'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { ExtensionError } from '../../shared/extensions/errors'
import { isValidExtensionId } from '../../shared/extensions/manifest'
import type {
  ExtensionNotificationCreateRequest,
  ExtensionNotificationCreateResult,
  ExtensionNotificationLevel
} from '../../shared/extensions/rpc'
import type {
  ExtensionNotificationItem,
  ExtensionNotificationSummary
} from '../../shared/extensions/types'

interface NotificationFile {
  version: number
  items: ExtensionNotificationItem[]
}

const STORE_VERSION = 1
const MAX_TOTAL_NOTIFICATIONS = 200
const MAX_PER_EXTENSION_NOTIFICATIONS = 50
const RATE_WINDOW_MS = 60_000
const DEFAULT_MAX_NEW_PER_WINDOW = 20
const DEFAULT_MAX_UPDATES_PER_WINDOW = 60
const VALID_LEVELS: readonly ExtensionNotificationLevel[] = ['info', 'success', 'warning', 'error']

export interface ExtensionNotificationStoreOptions {
  maxNewPerWindow?: number
  maxUpdatesPerWindow?: number
  rateWindowMs?: number
}

function normalizeLevel(value: unknown): ExtensionNotificationLevel {
  return typeof value === 'string' && (VALID_LEVELS as readonly string[]).includes(value)
    ? (value as ExtensionNotificationLevel)
    : 'info'
}

/** 宿主管理的扩展通知中心持久化存储；支持扩展内去重、限频防刷屏、分级、未读统计与卸载清理。 */
export class ExtensionNotificationStore {
  private items: ExtensionNotificationItem[] = []
  private readonly maxNewPerWindow: number
  private readonly maxUpdatesPerWindow: number
  private readonly rateWindowMs: number
  private readonly newHistory = new Map<string, number[]>()
  private readonly updateHistory = new Map<string, number[]>()

  constructor(
    private readonly filePath: string,
    private readonly now: () => number = () => Date.now(),
    options: ExtensionNotificationStoreOptions = {}
  ) {
    this.maxNewPerWindow = Math.max(1, options.maxNewPerWindow ?? DEFAULT_MAX_NEW_PER_WINDOW)
    this.maxUpdatesPerWindow = Math.max(1, options.maxUpdatesPerWindow ?? DEFAULT_MAX_UPDATES_PER_WINDOW)
    this.rateWindowMs = Math.max(1_000, options.rateWindowMs ?? RATE_WINDOW_MS)
    this.items = this.load()
  }

  create(
    extensionId: string,
    extensionName: string,
    request: ExtensionNotificationCreateRequest
  ): ExtensionNotificationCreateResult {
    const title = String(request?.title || '')
      .trim()
      .slice(0, 80)
    if (!title) {
      throw new ExtensionError('INVALID_REQUEST', '通知标题不能为空')
    }
    const body =
      typeof request?.body === 'string' && request.body.trim()
        ? request.body.trim().slice(0, 300)
        : undefined
    const level = normalizeLevel(request?.level)
    const dedupeKey =
      typeof request?.dedupeKey === 'string' && request.dedupeKey.trim()
        ? request.dedupeKey.trim().slice(0, 128)
        : undefined
    const pageId =
      typeof request?.pageId === 'string' && request.pageId.trim()
        ? request.pageId.trim().slice(0, 32)
        : undefined
    const at = this.now()

    if (dedupeKey) {
      const existing = this.items.find(
        (item) => item.extensionId === extensionId && item.dedupeKey === dedupeKey
      )
      if (existing) {
        this.assertRateLimit(this.updateHistory, extensionId, this.maxUpdatesPerWindow, at)
        existing.extensionName = extensionName
        existing.title = title
        existing.body = body
        existing.level = level
        existing.pageId = pageId
        existing.updatedAt = at
        this.save()
        return { id: existing.id, deduped: true, createdAt: existing.createdAt }
      }
    }

    this.assertRateLimit(this.newHistory, extensionId, this.maxNewPerWindow, at)
    const record: ExtensionNotificationItem = {
      id: `ext-ntf-${randomUUID()}`,
      extensionId,
      extensionName,
      title,
      ...(body ? { body } : {}),
      level,
      ...(dedupeKey ? { dedupeKey } : {}),
      ...(pageId ? { pageId } : {}),
      read: false,
      createdAt: at,
      updatedAt: at
    }
    this.items.unshift(record)
    this.prune(extensionId)
    this.save()
    return { id: record.id, deduped: false, createdAt: record.createdAt }
  }

  list(extensionId?: string): ExtensionNotificationItem[] {
    const filtered = extensionId
      ? this.items.filter((item) => item.extensionId === extensionId)
      : this.items
    return [...filtered]
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .map((item) => ({ ...item }))
  }

  summary(pinnedExtensionIds: ReadonlySet<string>): ExtensionNotificationSummary {
    let totalUnread = 0
    let unpinnedUnread = 0
    const unreadByExtension: Record<string, number> = {}
    for (const item of this.items) {
      if (item.read) continue
      totalUnread += 1
      unreadByExtension[item.extensionId] = (unreadByExtension[item.extensionId] ?? 0) + 1
      if (!pinnedExtensionIds.has(item.extensionId)) {
        unpinnedUnread += 1
      }
    }
    return { totalUnread, unpinnedUnread, unreadByExtension }
  }

  markRead(options: { id?: string; extensionId?: string; all?: boolean }): number {
    let changed = 0
    for (const item of this.items) {
      if (item.read) continue
      if (options.extensionId && item.extensionId !== options.extensionId) {
        continue
      }
      if (options.all) {
        item.read = true
        changed += 1
      } else if (options.id && item.id === options.id) {
        item.read = true
        changed += 1
      } else if (!options.id && options.extensionId && item.extensionId === options.extensionId) {
        item.read = true
        changed += 1
      }
    }
    if (changed > 0) this.save()
    return changed
  }

  private assertRateLimit(
    bucket: Map<string, number[]>,
    extensionId: string,
    limit: number,
    at: number
  ): void {
    const recent = (bucket.get(extensionId) ?? []).filter((ts) => at - ts < this.rateWindowMs)
    if (recent.length >= limit) {
      bucket.set(extensionId, recent)
      throw new ExtensionError('CONCURRENCY_LIMITED', '通知写入过于频繁，请稍后再试')
    }
    recent.push(at)
    bucket.set(extensionId, recent)
  }

  clear(extensionId?: string): number {
    const before = this.items.length
    this.items = extensionId
      ? this.items.filter((item) => item.extensionId !== extensionId)
      : []
    const removed = before - this.items.length
    if (removed > 0) this.save()
    return removed
  }

  removeByExtension(extensionId: string): number {
    return this.clear(extensionId)
  }

  private prune(extensionId: string): void {
    const perExt = this.items.filter((item) => item.extensionId === extensionId)
    if (perExt.length > MAX_PER_EXTENSION_NOTIFICATIONS) {
      const keepIds = new Set(
        perExt
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, MAX_PER_EXTENSION_NOTIFICATIONS)
          .map((item) => item.id)
      )
      this.items = this.items.filter(
        (item) => item.extensionId !== extensionId || keepIds.has(item.id)
      )
    }
    if (this.items.length > MAX_TOTAL_NOTIFICATIONS) {
      this.items.sort((a, b) => b.updatedAt - a.updatedAt)
      this.items = this.items.slice(0, MAX_TOTAL_NOTIFICATIONS)
    }
  }

  private load(): ExtensionNotificationItem[] {
    if (!fs.existsSync(this.filePath)) return []
    try {
      const parsed = fs.readJsonSync(this.filePath) as Partial<NotificationFile>
      if (!parsed || Number(parsed.version) !== STORE_VERSION || !Array.isArray(parsed.items)) {
        return []
      }
      const result: ExtensionNotificationItem[] = []
      const seen = new Set<string>()
      for (const raw of parsed.items) {
        if (!raw || typeof raw !== 'object') continue
        const id = String(raw.id || '').trim()
        const extensionId = String(raw.extensionId || '').trim()
        const title = String(raw.title || '').trim().slice(0, 80)
        if (!id || seen.has(id) || !isValidExtensionId(extensionId) || !title) continue
        seen.add(id)
        const createdAt = Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : this.now()
        const updatedAt = Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : createdAt
        result.push({
          id,
          extensionId,
          extensionName: String(raw.extensionName || extensionId).slice(0, 64),
          title,
          ...(typeof raw.body === 'string' && raw.body.trim()
            ? { body: raw.body.trim().slice(0, 300) }
            : {}),
          level: normalizeLevel(raw.level),
          ...(typeof raw.dedupeKey === 'string' && raw.dedupeKey.trim()
            ? { dedupeKey: raw.dedupeKey.trim().slice(0, 128) }
            : {}),
          ...(typeof raw.pageId === 'string' && raw.pageId.trim()
            ? { pageId: raw.pageId.trim().slice(0, 32) }
            : {}),
          read: raw.read === true,
          createdAt,
          updatedAt
        })
      }
      return result.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_TOTAL_NOTIFICATIONS)
    } catch {
      return []
    }
  }

  private save(): void {
    fs.ensureDirSync(path.dirname(this.filePath))
    const temp = `${this.filePath}.${process.pid}.${Date.now().toString(36)}.tmp`
    fs.writeJsonSync(temp, { version: STORE_VERSION, items: this.items }, { spaces: 2 })
    fs.moveSync(temp, this.filePath, { overwrite: true })
  }
}
