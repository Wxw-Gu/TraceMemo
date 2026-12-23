import { describe, expect, it, vi } from 'vitest'
import { Wcdb4Client } from '../../src/main/wcdb4-client'
import { WechatDb, type WechatMessage } from '../../src/main/wechat-db'

describe('WechatDb chat table mapping', () => {
  it('reads a new conversation after session invalidation without reopening the database', async () => {
    const username = 'wxid_fixture_new'
    const getMessagesAsync = vi.fn(async (user: string) => [{ msgContent: user, raw: {} }])
    const client = Object.assign(Object.create(Wcdb4Client.prototype), {
      cachedSessions: [{ username: 'wxid_fixture_existing' }],
      sessionCacheGeneration: 0,
      sessionStatusCache: new Map(),
      getMessagesAsync
    }) as Wcdb4Client
    const db = new WechatDb('', undefined, client)
    const md5 = db.md5(username)

    expect(await db.getUserMessagesAsync(md5)).toEqual([])
    const rescan = vi.spyOn(client.getChatTables(), Symbol.iterator)
    expect(await db.getUserMessagesAsync(md5)).toEqual([])
    expect(rescan).not.toHaveBeenCalled()
    expect(getMessagesAsync).not.toHaveBeenCalled()

    client.invalidateSessionCache()
    Object.assign(client, { cachedSessions: [{ username: 'wxid_fixture_existing' }, { username }] })
    expect(await db.getUserMessagesAsync(md5)).toEqual([{ msgContent: username, raw: {} }])
    expect(getMessagesAsync).toHaveBeenCalledOnce()
  })

  it('refreshes a seeded mapping on a miss and reuses it for other read paths', async () => {
    const known = { name: 'Chat_known', db_number: 'wxid_fixture_known' }
    const group = { name: 'Chat_new', db_number: 'fixture_new@chatroom' }
    const tables = [known, group]
    const client = {
      getChatTables: vi.fn(() => tables),
      getMessages: vi.fn(() => []),
      getMessagesAsync: vi.fn(async () => []),
      countVoiceMessagesAsync: vi.fn(async () => 2),
      getGroupMembers: vi.fn(() => [{ m_nsUsrName: 'wxid_fixture_member', nickname: 'Member' }])
    }
    const db = new WechatDb('', undefined, client as unknown as Wcdb4Client, [known])

    db.getUserMessages('known')
    expect(client.getChatTables).not.toHaveBeenCalled()
    expect(db.getGroupMembersForChat('new')).toEqual({ wxid_fixture_member: 'Member' })
    db.getUserMessages('new', 1, 2)
    await db.getUserMessagesForExport('new', 1, 2)
    expect(await db.getUserVoiceMessageCountAsync('new', 1, 2)).toBe(2)
    expect(client.getMessages).toHaveBeenLastCalledWith(group.db_number, 1, 2, undefined)
    expect(client.getMessagesAsync).toHaveBeenCalledWith(group.db_number, 1, 2)
    expect(client.countVoiceMessagesAsync).toHaveBeenCalledWith(group.db_number, 1, 2)
    expect(client.getChatTables).toHaveBeenCalledOnce()
  })
})

describe('WechatDb normalized messages', () => {
  it('keeps normalized identity fields when raw table columns conflict', async () => {
    const normalized = {
      mesLocalID: '1',
      serverId: 'server-1',
      mesDes: 0,
      messageType: '1',
      msgCreateTime: '1731327263',
      msgContent: 'fixture',
      sender: 'wxid_self',
      senderNickname: 'Nanin',
      raw: {
        mesDes: 1,
        sender: '',
        senderNickname: ''
      }
    }
    const client = { getMessagesAsync: vi.fn(async () => [normalized]) }
    const db = Object.assign(Object.create(WechatDb.prototype), {
      wcdb4Client: client,
      chatMd5ToUsername: new Map([['fixture-md5', 'fixture-user']]),
      ensureChatTableMapping: vi.fn()
    }) as WechatDb

    const start = Math.floor(new Date(2024, 10, 11).getTime() / 1000)
    const end = Math.floor(new Date(2024, 11, 1).getTime() / 1000)
    const messages = await db.getUserMessagesForExport('fixture-md5', start, end)

    expect(messages[0]).toMatchObject({
      mesDes: 0,
      sender: 'wxid_self',
      senderNickname: 'Nanin'
    })
  })

  it('passes time bounds, then filters, deduplicates and sorts in application code', async () => {
    const row = (id: string, createTime: number): WechatMessage => ({
      mesLocalID: id,
      serverId: `server-${id}`,
      mesDes: 0,
      messageType: '1',
      msgCreateTime: String(createTime),
      msgContent: id,
      raw: {}
    })
    const start = Math.floor(new Date(2025, 0, 1).getTime() / 1000)
    const end = Math.floor(new Date(2025, 0, 4).getTime() / 1000)
    const shardBoundaryMessage = row('jan-2-boundary', start + 32 * 60 * 60)
    const rows = [
      row('before-range', start - 1),
      row('newest', start + 48 * 60 * 60),
      shardBoundaryMessage,
      { ...shardBoundaryMessage },
      row('after-range', end + 1)
    ]
    const getMessagesAsync = vi.fn(
      async (_username: string, startTime?: number, endTime?: number) =>
        rows.filter((message) => {
          const createTime = Number(message.msgCreateTime)
          return (!startTime || createTime >= startTime) && (!endTime || createTime <= endTime)
        })
    )
    const db = Object.assign(Object.create(WechatDb.prototype), {
      wcdb4Client: { getMessagesAsync },
      chatMd5ToUsername: new Map([['fixture-md5', 'fixture-user']]),
      ensureChatTableMapping: vi.fn()
    }) as WechatDb

    const messages = await db.getUserMessagesForExport('fixture-md5', start, end)

    expect(getMessagesAsync).toHaveBeenCalledOnce()
    expect(getMessagesAsync).toHaveBeenCalledWith('fixture-user', start, end)
    expect(messages.map((message) => message.mesLocalID)).toEqual(['jan-2-boundary', 'newest'])
  })
})
