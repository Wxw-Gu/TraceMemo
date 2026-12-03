import fs from 'fs-extra'
import path from 'node:path'
import { isValidExtensionId } from '../../shared/extensions/manifest'

export interface PinnedNavigationRecord {
  extensionId: string
  pageId?: string
  order: number
  pinnedAt: number
}

interface PinnedNavigationFile {
  version: number
  items: PinnedNavigationRecord[]
}

const STORE_VERSION = 1
const MAX_PINNED_ITEMS = 12

/** 宿主管理的一级导航固定项存储；独立于扩展自身配置，重启可恢复、卸载自动清理。 */
export class ExtensionNavigationStore {
  private items: PinnedNavigationRecord[] = []

  constructor(
    private readonly filePath: string,
    private readonly now: () => number = () => Date.now()
  ) {
    this.items = this.load()
  }

  list(): PinnedNavigationRecord[] {
    return [...this.items].sort((left, right) => {
      if (left.order !== right.order) return left.order - right.order
      return left.pinnedAt - right.pinnedAt
    })
  }

  isPinned(extensionId: string): boolean {
    return this.items.some((item) => item.extensionId === extensionId)
  }

  pin(extensionId: string, pageId?: string): PinnedNavigationRecord[] {
    const existing = this.items.find((item) => item.extensionId === extensionId)
    if (existing) {
      if (pageId !== undefined) existing.pageId = pageId || undefined
      this.save()
      return this.list()
    }
    if (this.items.length >= MAX_PINNED_ITEMS) {
      throw new Error(`最多固定 ${MAX_PINNED_ITEMS} 个扩展到一级导航`)
    }
    const maxOrder = this.items.reduce((acc, item) => Math.max(acc, item.order), -1)
    this.items.push({
      extensionId,
      ...(pageId ? { pageId } : {}),
      order: maxOrder + 1,
      pinnedAt: this.now()
    })
    this.save()
    return this.list()
  }

  unpin(extensionId: string): PinnedNavigationRecord[] {
    const before = this.items.length
    this.items = this.items.filter((item) => item.extensionId !== extensionId)
    if (this.items.length !== before) {
      this.reindex()
      this.save()
    }
    return this.list()
  }

  remove(extensionId: string): boolean {
    const before = this.items.length
    this.items = this.items.filter((item) => item.extensionId !== extensionId)
    if (this.items.length === before) return false
    this.reindex()
    this.save()
    return true
  }

  reorder(extensionIds: string[]): PinnedNavigationRecord[] {
    const byId = new Map(this.items.map((item) => [item.extensionId, item]))
    const ordered: PinnedNavigationRecord[] = []
    for (const id of extensionIds) {
      const found = byId.get(id)
      if (!found) continue
      ordered.push(found)
      byId.delete(id)
    }
    for (const remaining of byId.values()) {
      ordered.push(remaining)
    }
    this.items = ordered.map((item, index) => ({ ...item, order: index }))
    this.save()
    return this.list()
  }

  private reindex(): void {
    this.items = this.list().map((item, index) => ({ ...item, order: index }))
  }

  private load(): PinnedNavigationRecord[] {
    if (!fs.existsSync(this.filePath)) return []
    try {
      const parsed = fs.readJsonSync(this.filePath) as Partial<PinnedNavigationFile>
      if (!parsed || Number(parsed.version) !== STORE_VERSION || !Array.isArray(parsed.items)) {
        return []
      }
      const result: PinnedNavigationRecord[] = []
      const seen = new Set<string>()
      for (const item of parsed.items) {
        if (!item || typeof item !== 'object') continue
        const extensionId = String(item.extensionId || '').trim()
        if (!isValidExtensionId(extensionId) || seen.has(extensionId)) continue
        seen.add(extensionId)
        const pageId =
          typeof item.pageId === 'string' && item.pageId.trim()
            ? item.pageId.trim().slice(0, 32)
            : undefined
        const order = Number.isFinite(Number(item.order)) ? Math.round(Number(item.order)) : result.length
        const pinnedAt =
          Number.isFinite(Number(item.pinnedAt)) && Number(item.pinnedAt) > 0
            ? Math.round(Number(item.pinnedAt))
            : this.now()
        result.push({ extensionId, ...(pageId ? { pageId } : {}), order, pinnedAt })
      }
      return result.sort((left, right) => left.order - right.order).slice(0, MAX_PINNED_ITEMS)
    } catch {
      return []
    }
  }

  private save(): void {
    fs.ensureDirSync(path.dirname(this.filePath))
    const temp = `${this.filePath}.${process.pid}.${Date.now().toString(36)}.tmp`
    const payload: PinnedNavigationFile = {
      version: STORE_VERSION,
      items: this.list()
    }
    fs.writeJsonSync(temp, payload, { spaces: 2 })
    fs.moveSync(temp, this.filePath, { overwrite: true })
  }
}
