import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ReportConfigStore } from '../../src/main/services/report-config-store'

describe('ReportConfigStore persistence and priority resolution', () => {
  let tempDir: string
  let store: ReportConfigStore

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'tracememo-report-cfg-'))
    store = new ReportConfigStore({ storageDir: tempDir })
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('returns standard defaults on fresh install and persists lastUsed, presets and group bindings', async () => {
    const initial = await store.load()
    expect(initial.lastUsed.strategyId).toBe('general')
    expect(initial.lastUsed.density).toBe('standard')
    expect(initial.lastUsed.themeId).toBe('v2-clean')
    expect(initial.lastUsed.showRepoUrlInFooter).toBe(true)

    await store.saveLastUsed({
      strategyId: 'morning_news',
      density: 'concise',
      showRepoUrlInFooter: false
    })
    const { preset } = await store.savePreset({
      name: '技术深度模板',
      description: '用于研发群',
      config: {
        strategyId: 'tech_intel',
        density: 'deep',
        themeId: 'v2-dark',
        customContentPrompt: '聚焦架构决策和性能数据'
      }
    })
    await store.setGroupBinding({
      groupId: 'fixture-group-tech@chatroom',
      groupName: '产品测试群',
      presetId: preset.id
    })

    const forBoundGroup = await store.resolveEffectiveConfig({
      groupId: 'fixture-group-tech@chatroom'
    })
    expect(forBoundGroup.strategyId).toBe('tech_intel')
    expect(forBoundGroup.density).toBe('deep')
    expect(forBoundGroup.presetId).toBe(preset.id)

    const forOtherGroup = await store.resolveEffectiveConfig({
      groupId: 'fixture-group-other@chatroom'
    })
    expect(forOtherGroup.strategyId).toBe('morning_news')
    expect(forOtherGroup.density).toBe('concise')
    expect(forOtherGroup.showRepoUrlInFooter).toBe(false)

    const withOverride = await store.resolveEffectiveConfig({
      groupId: 'fixture-group-tech@chatroom',
      override: { strategyId: 'fun_chat', density: 'concise' }
    })
    expect(withOverride.strategyId).toBe('fun_chat')
    expect(withOverride.density).toBe('concise')
    expect(withOverride.themeId).toBe(forBoundGroup.themeId)

    const afterDelete = await store.deletePreset(preset.id)
    expect(afterDelete.presets).toHaveLength(0)
    expect(afterDelete.groupBindings['fixture-group-tech@chatroom'].presetId).toBeUndefined()
  })
})
