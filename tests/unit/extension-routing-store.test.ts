import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ExtensionRoutingStore } from '../../src/main/extensions/extension-routing-store'
import { DEFAULT_ROUTING_ENTRIES } from '../../src/shared/extensions/routing'

const roots: string[] = []

function tempStore(): { store: ExtensionRoutingStore; file: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-routing-'))
  roots.push(root)
  const file = path.join(root, 'routing.json')
  return { store: new ExtensionRoutingStore(file, () => 1_000), file }
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

const ALL_IDS = DEFAULT_ROUTING_ENTRIES.map((entry) => entry.extensionId)

describe('扩展路由配置存储', () => {
  it('默认启用，且未记录的扩展按官方默认顺序补齐（不写盘）', () => {
    const { store, file } = tempStore()
    expect(store.get().enabled).toBe(true)
    expect(store.get().entries).toHaveLength(0)

    const effective = store.effective(ALL_IDS)
    expect(effective.entries.map((entry) => [entry.extensionId, entry.mode, entry.priority])).toEqual(
      DEFAULT_ROUTING_ENTRIES.map((entry) => [entry.extensionId, entry.mode, entry.priority])
    )
    // "看一眼"不应该变成用户配置。
    expect(fs.existsSync(file)).toBe(false)
    expect(store.get().entries).toHaveLength(0)
  })

  it('未在默认表里的扩展按注册顺序追加，并从 100 起编号', () => {
    const { store } = tempStore()
    const effective = store.effective([...ALL_IDS, 'com.example.custom'])
    const custom = effective.entries.find((entry) => entry.extensionId === 'com.example.custom')
    expect(custom?.mode).toBe('exclusive')
    expect(custom?.priority).toBeGreaterThanOrEqual(100)
  })

  it('推荐模式只在扩展没有默认值时兜底', () => {
    const { store } = tempStore()
    const recommended = new Map([['com.example.custom', 'observer' as const]])
    const effective = store.effective(['com.example.custom'], recommended)
    expect(effective.entries[0].mode).toBe('observer')
  })

  it('修改优先级会被夹在 1..999，重启后仍然生效', () => {
    const { store, file } = tempStore()
    store.upsert('com.example.keyword-bot', { priority: 5000 })
    store.setEnabled(false)

    const reloaded = new ExtensionRoutingStore(file, () => 2_000)
    expect(reloaded.get().enabled).toBe(false)
    expect(reloaded.get().entries[0].priority).toBe(999)

    reloaded.upsert('com.example.keyword-bot', { priority: -3 })
    expect(reloaded.get().entries[0].priority).toBe(1)
  })

  it('整表提交会丢弃重复项与非法模式', () => {
    const { store } = tempStore()
    const config = store.setEntries([
      { extensionId: 'a', mode: 'exclusive', priority: 10 },
      { extensionId: 'a', mode: 'fallback', priority: 20 },
      { extensionId: 'b', mode: 'bogus' as never, priority: 30 }
    ])
    expect(config.entries).toHaveLength(1)
    expect(config.entries[0]).toMatchObject({ extensionId: 'a', mode: 'exclusive' })
  })

  it('卸载后裁剪，重装不会继承旧优先级', () => {
    const { store } = tempStore()
    store.upsert('com.example.keyword-bot', { priority: 5 })
    store.upsert('com.example.douyin-sender', { priority: 6 })
    const pruned = store.prune(['com.example.douyin-sender'])
    expect(pruned.entries.map((entry) => entry.extensionId)).toEqual(['com.example.douyin-sender'])
  })

  it('文件损坏时回到空白配置而不是抛异常', () => {
    const { file } = tempStore()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{ not json')
    const reloaded = new ExtensionRoutingStore(file, () => 3_000)
    expect(reloaded.get()).toMatchObject({ enabled: true, entries: [] })
  })
})
