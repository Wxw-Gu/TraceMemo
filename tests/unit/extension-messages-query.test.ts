import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FormattedMessage } from '../../src/main/services/chat-service'
import type {
  ExtensionMessagesQueryRequest,
  ExtensionQueriedMessage
} from '../../src/shared/extensions/rpc'

const chatFixture = vi.hoisted(() => ({
  dataset: [] as FormattedMessage[],
  listMessagesAsync: vi.fn(),
  resolveMd5: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => '/tmp/tm-ext-query-fixture',
    getPath: () => '/tmp/tm-ext-query-fixture'
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (plain: string) => Buffer.from(plain, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8')
  }
}))

vi.mock('../../src/main/services/chat-service', () => ({
  getChatDb: () => null,
  getSelfAccountInfo: () => ({ wxid: 'wxid_fixture_self' }),
  isReady: () => true,
  listContacts: () => [],
  listMessagesAsync: chatFixture.listMessagesAsync,
  resolveMd5: chatFixture.resolveMd5
}))

import { paginateQueriedMessages } from '../../src/main/extensions/extension-media-gateway'
import { queryConversationMessages } from '../../src/main/extensions/extension-service'

function makeFormattedMessage(input: {
  localId: number
  serverId?: string
  createTime: number
  type?: string
  content?: string
  senderId?: string
  name?: string
  isSender?: boolean
}): FormattedMessage {
  return {
    id: String(input.localId),
    localId: input.localId,
    ...(input.serverId ? { serverId: input.serverId } : {}),
    createTime: input.createTime,
    from: input.isSender ? 'assistant' : 'user',
    isSender: input.isSender === true,
    type: input.type ?? '普通文本',
    datetime: '2026-12-20 12:00:00',
    content: input.content ?? `msg-${input.serverId ?? input.localId}`,
    senderId: input.senderId ?? 'wxid_fixture_member',
    name: input.name ?? '测试成员'
  }
}

function encodeRefStub(ref: {
  accountId: string
  conversationId: string
  messageId: string
  localId?: string
  timestamp?: number
}): string {
  return `ref:${ref.conversationId}:${ref.messageId}:${ref.timestamp ?? 0}`
}

function toExpectedQueriedMessages(
  conversationId: string,
  accountId: string,
  rows: FormattedMessage[]
): ExtensionQueriedMessage[] {
  return rows.map((msg) => {
    const messageId = msg.serverId || String(msg.localId ?? msg.id)
    const timestamp = Math.round((msg.createTime ?? 0) * 1000)
    const type = msg.type === '图片' ? 'image' : msg.type === '语音' ? 'voice' : 'text'
    return {
      messageId,
      messageRef: encodeRefStub({
        accountId,
        conversationId,
        messageId,
        ...(msg.localId !== undefined ? { localId: String(msg.localId) } : {}),
        timestamp
      }),
      conversationId,
      ...(msg.senderId ? { senderId: msg.senderId } : {}),
      ...(msg.name ? { senderName: msg.name } : {}),
      isSelf: msg.isSender === true,
      type,
      ...(type === 'text' && msg.content ? { text: msg.content } : {}),
      timestamp
    }
  })
}

describe('queryConversationMessages 毫秒边界与同秒分页连续性', () => {
  const conversationId = 'fixture-group@chatroom'
  const accountId = 'wxid_fixture_self'

  beforeEach(() => {
    chatFixture.dataset = []
    chatFixture.resolveMd5.mockReset().mockReturnValue({
      m_nsUsrName: conversationId,
      m_nsNickName: '测试群',
      md5: 'fixture-group-md5',
      type: 'group'
    })
    chatFixture.listMessagesAsync
      .mockReset()
      .mockImplementation(
        async (
          _md5: string,
          startSec?: number,
          endSec?: number,
          options?: { limit?: number }
        ): Promise<FormattedMessage[]> => {
          const filtered = chatFixture.dataset
            .filter((item) => {
              const t = item.createTime ?? 0
              if (startSec && t < startSec) return false
              if (endSec && t > endSec) return false
              return true
            })
            .sort(
              (a, b) =>
                (a.createTime ?? 0) - (b.createTime ?? 0) || (a.localId ?? 0) - (b.localId ?? 0)
            )
          return options?.limit && filtered.length > options.limit
            ? filtered.slice(-options.limit)
            : filtered
        }
      )
  })

  it('毫秒级 startTime/endTime 不会因秒级取整读入越界行而提前截断合法历史消息', async () => {
    // 1_700_000_000s (1_700_000_000_000ms) 与 1_700_000_005s (1_700_000_005_000ms) 各放 6 条越界消息；
    // 查询区间 [1_700_000_000_500, 1_700_000_004_500] 内只有 4 条合法消息（001s..004s）。
    chatFixture.dataset = [
      ...Array.from({ length: 6 }, (_, i) =>
        makeFormattedMessage({
          localId: i + 1,
          serverId: `out-old-${i + 1}`,
          createTime: 1_700_000_000
        })
      ),
      makeFormattedMessage({ localId: 101, serverId: 'valid-1', createTime: 1_700_000_001 }),
      makeFormattedMessage({ localId: 102, serverId: 'valid-2', createTime: 1_700_000_002 }),
      makeFormattedMessage({ localId: 103, serverId: 'valid-3', createTime: 1_700_000_003 }),
      makeFormattedMessage({ localId: 104, serverId: 'valid-4', createTime: 1_700_000_004 }),
      ...Array.from({ length: 6 }, (_, i) =>
        makeFormattedMessage({
          localId: 200 + i + 1,
          serverId: `out-new-${i + 1}`,
          createTime: 1_700_000_005
        })
      )
    ]

    const firstPage = await queryConversationMessages(
      {
        conversationId,
        startTime: 1_700_000_000_500,
        endTime: 1_700_000_004_500,
        limit: 2
      },
      accountId,
      encodeRefStub
    )

    expect(chatFixture.listMessagesAsync).toHaveBeenCalledWith(
      'fixture-group-md5',
      1_700_000_001,
      1_700_000_004,
      { limit: 3 },
      '',
      'unknown'
    )
    expect(firstPage.messages.map((m) => m.messageId)).toEqual(['valid-3', 'valid-4'])
    expect(firstPage.hasMore).toBe(true)
    expect(firstPage.nextCursor).toBeTruthy()

    const secondPage = await queryConversationMessages(
      {
        conversationId,
        startTime: 1_700_000_000_500,
        endTime: 1_700_000_004_500,
        limit: 2,
        cursor: firstPage.nextCursor
      },
      accountId,
      encodeRefStub
    )
    expect(secondPage.messages.map((m) => m.messageId)).toEqual(['valid-1', 'valid-2'])
    expect(secondPage.hasMore).toBe(false)

    // 整秒毫秒边界（闭区间）必须保留对应整秒消息。
    const exactBoundary = await queryConversationMessages(
      {
        conversationId,
        startTime: 1_700_000_001_000,
        endTime: 1_700_000_004_000,
        limit: 10
      },
      accountId,
      encodeRefStub
    )
    expect(exactBoundary.messages.map((m) => m.messageId)).toEqual([
      'valid-1',
      'valid-2',
      'valid-3',
      'valid-4'
    ])

    // 亚秒空窗口（不含任何整秒点）应直接返回空页，绝不向底层发起 endSec=0 等越界查询。
    chatFixture.listMessagesAsync.mockClear()
    const subSecondEmpty = await queryConversationMessages(
      {
        conversationId,
        startTime: 1_700_000_002_200,
        endTime: 1_700_000_002_800,
        limit: 5
      },
      accountId,
      encodeRefStub
    )
    expect(subSecondEmpty).toEqual({ messages: [], hasMore: false })
    expect(chatFixture.listMessagesAsync).not.toHaveBeenCalled()
  })

  it('同秒消息的底层 localId 顺序与 SDK messageId 顺序相反时，任意页大小翻页均不漏不重且与全量分页严格一致', async () => {
    // 在 1_700_000_010s 与 1_700_000_011s 构造 localId 递增方向与 serverId 字典序不一致的多条同秒消息。
    chatFixture.dataset = [
      makeFormattedMessage({ localId: 1, serverId: 'srv-09-root', createTime: 1_700_000_009 }),
      makeFormattedMessage({ localId: 2, serverId: 'srv-10-y', createTime: 1_700_000_010 }),
      makeFormattedMessage({ localId: 3, serverId: 'srv-10-b', createTime: 1_700_000_010 }),
      makeFormattedMessage({ localId: 4, serverId: 'srv-10-p', createTime: 1_700_000_010 }),
      makeFormattedMessage({ localId: 5, serverId: 'srv-11-z', createTime: 1_700_000_011 }),
      makeFormattedMessage({ localId: 6, serverId: 'srv-11-a', createTime: 1_700_000_011 }),
      makeFormattedMessage({ localId: 7, serverId: 'srv-11-m', createTime: 1_700_000_011 }),
      makeFormattedMessage({ localId: 8, serverId: 'srv-11-c', createTime: 1_700_000_011 }),
      makeFormattedMessage({ localId: 9, serverId: 'srv-11-k', createTime: 1_700_000_011 }),
      makeFormattedMessage({ localId: 10, serverId: 'srv-12-head', createTime: 1_700_000_012 })
    ]

    const fullMapped = toExpectedQueriedMessages(conversationId, accountId, chatFixture.dataset)
    const startTime = 1_700_000_009_000
    const endTime = 1_700_000_012_000

    for (const order of [undefined, 'desc', 'asc'] as const) {
      for (const limit of [1, 2, 3, 4, 5, 10]) {
        chatFixture.listMessagesAsync.mockClear()
        const actualPages: string[][] = []
        const expectedPages: string[][] = []

        let actualCursor: string | undefined
        let expectedCursor: string | undefined

        for (let step = 0; step < 20; step += 1) {
          const req: ExtensionMessagesQueryRequest = {
            conversationId,
            startTime,
            endTime,
            limit,
            ...(order ? { order } : {}),
            ...(actualCursor ? { cursor: actualCursor } : {})
          }
          const expectedReq: ExtensionMessagesQueryRequest = {
            conversationId,
            startTime,
            endTime,
            limit,
            ...(order ? { order } : {}),
            ...(expectedCursor ? { cursor: expectedCursor } : {})
          }

          const actual = await queryConversationMessages(req, accountId, encodeRefStub)
          const expected = paginateQueriedMessages(fullMapped, expectedReq)

          expect(actual).toEqual(expected)
          actualPages.push(actual.messages.map((m) => m.messageId))
          expectedPages.push(expected.messages.map((m) => m.messageId))

          if (!actual.hasMore) break
          actualCursor = actual.nextCursor
          expectedCursor = expected.nextCursor
        }

        expect(actualPages).toEqual(expectedPages)
        const flattened = actualPages.flat()
        expect(flattened).toHaveLength(chatFixture.dataset.length)
        expect(new Set(flattened).size).toBe(chatFixture.dataset.length)

        // 逆序/默认模式且无类型过滤时，绝不能对跨秒全区间发起无 limit 的全表扫描。
        if (order !== 'asc') {
          for (const call of chatFixture.listMessagesAsync.mock.calls) {
            const [, callStart, callEnd, callOptions] = call as [
              string,
              number,
              number,
              { limit?: number } | undefined
            ]
            if (callOptions?.limit === undefined) {
              expect(callStart).toBe(callEnd)
            }
          }
        }
      }
    }
  })
})
