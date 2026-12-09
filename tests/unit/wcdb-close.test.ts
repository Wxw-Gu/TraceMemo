import { describe, expect, it, vi } from 'vitest'
import { Wcdb4Client } from '../../src/main/wcdb4-client'

function setPrivate(target: object, key: string, value: unknown): void {
  Reflect.set(target, key, value)
}

describe('Wcdb4Client shutdown', () => {
  it('invalidates only requested avatar cache entries', () => {
    const client = Object.create(Wcdb4Client.prototype) as Wcdb4Client
    const avatarCache = new Map([
      ['wxid_changed', 'https://old.example/avatar.jpg'],
      ['wxid_stable', 'data:image/png;base64,stable']
    ])
    setPrivate(client, 'avatarCache', avatarCache)

    client.invalidateAvatarCache(['wxid_changed'])

    expect(avatarCache).toEqual(
      new Map([['wxid_stable', 'data:image/png;base64,stable']])
    )
  })

  it('clears folded contact status snapshots when sessions are invalidated', () => {
    const client = Object.create(Wcdb4Client.prototype) as Wcdb4Client
    const statusCache = new Map([['group@chatroom', { isFolded: true, isMuted: false }]])
    setPrivate(client, 'sessionCacheGeneration', 3)
    setPrivate(client, 'cachedSessions', [{ username: 'group@chatroom' }])
    setPrivate(client, 'cachedChatTables', [{ name: 'Chat_group', db_number: 'group@chatroom' }])
    setPrivate(client, 'sessionStatusCache', statusCache)
    setPrivate(client, 'sessionStatusesUpdatedAt', Date.now())

    client.invalidateSessionCache()

    expect(statusCache.size).toBe(0)
    expect(client).toMatchObject({
      cachedSessions: null,
      cachedChatTables: null,
      sessionStatusesUpdatedAt: 0
    })
  })

  it('waits for tracked Koffi calls before shutting down the native runtime', async () => {
    const client = Object.create(Wcdb4Client.prototype) as Wcdb4Client
    const shutdown = vi.fn(() => 0)
    const inFlight = new Set<Promise<unknown>>()
    let finishCall: (() => void) | undefined
    const pending = new Promise<void>((resolve) => {
      finishCall = resolve
    })
    inFlight.add(pending)
    void pending.then(() => inFlight.delete(pending))

    setPrivate(client, 'nativeCallsInFlight', inFlight)
    setPrivate(client, 'handle', 1)
    setPrivate(client, 'wcdbShutdown', shutdown)
    setPrivate(client, 'monitorStarted', false)
    setPrivate(client, 'displayNameCache', new Map())
    setPrivate(client, 'avatarCache', new Map())
    setPrivate(client, 'sessionStatusCache', new Map())
    setPrivate(client, 'groupNicknameCache', new Map())

    const closing = client.closeAsync(1_000)
    expect(shutdown).not.toHaveBeenCalled()

    finishCall?.()
    await expect(closing).resolves.toBe(true)
    expect(shutdown).toHaveBeenCalledOnce()
  })

  it('skips wcdb_shutdown when in-flight async calls do not drain within timeout', async () => {
    const client = Object.create(Wcdb4Client.prototype) as Wcdb4Client
    const shutdown = vi.fn(() => 0)
    const inFlight = new Set<Promise<unknown>>()
    const neverSettled = new Promise<void>(() => {})
    inFlight.add(neverSettled)

    setPrivate(client, 'nativeCallsInFlight', inFlight)
    setPrivate(client, 'handle', 1)
    setPrivate(client, 'wcdbShutdown', shutdown)
    setPrivate(client, 'monitorStarted', false)
    setPrivate(client, 'displayNameCache', new Map())
    setPrivate(client, 'avatarCache', new Map())
    setPrivate(client, 'sessionStatusCache', new Map())
    setPrivate(client, 'groupNicknameCache', new Map())

    await expect(client.closeAsync(30)).resolves.toBe(false)
    expect(shutdown).not.toHaveBeenCalled()
  })

  it('restores async batch voice results to request order', async () => {
    const client = Object.create(Wcdb4Client.prototype) as Wcdb4Client
    setPrivate(client, 'wcdbGetVoiceDataBatch', vi.fn())
    setPrivate(
      client,
      'callJsonAsync',
      vi.fn().mockResolvedValue([
        { index: 1, success: false, error: 'missing' },
        { index: 0, Success: true, hex: 'aabb' }
      ])
    )

    await expect(
      client.getVoiceDataBatch([
        { sessionId: 'a', createTime: 1, localId: 10, candidates: ['a'] },
        { sessionId: 'b', createTime: 2, localId: 20, candidates: ['b'] }
      ])
    ).resolves.toEqual([
      { success: true, hex: 'aabb', error: '' },
      { success: false, hex: undefined, error: 'missing' }
    ])
  })

  it('uses the async Koffi path for a single voice lookup and releases the result', async () => {
    const client = Object.create(Wcdb4Client.prototype) as Wcdb4Client
    const nativePointer = { value: 'aabb' }
    const freeString = vi.fn()
    const nativeFunction = {
      async: vi.fn((...args: unknown[]) => {
        const outHex = args.at(-2) as [unknown]
        const callback = args.at(-1) as (error: unknown, code: number) => void
        outHex[0] = nativePointer
        queueMicrotask(() => callback(null, 0))
      })
    }
    setPrivate(client, 'wcdbGetVoiceData', nativeFunction)
    setPrivate(client, 'wcdbFreeString', freeString)
    setPrivate(client, 'handle', 1)
    setPrivate(client, 'closing', false)
    setPrivate(client, 'nativeCallsInFlight', new Set())
    setPrivate(
      client,
      'decodeHexPtr',
      vi.fn(() => 'aabb')
    )

    await expect(client.getVoiceData('session', 100, ['session'], 10, 20)).resolves.toEqual({
      success: true,
      hex: 'aabb',
      error: ''
    })
    expect(nativeFunction.async).toHaveBeenCalledOnce()
    expect(freeString).toHaveBeenCalledWith(nativePointer)
  })
})
