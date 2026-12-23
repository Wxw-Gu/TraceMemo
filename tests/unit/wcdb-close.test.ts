import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Wcdb4Client } from '../../src/main/wcdb4-client'

function setPrivate(target: object, key: string, value: unknown): void {
  Reflect.set(target, key, value)
}

function createFakeClient(
  handle: number,
  shutdown: ReturnType<typeof vi.fn>,
  extra: Record<string, unknown> = {}
): Wcdb4Client {
  const client = Object.create(Wcdb4Client.prototype) as Wcdb4Client
  setPrivate(client, 'nativeCallsInFlight', new Set<Promise<unknown>>())
  setPrivate(client, 'handle', handle)
  setPrivate(client, 'wcdbShutdown', shutdown)
  setPrivate(client, 'monitorStarted', false)
  setPrivate(client, 'displayNameCache', new Map())
  setPrivate(client, 'avatarCache', new Map())
  setPrivate(client, 'sessionStatusCache', new Map())
  setPrivate(client, 'groupNicknameCache', new Map())
  for (const [k, v] of Object.entries(extra)) {
    setPrivate(client, k, v)
  }
  return client
}

describe('Wcdb4Client shutdown', () => {
  beforeEach(() => {
    Wcdb4Client.resetRuntimeStateForTesting()
  })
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

  it('does not call wcdb_shutdown while another client remains active', async () => {
    const shutdown = vi.fn(() => 0)
    const first = createFakeClient(1, shutdown)
    const second = createFakeClient(2, shutdown)

    ;(first as unknown as { registerActiveClient: () => void }).registerActiveClient()
    ;(second as unknown as { registerActiveClient: () => void }).registerActiveClient()
    expect(Wcdb4Client.getActiveClientCount()).toBe(2)

    first.close()
    expect(shutdown).not.toHaveBeenCalled()
    expect(Wcdb4Client.getActiveClientCount()).toBe(1)

    await expect(second.closeAsync(1_000)).resolves.toBe(true)
    expect(shutdown).toHaveBeenCalledOnce()
    expect(Wcdb4Client.getActiveClientCount()).toBe(0)
  })

  it('defers wcdb_shutdown when explicit shutdownNative=false and flushes on runtime shutdown', async () => {
    const shutdown = vi.fn(() => 0)
    const probe = createFakeClient(10, shutdown)
    ;(probe as unknown as { registerActiveClient: () => void }).registerActiveClient()

    probe.close({ shutdownNative: false })
    expect(shutdown).not.toHaveBeenCalled()
    expect(Wcdb4Client.getActiveClientCount()).toBe(0)

    await expect(Wcdb4Client.shutdownNativeRuntimeAsync(1_000)).resolves.toBe(true)
    expect(shutdown).toHaveBeenCalledOnce()
  })

  it('does not call wcdb_shutdown while a peer client is still draining async calls', async () => {
    const shutdown = vi.fn(() => 0)
    let releaseFirst: (() => void) | undefined
    const pending = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const inFlight = new Set<Promise<unknown>>([pending])
    void pending.then(() => inFlight.delete(pending))

    const first = createFakeClient(1, shutdown, { nativeCallsInFlight: inFlight })
    const second = createFakeClient(2, shutdown)
    ;(first as unknown as { registerActiveClient: () => void }).registerActiveClient()
    ;(second as unknown as { registerActiveClient: () => void }).registerActiveClient()

    const firstClosing = first.closeAsync(1_000)
    second.close()
    expect(shutdown).not.toHaveBeenCalled()

    releaseFirst?.()
    await expect(firstClosing).resolves.toBe(true)
    expect(shutdown).toHaveBeenCalledOnce()
  })

  it('does not stop native monitor owned by a newer client', async () => {
    const stopMonitorPipe = vi.fn()
    const shutdown = vi.fn(() => 0)
    const oldClient = createFakeClient(1, shutdown, {
      wcdbStartMonitorPipe: { async: vi.fn((cb: (e: unknown, rc: number) => void) => cb(null, 0)) },
      wcdbGetMonitorPipeName: {
        async: vi.fn((out: [unknown], cb: (e: unknown, rc: number) => void) => {
          out[0] = { ptr: 1 }
          cb(null, 0)
        })
      },
      wcdbFreeString: vi.fn(),
      wcdbStopMonitorPipe: stopMonitorPipe,
      koffi: { decode: () => '/tmp/fixture.sock' },
      connectMonitorPipe: vi.fn()
    })
    const newClient = createFakeClient(2, shutdown, {
      wcdbStartMonitorPipe: { async: vi.fn((cb: (e: unknown, rc: number) => void) => cb(null, 0)) },
      wcdbGetMonitorPipeName: {
        async: vi.fn((out: [unknown], cb: (e: unknown, rc: number) => void) => {
          out[0] = { ptr: 2 }
          cb(null, 0)
        })
      },
      wcdbFreeString: vi.fn(),
      wcdbStopMonitorPipe: stopMonitorPipe,
      koffi: { decode: () => '/tmp/fixture.sock' },
      connectMonitorPipe: vi.fn()
    })
    ;(oldClient as unknown as { registerActiveClient: () => void }).registerActiveClient()
    ;(newClient as unknown as { registerActiveClient: () => void }).registerActiveClient()

    await expect(oldClient.startMonitor(() => {})).resolves.toBe(true)
    await expect(newClient.startMonitor(() => {})).resolves.toBe(true)

    oldClient.close({ shutdownNative: false })
    expect(stopMonitorPipe).not.toHaveBeenCalled()

    newClient.close()
    expect(stopMonitorPipe).toHaveBeenCalledOnce()
  })
})
