import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import {
  createDefaultReportGenerationConfig,
  normalizeReportGenerationConfig,
  type GroupReportBinding,
  type ReportGenerationConfig,
  type ReportPreset,
  type ReportUserConfigStoreData
} from '../../shared/report-v2'

const CONFIG_DIR = 'report-config'
const CONFIG_FILE = 'config.json'

export interface ReportConfigStoreOptions {
  storageDir?: string
}

const createDefaultStoreData = (): ReportUserConfigStoreData => ({
  version: 1,
  lastUsed: createDefaultReportGenerationConfig('general'),
  presets: [],
  groupBindings: {}
})

export class ReportConfigStore {
  private readonly customDir?: string

  constructor(options: ReportConfigStoreOptions = {}) {
    this.customDir = options.storageDir
  }

  // 延迟到读写时解析 userData，避免在纯 node 测试导入阶段触发 app.getPath 异常。
  private get filePath(): string {
    const dir = this.customDir || path.join(app.getPath('userData'), CONFIG_DIR)
    return path.join(dir, CONFIG_FILE)
  }

  async load(): Promise<ReportUserConfigStoreData> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<ReportUserConfigStoreData>
      const lastUsed = normalizeReportGenerationConfig(parsed.lastUsed)
      const presets: ReportPreset[] = Array.isArray(parsed.presets)
        ? parsed.presets
            .filter((item): item is ReportPreset => Boolean(item && item.id && item.name))
            .map((item) => ({
              id: String(item.id),
              name: String(item.name).trim().slice(0, 40),
              ...(item.description
                ? { description: String(item.description).trim().slice(0, 120) }
                : {}),
              config: normalizeReportGenerationConfig(item.config),
              createdAt: String(item.createdAt || new Date().toISOString()),
              updatedAt: String(item.updatedAt || new Date().toISOString())
            }))
        : []
      const groupBindings: Record<string, GroupReportBinding> = {}
      if (parsed.groupBindings && typeof parsed.groupBindings === 'object') {
        for (const [key, binding] of Object.entries(parsed.groupBindings)) {
          if (!key || !binding || typeof binding !== 'object') continue
          groupBindings[key] = {
            groupId: key,
            ...(binding.groupName ? { groupName: String(binding.groupName) } : {}),
            ...(binding.presetId ? { presetId: String(binding.presetId) } : {}),
            ...(binding.config ? { config: normalizeReportGenerationConfig(binding.config) } : {}),
            updatedAt: String(binding.updatedAt || new Date().toISOString())
          }
        }
      }
      return { version: 1, lastUsed, presets, groupBindings }
    } catch {
      return createDefaultStoreData()
    }
  }

  private async write(data: ReportUserConfigStoreData): Promise<void> {
    const target = this.filePath
    await fs.mkdir(path.dirname(target), { recursive: true })
    const tmp = `${target}.tmp-${process.pid}-${Date.now()}`
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8')
    await fs.rename(tmp, target)
  }

  async saveLastUsed(config: Partial<ReportGenerationConfig>): Promise<ReportUserConfigStoreData> {
    const data = await this.load()
    data.lastUsed = normalizeReportGenerationConfig(config)
    await this.write(data)
    return data
  }

  async savePreset(input: {
    id?: string
    name: string
    description?: string
    config: Partial<ReportGenerationConfig>
  }): Promise<{ store: ReportUserConfigStoreData; preset: ReportPreset }> {
    const name = String(input.name || '')
      .trim()
      .slice(0, 40)
    if (!name) throw new Error('预设名称不能为空')
    const data = await this.load()
    const now = new Date().toISOString()
    const existing = input.id ? data.presets.find((item) => item.id === input.id) : undefined
    const preset: ReportPreset = {
      id: existing?.id || `preset_${randomUUID().slice(0, 8)}`,
      name,
      ...(input.description?.trim() ? { description: input.description.trim().slice(0, 120) } : {}),
      config: normalizeReportGenerationConfig({
        ...input.config,
        presetId: existing?.id,
        presetName: name
      }),
      createdAt: existing?.createdAt || now,
      updatedAt: now
    }
    preset.config.presetId = preset.id
    preset.config.presetName = preset.name
    data.presets = [preset, ...data.presets.filter((item) => item.id !== preset.id)]
    await this.write(data)
    return { store: data, preset }
  }

  async deletePreset(presetId: string): Promise<ReportUserConfigStoreData> {
    const data = await this.load()
    data.presets = data.presets.filter((item) => item.id !== presetId)
    for (const binding of Object.values(data.groupBindings)) {
      if (binding.presetId === presetId) delete binding.presetId
    }
    await this.write(data)
    return data
  }

  async setGroupBinding(input: {
    groupId: string
    groupName?: string
    presetId?: string | null
    config?: Partial<ReportGenerationConfig> | null
  }): Promise<ReportUserConfigStoreData> {
    const key = String(input.groupId || '').trim()
    if (!key) throw new Error('群聊标识不能为空')
    const data = await this.load()
    if (!input.presetId && !input.config) {
      delete data.groupBindings[key]
    } else {
      data.groupBindings[key] = {
        groupId: key,
        ...(input.groupName ? { groupName: input.groupName } : {}),
        ...(input.presetId ? { presetId: input.presetId } : {}),
        ...(input.config ? { config: normalizeReportGenerationConfig(input.config) } : {}),
        updatedAt: new Date().toISOString()
      }
    }
    await this.write(data)
    return data
  }

  /** 配置解析优先级：显式 override > presetId > groupBinding > lastUsed > 官方默认。 */
  async resolveEffectiveConfig(
    options: {
      groupId?: string
      presetId?: string
      override?: Partial<ReportGenerationConfig>
    } = {}
  ): Promise<ReportGenerationConfig> {
    const data = await this.load()
    let base = normalizeReportGenerationConfig(data.lastUsed)

    if (options.groupId && data.groupBindings[options.groupId]) {
      const binding = data.groupBindings[options.groupId]
      if (binding.presetId) {
        const preset = data.presets.find((item) => item.id === binding.presetId)
        if (preset) base = normalizeReportGenerationConfig(preset.config)
      } else if (binding.config) {
        base = normalizeReportGenerationConfig(binding.config)
      }
    }

    if (options.presetId) {
      const preset = data.presets.find((item) => item.id === options.presetId)
      if (preset) base = normalizeReportGenerationConfig(preset.config)
    }

    if (options.override) {
      return normalizeReportGenerationConfig({
        ...base,
        ...options.override,
        mediaAnalysis: options.override.mediaAnalysis
          ? {
              enableVoiceTranscription:
                options.override.mediaAnalysis.enableVoiceTranscription ??
                base.mediaAnalysis?.enableVoiceTranscription ??
                true,
              enableImageUnderstanding:
                options.override.mediaAnalysis.enableImageUnderstanding ??
                base.mediaAnalysis?.enableImageUnderstanding ??
                true,
              maxVoiceCount:
                options.override.mediaAnalysis.maxVoiceCount ?? base.mediaAnalysis?.maxVoiceCount,
              maxImageCount:
                options.override.mediaAnalysis.maxImageCount ?? base.mediaAnalysis?.maxImageCount
            }
          : base.mediaAnalysis
      })
    }

    return base
  }
}

export const reportConfigStore = new ReportConfigStore()
