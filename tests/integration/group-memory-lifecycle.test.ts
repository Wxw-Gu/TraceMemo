import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { GroupMemoryStore } from '../../src/main/group-memory/store'

const tempDirs: string[] = []

function makeDbPath(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'tm-gm-int-'))
  tempDirs.push(dir)
  return path.join(dir, 'group-memory.sqlite')
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('GroupMemoryStore 持久化、重启恢复与清理集成测试', () => {
  it('关闭重开数据库后完整恢复配置、记忆、标签、抑制标记与上次查看成员，且清空后关闭提取', () => {
    const dbPath = makeDbPath()
    const nowMs = Date.parse('2026-12-24T10:00:00+08:00')

    // 首次会话写入
    const store1 = new GroupMemoryStore(dbPath)
    store1.saveSettingsPatch({
      accountKey: 'wxid_acct_a',
      scopeType: 'account',
      patch: { rangePreset: '30d', depth: 'concise' },
      nowMs
    })
    store1.saveSettingsPatch({
      accountKey: 'wxid_acct_a',
      scopeType: 'group',
      conversationKey: 'md5-group-a',
      patch: { enabled: true },
      nowMs
    })
    store1.setLastViewedMember('wxid_acct_a', 'md5-group-a', 'wxid_member_1', nowMs)

    const manual = store1.createManualEntry({
      scope: {
        accountKey: 'wxid_acct_a',
        conversationKey: 'md5-group-a',
        subject: { type: 'member', senderId: 'wxid_member_1' }
      },
      kind: 'private_note',
      summary: '重启后必须保留的本机备注',
      nowMs
    })
    store1.upsertManualTag({
      scope: {
        accountKey: 'wxid_acct_a',
        conversationKey: 'md5-group-a',
        subject: { type: 'member', senderId: 'wxid_member_1' }
      },
      name: '测试搭子',
      nowMs
    })

    const extracted = store1.upsertExtractedEntry({
      scope: {
        accountKey: 'wxid_acct_a',
        conversationKey: 'md5-group-a',
        subject: { type: 'member', senderId: 'wxid_member_1' }
      },
      kind: 'skill',
      summary: '会用 Mac 测试包。',
      evidence: [
        {
          anchorMessageId: '501',
          sentAtMs: nowMs - 60_000,
          senderId: 'wxid_member_1',
          sourceFingerprint: 'fp-501'
        }
      ],
      nowMs
    }).entry!
    store1.forgetEntry({
      accountKey: 'wxid_acct_a',
      conversationKey: 'md5-group-a',
      entryId: extracted.id,
      nowMs
    })
    store1.close()

    // 模拟应用重启：重新打开 SQLite
    const store2 = new GroupMemoryStore(dbPath)
    const settings = store2.getSettingsSnapshot('wxid_acct_a', 'md5-group-a')
    expect(settings.effective.enabled).toBe(true)
    expect(settings.effective.rangePreset).toBe('30d')
    expect(settings.effective.depth).toBe('concise')
    expect(settings.effective.sources.rangePreset).toBe('account')
    expect(settings.effective.sources.enabled).toBe('group')

    expect(store2.getLastViewedMember('wxid_acct_a', 'md5-group-a')).toBe('wxid_member_1')
    const entries = store2.listEntries({
      accountKey: 'wxid_acct_a',
      conversationKey: 'md5-group-a',
      subject: { type: 'member', senderId: 'wxid_member_1' }
    })
    expect(entries.map((e) => e.id)).toEqual([manual.id])

    const tags = store2.listTags({
      accountKey: 'wxid_acct_a',
      conversationKey: 'md5-group-a',
      subject: { type: 'member', senderId: 'wxid_member_1' }
    })
    expect(tags.map((t) => t.name)).toEqual(['测试搭子'])

    // 遗忘抑制跨重启生效
    const suppressed = store2.upsertExtractedEntry({
      scope: {
        accountKey: 'wxid_acct_a',
        conversationKey: 'md5-group-a',
        subject: { type: 'member', senderId: 'wxid_member_1' }
      },
      kind: 'skill',
      summary: '会用 Mac 测试包。',
      evidence: [
        {
          anchorMessageId: '501',
          sentAtMs: nowMs - 60_000,
          senderId: 'wxid_member_1',
          sourceFingerprint: 'fp-501'
        }
      ],
      nowMs: nowMs + 10_000
    })
    expect(suppressed.action).toBe('suppressed')

    // 清空本群：删除条目、标签、抑制标记，并关闭该群提取
    store2.clearScope({
      accountKey: 'wxid_acct_a',
      conversationKey: 'md5-group-a',
      nowMs: nowMs + 20_000
    })
    expect(
      store2.listEntries({
        accountKey: 'wxid_acct_a',
        conversationKey: 'md5-group-a',
        subject: { type: 'member', senderId: 'wxid_member_1' }
      })
    ).toHaveLength(0)
    expect(store2.getSettingsSnapshot('wxid_acct_a', 'md5-group-a').effective.enabled).toBe(false)

    // 清空后抑制标记也已删除
    const recreated = store2.upsertExtractedEntry({
      scope: {
        accountKey: 'wxid_acct_a',
        conversationKey: 'md5-group-a',
        subject: { type: 'member', senderId: 'wxid_member_1' }
      },
      kind: 'skill',
      summary: '会用 Mac 测试包。',
      evidence: [
        {
          anchorMessageId: '501',
          sentAtMs: nowMs - 60_000,
          senderId: 'wxid_member_1',
          sourceFingerprint: 'fp-501'
        }
      ],
      nowMs: nowMs + 30_000
    })
    expect(recreated.action).toBe('created')
    store2.close()
  })
})
