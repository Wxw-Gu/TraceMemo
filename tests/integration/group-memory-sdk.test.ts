import { buildSync } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { it, expect } from 'vitest'
import { ExtensionManager } from '../../src/main/extensions/extension-manager'
import { createExtensionPaths } from '../../src/main/extensions/extension-paths'
import { forkExtensionHost } from '../../src/main/extensions/extension-host'
import { GroupMemoryStore } from '../../src/main/group-memory/store'
import { GroupMemoryIdentityGuard } from '../../src/main/group-memory/identity'
import { GroupMemoryService } from '../../src/main/group-memory/service'

it('独立扩展进程只读取当前账号、授权群及授权类别的已确认记忆', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tm-memory-sdk-'))
  const script = path.join(dir, 'host.cjs')
  buildSync({
    entryPoints: ['src/main/extensions/host-runtime.ts'],
    bundle: true,
    platform: 'node',
    outfile: script
  })
  const accountKey = 'wxid_acct',
    conversationKey = 'group-a',
    conversationId = 'fixture@chatroom',
    id = 'com.example.memory-reader'
  let account = accountKey
  const subject = { type: 'group' as const }
  const store = new GroupMemoryStore(path.join(dir, 'gm.db'))
  const unavailable = async (): Promise<never> => {
    throw Error('unused')
  }
  const service = new GroupMemoryService({
    store,
    identity: new GroupMemoryIdentityGuard({
      resolveCurrentAccount: () => ({ accountKey }),
      resolveConversationRoomId: (key) =>
        key === conversationKey ? conversationId : 'other@chatroom',
      resolveConversationDisplayName: () => '示例群'
    }),
    reader: {
      getCurrentMembers: async () => [],
      getMemberStats: async () => null,
      async *iterateConversationPages() {
        throw Error('unused')
      },
      readMessagesInWindow: async () => []
    },
    ai: {
      describeDestination: () => ({
        configured: true,
        isLocal: true,
        providerName: 'mock',
        modelName: 'mock',
        willSendExternal: false
      }),
      chat: unavailable
    }
  })
  const manager = new ExtensionManager({
    paths: createExtensionPaths(dir),
    appVersion: '2.7.0',
    spawn: forkExtensionHost(script),
    getCapability: unavailable,
    checkEntitlement: async () => ({ ok: false, message: 'off', source: 'mac_license' }),
    executeAction: unavailable,
    queryMessages: unavailable,
    listGroups: async () => [],
    aiChat: unavailable,
    getAccountId: () => account,
    getSelfUsernames: () => [],
    isDatabaseReady: () => true,
    secretCipher: { isAvailable: () => false, encrypt: () => Buffer.alloc(0), decrypt: () => '' },
    readMemory: (ext, acct, req) =>
      service.readMemory(
        ext,
        acct,
        req.conversationId === conversationId ? conversationKey : 'group-b',
        req
      )
  })
  try {
    service.saveSettings({
      scopeType: 'group',
      conversationKey,
      patch: { enabled: true, atlas: { slang: true, useLabels: true, style: '损友视角' } }
    })
    const nowMs = Date.now()
    const summary = '每周五在群里发测试包。'
    for (const [i, s] of [
      summary,
      '待确认的测试包。',
      '确诊抑郁症。',
      '调狗是个群内玩笑。',
      '群里也会提到这个话题。'
    ].entries()) {
      const entry = store.upsertExtractedEntry({
        scope: { accountKey, conversationKey, subject },
        kind: 'group_rule',
        summary: s,
        localOnly: i === 4,
        evidence: [
          {
            anchorMessageId: String(i),
            senderId: 'wxid_m',
            sentAtMs: nowMs,
            sourceFingerprint: 'f' + i
          }
        ],
        nowMs
      }).entry!
      if (i !== 1)
        store.confirmEntry({
          accountKey,
          conversationKey,
          entryId: entry.id,
          expectedRevision: entry.revision,
          nowMs
        })
    }
    const memberSubject = { type: 'member' as const, senderId: 'wxid_m' }
    const member = store.upsertExtractedEntry({
      scope: { accountKey, conversationKey, subject: memberSubject },
      kind: 'skill',
      summary: '在北京做后端开发。',
      evidence: [
        { anchorMessageId: 'm', senderId: 'wxid_m', sentAtMs: nowMs, sourceFingerprint: 'fm' }
      ],
      nowMs
    }).entry!
    store.confirmEntry({
      accountKey,
      conversationKey,
      entryId: member.id,
      expectedRevision: member.revision,
      nowMs
    })
    service.upsertTag({ conversationKey, subject: memberSubject, name: '测试包私有标签' })
    await service.profileAction({
      conversationKey,
      subject: memberSubject,
      action: 'manual',
      text: '测试包专属印象'
    })
    service.createManualEntry({
      conversationKey,
      subject: memberSubject,
      kind: 'private_note',
      summary: '测试包私人备注'
    })
    await manager.initialize()
    expect(
      await manager.installFromDirectory(
        path.resolve('packages/extension-sdk/examples/memory-reader')
      )
    ).toMatchObject({ success: true })
    expect(await manager.setEnabled(id, true)).toMatchObject({ success: true })
    const call = (method = 'getGroupMemories', room = conversationId) =>
      manager.pageRequest(id, 'extension.request', {
        method,
        params: { conversationId: room, text: '测试包', senderId: 'wxid_m' }
      })
    const grant = (
      enabled: boolean,
      permission:
        | 'memory.group.read'
        | 'memory.context.read'
        | 'memory.member.read' = 'memory.group.read'
    ) =>
      service.profileAction({
        conversationKey,
        subject,
        action: 'grant',
        extensionId: id,
        enabled,
        permission
      })
    expect(await call()).toMatchObject({ ok: false })
    await grant(true)
    expect(await call()).toMatchObject({ ok: true, result: [{ summary }] })
    const groupProfile = await call('getGroupProfile')
    expect(groupProfile).toMatchObject({ ok: true })
    expect(JSON.stringify(groupProfile)).not.toMatch(/待确认|抑郁症|调狗|也会提到/)
    expect(await call('getMemberProfile')).toMatchObject({ ok: false })
    expect(await call('getRelevantContext')).toMatchObject({ ok: false })
    await grant(true, 'memory.member.read')
    const memberProfile = await call('getMemberProfile')
    expect(memberProfile).toMatchObject({
      ok: true,
      result: {
        impression: '在北京做后端开发。',
        tags: expect.any(Array),
        interests: expect.any(Array),
        recentEvents: expect.any(Array),
        updatedAt: expect.any(Number)
      }
    })
    expect(JSON.stringify(memberProfile)).not.toMatch(/私有标签|专属印象|私人备注|atlas/)
    expect(await call('getMemberMemories')).toMatchObject({
      ok: true,
      result: [{ summary: '在北京做后端开发。' }]
    })
    await grant(true, 'memory.context.read')
    expect(await call('getRelevantContext')).toMatchObject({
      ok: true,
      result: { facts: [summary], preferences: [] }
    })
    expect(await call('getGroupMemories', 'other@chatroom')).toMatchObject({ ok: false })
    account = 'wxid_other'
    expect(await call()).toMatchObject({ ok: false })
    account = accountKey
    await grant(false)
    expect(await call()).toMatchObject({ ok: false })
    await grant(true)
    await manager.revokePermission(id, 'memory.group.read')
    expect(await call()).toMatchObject({ ok: false })
  } finally {
    await manager.dispose()
    service.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
