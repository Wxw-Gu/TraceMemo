import fs from 'fs-extra'
import path from 'node:path'
import {
  DEFAULT_ROUTING_ENTRIES,
  isExtensionRoutingMode,
  ROUTING_PRIORITY_MAX,
  ROUTING_PRIORITY_MIN,
  type ExtensionRoutingConfig,
  type ExtensionRoutingEntry,
  type ExtensionRoutingMode
} from '../../shared/extensions/routing'

interface RoutingFile {
  version: number
  enabled: boolean
  entries: ExtensionRoutingEntry[]
  updatedAt: number
}

const STORE_VERSION = 1
const MAX_ENTRIES = 64

/**
 * 宿主独占的路由优先级存储。
 *
 * 与扩展自身配置完全分离：扩展更新或作者声明推荐模式都改不到这里；
 * 只有用户操作（页面 / IPC）写入，卸载时由宿主按已安装列表裁剪。
 */
export class ExtensionRoutingStore {
  private state: ExtensionRoutingConfig

  constructor(
    private readonly filePath: string,
    private readonly now: () => number = () => Date.now()
  ) {
    this.state = this.load()
  }

  get(): ExtensionRoutingConfig {
    return {
      enabled: this.state.enabled,
      updatedAt: this.state.updatedAt,
      entries: this.state.entries.map((entry) => ({ ...entry }))
    }
  }

  setEnabled(enabled: boolean): ExtensionRoutingConfig {
    this.state.enabled = enabled === true
    this.state.updatedAt = this.now()
    this.save()
    return this.get()
  }

  /** 单个扩展的模式 / 优先级；未出现的扩展按默认值或注册顺序补齐。 */
  upsert(
    extensionId: string,
    patch: { mode?: ExtensionRoutingMode; priority?: number }
  ): ExtensionRoutingConfig {
    const id = String(extensionId || '').trim()
    if (!id) return this.get()
    const existing = this.state.entries.find((entry) => entry.extensionId === id)
    const next: ExtensionRoutingEntry = existing || {
      extensionId: id,
      mode: 'exclusive',
      priority: this.nextPriority(),
      updatedAt: this.now()
    }
    if (isExtensionRoutingMode(patch.mode)) next.mode = patch.mode
    if (Number.isFinite(patch.priority)) next.priority = clampPriority(patch.priority as number)
    next.updatedAt = this.now()
    if (!existing) this.state.entries.push(next)
    this.state.updatedAt = this.now()
    this.save()
    return this.get()
  }

  /** 一次性写入完整顺序（拖拽排序后提交）。 */
  setEntries(
    entries: Array<{ extensionId: string; mode: ExtensionRoutingMode; priority: number }>
  ): ExtensionRoutingConfig {
    const seen = new Set<string>()
    const next: ExtensionRoutingEntry[] = []
    for (const item of entries || []) {
      const id = String(item && item.extensionId ? item.extensionId : '').trim()
      if (!id || seen.has(id) || !isExtensionRoutingMode(item.mode)) continue
      seen.add(id)
      next.push({
        extensionId: id,
        mode: item.mode,
        priority: clampPriority(item.priority),
        updatedAt: this.now()
      })
    }
    this.state.entries = next.slice(0, MAX_ENTRIES)
    this.state.updatedAt = this.now()
    this.save()
    return this.get()
  }

  resetDefaults(): ExtensionRoutingConfig {
    this.state.entries = DEFAULT_ROUTING_ENTRIES.map((entry) => ({
      extensionId: entry.extensionId,
      mode: entry.mode,
      priority: entry.priority,
      updatedAt: this.now()
    }))
    this.state.updatedAt = this.now()
    this.save()
    return this.get()
  }

  /** 卸载清理：只保留仍已安装的扩展，避免残留配置在重装后"继承"旧优先级。 */
  prune(installedIds: string[]): ExtensionRoutingConfig {
    const allowed = new Set(installedIds.map((id) => String(id || '').trim()).filter(Boolean))
    const kept = this.state.entries.filter((entry) => allowed.has(entry.extensionId))
    if (kept.length === this.state.entries.length) return this.get()
    this.state.entries = kept
    this.state.updatedAt = this.now()
    this.save()
    return this.get()
  }

  /** 读取时的有效配置：未记录的已安装扩展按默认值补一条，不写盘，避免"看一眼"就变成用户配置。 */
  effective(
    installedIds: string[],
    recommendations?: Map<string, ExtensionRoutingMode>
  ): ExtensionRoutingConfig {
    const config = this.get()
    const known = new Set(config.entries.map((entry) => entry.extensionId))
    const additions: ExtensionRoutingEntry[] = []
    for (const id of installedIds) {
      if (known.has(id)) continue
      const preset = DEFAULT_ROUTING_ENTRIES.find((entry) => entry.extensionId === id)
      additions.push({
        extensionId: id,
        mode: preset ? preset.mode : recommendations?.get(id) || 'exclusive',
        priority: preset ? preset.priority : this.nextPriority(config.entries.concat(additions)),
        updatedAt: 0
      })
    }
    if (!additions.length) return config
    return { ...config, entries: config.entries.concat(additions) }
  }

  private nextPriority(entries: ExtensionRoutingEntry[] = this.state.entries): number {
    const max = entries.reduce((value, entry) => Math.max(value, entry.priority), 0)
    return clampPriority(Math.max(max + 10, 100))
  }

  private load(): ExtensionRoutingConfig {
    try {
      if (!fs.existsSync(this.filePath)) return this.blank()
      const raw = fs.readJsonSync(this.filePath) as Partial<RoutingFile>
      if (!raw || raw.version !== STORE_VERSION) return this.blank()
      const entries: ExtensionRoutingEntry[] = []
      for (const item of Array.isArray(raw.entries) ? raw.entries : []) {
        const id = String(item && item.extensionId ? item.extensionId : '').trim()
        if (!id || !isExtensionRoutingMode(item.mode)) continue
        entries.push({
          extensionId: id,
          mode: item.mode,
          priority: clampPriority(item.priority),
          updatedAt: Number(item.updatedAt) || 0
        })
      }
      return {
        enabled: raw.enabled !== false,
        entries,
        updatedAt: Number(raw.updatedAt) || 0
      }
    } catch {
      return this.blank()
    }
  }

  private blank(): ExtensionRoutingConfig {
    return { enabled: true, entries: [], updatedAt: 0 }
  }

  private save(): void {
    try {
      const payload: RoutingFile = {
        version: STORE_VERSION,
        enabled: this.state.enabled,
        entries: this.state.entries,
        updatedAt: this.state.updatedAt
      }
      fs.ensureDirSync(path.dirname(this.filePath))
      fs.writeJsonSync(this.filePath, payload, { spaces: 2 })
    } catch (error) {
      console.warn(
        `[ExtensionRouting] 保存失败：${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
}

function clampPriority(value: number): number {
  const numeric = Math.trunc(Number(value))
  if (!Number.isFinite(numeric)) return ROUTING_PRIORITY_MAX
  return Math.max(ROUTING_PRIORITY_MIN, Math.min(numeric, ROUTING_PRIORITY_MAX))
}
