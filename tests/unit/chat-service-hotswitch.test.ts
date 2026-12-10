import { afterEach, describe, expect, it, vi } from 'vitest'
import { WechatDb } from '../../src/main/wechat-db'
import {
  getChatDb,
  isReady,
  reopenWithRootAsync,
  replaceChatDbAsync,
  setChatDb,
  switchChatDbAsync,
  testConnection
} from '../../src/main/services/chat-service'

const KEY_A = 'a'.repeat(64)
const KEY_B = 'b'.repeat(64)
const KEY_BAD = 'f'.repeat(64)

interface FakeDbHandle {
  db: WechatDb
  close: ReturnType<typeof vi.fn>
  closeAsync: ReturnType<typeof vi.fn>
  getSessions: ReturnType<typeof vi.fn>
  getSessionsAsync: ReturnType<typeof vi.fn>
}

function makeFakeDb(key: string, root: string): FakeDbHandle {
  const close = vi.fn()
  const closeAsync = vi.fn(async () => true)
  const getSessions = vi.fn(() => [{ username: 'wxid_fixture_a', nickname: '张三' }])
  const getSessionsAsync = vi.fn(async () => [{ username: 'wxid_fixture_a', nickname: '张三' }])
  const client = {
    getKey: () => key,
    getAccountRoot: () => root,
    getSessions,
    getSessionsAsync,
    getChatTables: () => [{ name: 'Chat_1', db_number: 'wxid_fixture_a' }],
    getMessages: () => [],
    getMyUsernameCandidates: () => ['wxid_fixture_self']
  }
  const db = {
    close,
    closeAsync,
    getWcdb4Client: () => client
  } as unknown as WechatDb
  return { db, close, closeAsync, getSessions, getSessionsAsync }
}

describe('chat-service hot switch and validation isolation', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    setChatDb(null)
  })

  it('passes shutdownNative=false to previous db on setChatDb replacement and true on disconnect', () => {
    const first = makeFakeDb(KEY_A, '/tmp/fixture-account-a')
    const second = makeFakeDb(KEY_B, '/tmp/fixture-account-b')

    expect(setChatDb(first.db)).toBe(true)
    expect(setChatDb(second.db)).toBe(true)
    expect(first.close).toHaveBeenCalledWith({ shutdownNative: false })
    expect(getChatDb()).toBe(second.db)

    expect(setChatDb(null)).toBe(true)
    expect(second.close).toHaveBeenCalledWith({ shutdownNative: true })
    expect(isReady()).toBe(false)
  })

  it('replaces connection asynchronously and drains previous db without global shutdown', async () => {
    const first = makeFakeDb(KEY_A, '/tmp/fixture-account-a')
    const second = makeFakeDb(KEY_B, '/tmp/fixture-account-b')

    setChatDb(first.db)
    await expect(replaceChatDbAsync(second.db, 500)).resolves.toBe(true)
    expect(first.closeAsync).toHaveBeenCalledWith(500, { shutdownNative: false })
    expect(getChatDb()).toBe(second.db)

    await expect(replaceChatDbAsync(null, 500)).resolves.toBe(true)
    expect(second.closeAsync).toHaveBeenCalledWith(500, { shutdownNative: true })
    expect(isReady()).toBe(false)
  })

  it('reopenWithRootAsync probes new target, drains old db, and swaps cleanly', async () => {
    const initial = makeFakeDb(KEY_A, '/tmp/fixture-account-a')
    const probe = makeFakeDb(KEY_A, '/tmp/fixture-account-a-new')
    const finalDb = makeFakeDb(KEY_A, '/tmp/fixture-account-a-new')

    setChatDb(initial.db)
    const createSpy = vi
      .spyOn(WechatDb, 'create')
      .mockResolvedValueOnce(probe.db)
      .mockResolvedValueOnce(finalDb.db)

    const result = await reopenWithRootAsync('/tmp/fixture-account-a-new', 1_000)

    expect(result).toMatchObject({ success: true, db: finalDb.db })
    expect(createSpy).toHaveBeenCalledTimes(2)
    expect(probe.closeAsync).toHaveBeenCalledWith(1_000, { shutdownNative: false })
    expect(initial.closeAsync).toHaveBeenCalledWith(1_000)
    expect(getChatDb()).toBe(finalDb.db)
  })

  it('preserves active connection when hot-switch probe fails', async () => {
    const initial = makeFakeDb(KEY_A, '/tmp/fixture-account-a')
    setChatDb(initial.db)

    vi.spyOn(WechatDb, 'create').mockRejectedValueOnce(new Error('密钥与当前账号不匹配'))

    const result = await switchChatDbAsync(KEY_BAD, '/tmp/fixture-account-b', 1_000)

    expect(result.success).toBe(false)
    expect(result.recovered).toBe(true)
    expect(initial.closeAsync).not.toHaveBeenCalled()
    expect(getChatDb()).toBe(initial.db)
  })

  it('rolls back to previous connection when final reopen fails after draining old connection', async () => {
    const initial = makeFakeDb(KEY_A, '/tmp/fixture-account-a')
    const probe = makeFakeDb(KEY_B, '/tmp/fixture-account-b')
    const restored = makeFakeDb(KEY_A, '/tmp/fixture-account-a')
    setChatDb(initial.db)

    vi.spyOn(WechatDb, 'create')
      .mockResolvedValueOnce(probe.db)
      .mockRejectedValueOnce(new Error('transient io error'))
      .mockResolvedValueOnce(restored.db)

    const result = await switchChatDbAsync(KEY_B, '/tmp/fixture-account-b', 1_000)

    expect(result.success).toBe(false)
    expect(result.recovered).toBe(true)
    expect(getChatDb()).toBe(restored.db)
    expect(isReady()).toBe(true)
  })

  it('clears active connection instead of leaving dead state when both reopen and rollback fail', async () => {
    const initial = makeFakeDb(KEY_A, '/tmp/fixture-account-a')
    const probe = makeFakeDb(KEY_B, '/tmp/fixture-account-b')
    setChatDb(initial.db)

    vi.spyOn(WechatDb, 'create')
      .mockResolvedValueOnce(probe.db)
      .mockRejectedValueOnce(new Error('reopen failed'))
      .mockRejectedValueOnce(new Error('rollback failed'))

    const result = await switchChatDbAsync(KEY_B, '/tmp/fixture-account-b', 1_000)

    expect(result.success).toBe(false)
    expect(result.recovered).toBe(false)
    expect(getChatDb()).toBeNull()
    expect(isReady()).toBe(false)
  })

  it('keeps active connection intact when testConnection rejects invalid format', () => {
    const initial = makeFakeDb(KEY_A, '/tmp/fixture-account-a')
    setChatDb(initial.db)

    const result = testConnection('invalid-key')
    expect(result).toMatchObject({ success: false, code: 'INVALID_FORMAT' })
    expect(getChatDb()).toBe(initial.db)
    expect(initial.close).not.toHaveBeenCalled()
  })

  it('rejects mismatched key against the same physical root without touching WCDB pool', async () => {
    const initial = makeFakeDb(KEY_A, '/tmp/fixture-account-a')
    setChatDb(initial.db)
    const createSpy = vi.spyOn(WechatDb, 'create')

    const probeResult = testConnection(KEY_BAD, '/tmp/fixture-account-a')
    expect(probeResult).toMatchObject({ success: false, code: 'ACCOUNT_MISMATCH' })

    const switchResult = await switchChatDbAsync(KEY_BAD, '/tmp/fixture-account-a', 1_000)
    expect(switchResult.success).toBe(false)
    expect(switchResult.recovered).toBe(true)
    expect(createSpy).not.toHaveBeenCalled()
    expect(getChatDb()).toBe(initial.db)
  })
})
