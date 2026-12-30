import fs from 'fs-extra'
import crypto from 'crypto'
import { DatabaseSync } from 'node:sqlite'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  resolveWindowsNativeAccountRoot,
  Wcdb4Client,
  type Wcdb4Message
} from '../../src/main/wcdb4-client'

const message = (id: string, year: number, serverId = `server-${id}`): Wcdb4Message => ({
  mesLocalID: id,
  serverId,
  mesDes: 0,
  messageType: '1',
  msgCreateTime: String(Math.floor(Date.UTC(year, 0, 1) / 1000)),
  msgContent: `fixture-${year}`,
  raw: {}
})

describe('WCDB message shard pagination', () => {
  const temporaryDirectories: string[] = []

  afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) fs.removeSync(directory)
  })

  it('keeps messages whose local ids repeat across database shards', async () => {
    const cursor = vi.fn(async () => [
      message('1', 2024, 'server-2024'),
      message('1', 2025, 'server-2025')
    ])
    const client = Object.assign(Object.create(Wcdb4Client.prototype), {
      getMessagesByCursorAsync: cursor
    }) as Wcdb4Client

    const result = await client.getMessagesAsync('fixture@chatroom')

    expect(result).toHaveLength(2)
    expect(result.map((item) => item.serverId)).toEqual(['server-2024', 'server-2025'])
  })

  it('merges cursor and all-store rows for a bounded cross-year page', async () => {
    const cursor = vi.fn(async () => [message('2025', 2025)])
    const tableScan = vi.fn(async () => [message('2017', 2017), message('2025', 2025)])
    const client = Object.assign(Object.create(Wcdb4Client.prototype), {
      wcdbGetMessageTableStats: vi.fn(),
      wcdbExecQuery: vi.fn(),
      getMessagesByCursorAsync: cursor,
      getMessagesByTableScanAsync: tableScan
    }) as Wcdb4Client

    const result = await client.getMessagesAsync(
      'fixture@chatroom',
      undefined,
      Math.floor(Date.UTC(2026, 0, 1) / 1000),
      { limit: 20 }
    )

    expect(tableScan).toHaveBeenCalledOnce()
    expect(result.map((item) => item.msgContent)).toEqual(['fixture-2017', 'fixture-2025'])
  })

  it('reports an unsupported shard query instead of claiming history ended', async () => {
    const client = Object.assign(Object.create(Wcdb4Client.prototype), {
      getMessagesByCursorAsync: vi.fn(async () => [])
    }) as Wcdb4Client

    await expect(
      client.getMessagesAsync('fixture@chatroom', undefined, 1_767_225_600, { limit: 20 })
    ).rejects.toThrow('无法检查历史消息分片')
  })

  it('falls back to biz_message shards for official-account sessions', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wxe-biz-shards-'))
    temporaryDirectories.push(root)
    const messageRoot = path.join(root, 'db_storage', 'message')
    fs.ensureDirSync(messageRoot)
    const bizDbPath = path.join(messageRoot, 'biz_message_0.db')
    fs.writeFileSync(bizDbPath, '')

    const client = Object.assign(Object.create(Wcdb4Client.prototype), {
      dbStoragePath: path.join(root, 'db_storage'),
      wcdbGetMessageTableStats: null,
      wcdbExecQuery: vi.fn(),
      callJson: vi.fn(() => [{ name: 'Msg_19cde0e21f4f938ca1fcebd7146dbbd2' }])
    }) as Wcdb4Client

    const stores = Reflect.get(client, 'listMessageStores').call(client, 'gh_23069e016533')

    expect(stores).toEqual([
      {
        tableName: 'Msg_19cde0e21f4f938ca1fcebd7146dbbd2',
        dbPath: bizDbPath
      }
    ])
  })

  it.each(['wxid_fixture_peer', 'fixture@chatroom'])(
    'reads %s from all canonical shards when native discovery is empty',
    async (username) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wxe-message-fallback-'))
      temporaryDirectories.push(root)
      const dbStoragePath = path.join(root, 'db_storage')
      const messageRoot = path.join(dbStoragePath, 'message')
      fs.ensureDirSync(messageRoot)
      for (const name of [
        'message_0.db',
        'message_7.db',
        'message_6.db',
        'message_0 (同步冲突).db',
        'biz_message_0.db'
      ]) {
        fs.writeFileSync(path.join(messageRoot, name), '')
      }
      const tableName = `Msg_${crypto.createHash('md5').update(username).digest('hex')}`
      const query = vi.fn((_kind: string, dbPath: string, sql: string) => {
        if (sql.includes('sqlite_master')) {
          return dbPath.endsWith('message_6.db')
            ? [{ name: 'Name2Id' }]
            : [{ name: tableName }, { name: 'Name2Id' }]
        }
        expect(sql).toContain('n.user_name AS sender_username')
        expect(sql).toContain('n.rowid = m.real_sender_id')
        expect(sql).toContain('"create_time" <= 1800000000')
        // Sync queries keep their established ordering; async pagination adds a
        // stable local-id tie break and an explicit first-page offset.
        expect(sql).toMatch(
          /ORDER BY "create_time" DESC(?:, "local_id" DESC)? LIMIT 20(?: OFFSET 0)?/
        )
        const isLatestShard = dbPath.endsWith('message_7.db')
        return [
          {
            local_id: 1,
            server_id: isLatestShard ? 'fixture-new' : 'fixture-old',
            local_type: 1,
            create_time: isLatestShard ? 1700000001 : 1700000000,
            message_content: 'fixture text',
            sender_username: isLatestShard ? 'wxid_self' : 'wxid_peer'
          }
        ]
      })
      const stats = vi.fn(() => [])
      const client = Object.assign(Object.create(Wcdb4Client.prototype), {
        dbStoragePath,
        accountRoot: path.join(root, 'wxid_self'),
        wxid: 'wxid_self',
        displayNameCache: new Map(),
        avatarCache: new Map(),
        wcdbGetMessageTableStats: stats,
        wcdbExecQuery: query,
        getMessagesByCursor: vi.fn(() => []),
        getMessagesByCursorAsync: vi.fn(async () => []),
        getGroupNicknames: vi.fn(() => new Map()),
        callJson: vi.fn((call) => call(1, [null])),
        callJsonAsync: vi.fn(async (fn, ...args) => fn(...args))
      }) as Wcdb4Client
      // The synchronous FFI callback includes handle/output arguments.
      const syncQuery = vi.fn((_handle, kind, dbPath, sql) => query(kind, dbPath, sql))
      Reflect.set(client, 'wcdbExecQuery', syncQuery)
      const synchronous = client.getMessages(username, undefined, 1800000000, { limit: 20 })
      Reflect.set(client, 'wcdbExecQuery', query)
      const asynchronous = await client.getMessagesAsync(username, undefined, 1800000000, {
        limit: 20
      })

      expect(asynchronous).toEqual(synchronous)
      expect(asynchronous.map((row) => [row.serverId, row.sender, row.mesDes])).toEqual([
        ['fixture-old', 'wxid_peer', 1],
        ['fixture-new', 'wxid_self', 0]
      ])
      expect(query).toHaveBeenCalledTimes(10)
      expect(query.mock.calls.every(([, dbPath]) => /message_(0|6|7)\.db$/.test(dbPath))).toBe(true)
    }
  )

  it('creates a stable ASCII junction for a Windows account path containing Chinese', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wxe-path-bridge-'))
    temporaryDirectories.push(root)
    const publicRoot = path.join(root, 'Public')
    const accountRoot = path.join(root, '微信聊天记录', 'wxid_fixture')
    fs.ensureDirSync(path.join(accountRoot, 'db_storage'))

    const first = resolveWindowsNativeAccountRoot(accountRoot, {
      platform: 'win32',
      publicRoot
    })
    const second = resolveWindowsNativeAccountRoot(accountRoot, {
      platform: 'win32',
      publicRoot
    })

    expect(first).toBe(second)
    expect(first).not.toContain('微信聊天记录')
    expect(first).toContain(path.join('TraceMemo', 'path-bridges'))
    expect(fs.realpathSync(first)).toBe(fs.realpathSync(accountRoot))
  })

  it('reuses an existing legacy Windows path bridge without creating a new one', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wxe-legacy-path-bridge-'))
    temporaryDirectories.push(root)
    const publicRoot = path.join(root, 'Public')
    const accountRoot = path.join(root, '微信聊天记录', 'wxid_legacy')
    fs.ensureDirSync(path.join(accountRoot, 'db_storage'))
    const bridgeId = crypto
      .createHash('sha256')
      .update(path.resolve(accountRoot).toLowerCase())
      .digest('hex')
      .slice(0, 24)
    const legacyBridge = path.join(publicRoot, 'WechatExplorer', 'path-bridges', bridgeId)
    fs.ensureDirSync(path.dirname(legacyBridge))
    fs.symlinkSync(accountRoot, legacyBridge, 'junction')

    expect(resolveWindowsNativeAccountRoot(accountRoot, { platform: 'win32', publicRoot })).toBe(
      legacyBridge
    )
    expect(fs.existsSync(path.join(publicRoot, 'TraceMemo'))).toBe(false)
  })

  it('merges provisional cursor row with settled table-scan row without losing self identity', () => {
    const client = Object.assign(Object.create(Wcdb4Client.prototype), {
      accountRoot: '/tmp/fixture-account/wxid_self',
      wxid: 'wxid_self',
      displayNameCache: new Map(),
      avatarCache: new Map()
    }) as Wcdb4Client

    const normalize = Reflect.get(client, 'normalizeMessage').bind(client) as (
      row: Record<string, unknown>
    ) => {
      mesLocalID: string
      serverId?: string
      mesDes: number
      sender: string
    }
    const merge = Reflect.get(client, 'mergeMessageRows').bind(client) as (
      current: ReturnType<typeof normalize>[],
      recovered: ReturnType<typeof normalize>[]
    ) => ReturnType<typeof normalize>[]

    // cursor 读到旧中间态（无 server_id、无 sender），tableScan 读到已回填的本人发出行。
    const cursorRow = normalize({
      local_id: 900,
      server_id: 0,
      local_type: 1,
      create_time: 1800000100,
      message_content: 'fixture text',
      computed_is_send: 0,
      status: 1
    })
    const tableRow = normalize({
      local_id: 900,
      server_id: '7000000000000000900',
      local_type: 1,
      create_time: 1800000100,
      message_content: 'fixture text',
      sender_username: 'wxid_self',
      status: 2
    })

    const merged = merge([cursorRow], [tableRow])
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({
      mesLocalID: '900',
      serverId: '7000000000000000900',
      mesDes: 0,
      sender: 'wxid_self'
    })
  })

  it('normalizes mesDes using 0=self and 1=peer semantics when is_send is absent', () => {
    const client = Object.assign(Object.create(Wcdb4Client.prototype), {
      accountRoot: '/tmp/fixture-account/wxid_self',
      wxid: 'wxid_self',
      displayNameCache: new Map(),
      avatarCache: new Map()
    }) as Wcdb4Client

    const normalize = Reflect.get(client, 'normalizeMessage').bind(client) as (
      row: Record<string, unknown>
    ) => { mesDes: number }

    expect(normalize({ local_id: 1, create_time: 1800000001, mesDes: 0 }).mesDes).toBe(0)
    expect(normalize({ local_id: 2, create_time: 1800000002, mesDes: 1 }).mesDes).toBe(1)
  })

  it('matches slicing an unlimited query across real multi-shard SQLite databases even when cursor satisfies limit from an older shard', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wxe-real-multishard-'))
    temporaryDirectories.push(root)
    const dbStoragePath = path.join(root, 'db_storage')
    const messageRoot = path.join(dbStoragePath, 'message')
    fs.ensureDirSync(messageRoot)

    const username = 'fixture@chatroom'
    const tableName = `Msg_${crypto.createHash('md5').update(username).digest('hex')}`
    const shardNames = ['message_0.db', 'message_1.db', 'message_7.db'] as const
    const dbs = new Map<string, DatabaseSync>()

    type SeedRow = {
      localId: number
      serverId: string
      createTime: number
      sortSeq: number
      senderRowId: number
      content: string
    }

    const seedShard = (dbPath: string, rows: SeedRow[]): void => {
      const db = new DatabaseSync(dbPath)
      dbs.set(dbPath, db)
      db.exec(`
        CREATE TABLE "Name2Id" ("user_name" TEXT);
        INSERT INTO "Name2Id" (rowid, "user_name") VALUES (1, 'wxid_self'), (2, 'wxid_fixture_member');
        CREATE TABLE "${tableName}" (
          "local_id" INTEGER PRIMARY KEY,
          "server_id" TEXT,
          "local_type" INTEGER,
          "sort_seq" INTEGER,
          "real_sender_id" INTEGER,
          "create_time" INTEGER,
          "message_content" TEXT,
          "source" TEXT
        );
      `)
      const stmt = db.prepare(
        `INSERT INTO "${tableName}" ("local_id", "server_id", "local_type", "sort_seq", "real_sender_id", "create_time", "message_content", "source") VALUES (?, ?, 1, ?, ?, ?, ?, '<msgsource/>')`
      )
      for (const item of rows) {
        stmt.run(
          item.localId,
          item.serverId,
          item.sortSeq,
          item.senderRowId,
          item.createTime,
          item.content
        )
      }
    }

    try {
      const shard0Path = path.join(messageRoot, shardNames[0])
      const shard1Path = path.join(messageRoot, shardNames[1])
      const shard7Path = path.join(messageRoot, shardNames[2])

      // message_0.db: older messages including same-second rows at 1_700_000_105.
      seedShard(shard0Path, [
        { localId: 1, serverId: 'srv-001', createTime: 1_700_000_100, sortSeq: 100, senderRowId: 2, content: 's0-1' },
        { localId: 2, serverId: 'srv-002', createTime: 1_700_000_101, sortSeq: 101, senderRowId: 1, content: 's0-2' },
        { localId: 3, serverId: 'srv-003', createTime: 1_700_000_102, sortSeq: 102, senderRowId: 2, content: 's0-3' },
        { localId: 4, serverId: 'srv-004', createTime: 1_700_000_103, sortSeq: 103, senderRowId: 2, content: 's0-4' },
        { localId: 5, serverId: 'srv-005', createTime: 1_700_000_104, sortSeq: 104, senderRowId: 1, content: 's0-5' },
        { localId: 6, serverId: 'srv-006', createTime: 1_700_000_105, sortSeq: 105, senderRowId: 2, content: 's0-6' },
        { localId: 7, serverId: 'srv-007', createTime: 1_700_000_105, sortSeq: 106, senderRowId: 1, content: 's0-7' },
        { localId: 8, serverId: 'srv-008', createTime: 1_700_000_105, sortSeq: 107, senderRowId: 2, content: 's0-8' },
        { localId: 9, serverId: 'srv-009', createTime: 1_700_000_106, sortSeq: 108, senderRowId: 2, content: 's0-9' },
        { localId: 10, serverId: 'srv-010', createTime: 1_700_000_107, sortSeq: 109, senderRowId: 1, content: 's0-10' }
      ])

      // message_1.db: 2 migrated duplicate rows overlapping shard 0 + middle rows + same-second rows.
      seedShard(shard1Path, [
        { localId: 9, serverId: 'srv-009', createTime: 1_700_000_106, sortSeq: 108, senderRowId: 2, content: 's0-9' },
        { localId: 10, serverId: 'srv-010', createTime: 1_700_000_107, sortSeq: 109, senderRowId: 1, content: 's0-10' },
        { localId: 101, serverId: 'srv-101', createTime: 1_700_000_200, sortSeq: 201, senderRowId: 2, content: 's1-1' },
        { localId: 102, serverId: 'srv-102', createTime: 1_700_000_201, sortSeq: 202, senderRowId: 1, content: 's1-2' },
        { localId: 103, serverId: 'srv-103', createTime: 1_700_000_205, sortSeq: 203, senderRowId: 2, content: 's1-3' },
        { localId: 104, serverId: 'srv-104', createTime: 1_700_000_205, sortSeq: 204, senderRowId: 2, content: 's1-4' },
        { localId: 105, serverId: 'srv-105', createTime: 1_700_000_205, sortSeq: 205, senderRowId: 1, content: 's1-5' },
        { localId: 106, serverId: 'srv-106', createTime: 1_700_000_208, sortSeq: 206, senderRowId: 2, content: 's1-6' }
      ])

      // message_7.db: 2 migrated duplicate rows overlapping shard 1 + newest rows + same-second rows.
      seedShard(shard7Path, [
        { localId: 105, serverId: 'srv-105', createTime: 1_700_000_205, sortSeq: 205, senderRowId: 1, content: 's1-5' },
        { localId: 106, serverId: 'srv-106', createTime: 1_700_000_208, sortSeq: 206, senderRowId: 2, content: 's1-6' },
        { localId: 1, serverId: 'srv-701', createTime: 1_700_000_300, sortSeq: 301, senderRowId: 2, content: 's7-1' },
        { localId: 2, serverId: 'srv-702', createTime: 1_700_000_305, sortSeq: 302, senderRowId: 1, content: 's7-2' },
        { localId: 3, serverId: 'srv-703', createTime: 1_700_000_305, sortSeq: 303, senderRowId: 2, content: 's7-3' },
        { localId: 4, serverId: 'srv-704', createTime: 1_700_000_305, sortSeq: 304, senderRowId: 2, content: 's7-4' },
        { localId: 5, serverId: 'srv-705', createTime: 1_700_000_305, sortSeq: 305, senderRowId: 1, content: 's7-5' },
        { localId: 6, serverId: 'srv-706', createTime: 1_700_000_306, sortSeq: 306, senderRowId: 2, content: 's7-6' },
        { localId: 7, serverId: 'srv-707', createTime: 1_700_000_306, sortSeq: 307, senderRowId: 1, content: 's7-7' }
      ])

      const execSqlOnShard = (_kind: string, dbPath: string, sql: string): Record<string, unknown>[] => {
        const db = dbs.get(dbPath)
        if (!db) throw new Error(`unexpected shard path: ${dbPath}`)
        return db.prepare(sql).all() as Record<string, unknown>[]
      }

      // Mirror native wcdb_open_message_cursor: iterates shards in file order
      // (message_0 -> message_1 -> message_7) and stops once limit rows are collected.
      const runNativeLikeCursor = (
        clientInstance: Wcdb4Client,
        startTime?: number,
        endTime?: number,
        limit?: number
      ): Wcdb4Message[] => {
        const where = [
          startTime ? `"create_time" >= ${startTime}` : '',
          endTime ? `"create_time" <= ${endTime}` : ''
        ].filter(Boolean)
        const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : ''
        const order = limit ? 'DESC' : 'ASC'
        const collected: Record<string, unknown>[] = []
        for (const shardPath of [shard0Path, shard1Path, shard7Path]) {
          const remaining = limit ? Math.max(0, limit - collected.length) : 5000
          if (limit && remaining === 0) break
          const rows = execSqlOnShard(
            'message',
            shardPath,
            `SELECT m.*, n.user_name AS sender_username FROM "${tableName}" AS m LEFT JOIN "Name2Id" AS n ON n.rowid = m.real_sender_id${whereSql} ORDER BY m."sort_seq" ${order}, m."create_time" ${order}, m."local_id" ${order} LIMIT ${remaining}`
          )
          collected.push(...rows)
          if (limit && collected.length >= limit) break
        }
        const finalize = Reflect.get(clientInstance, 'finalizeMessages').bind(clientInstance) as (
          user: string,
          rows: Record<string, unknown>[],
          start?: number,
          end?: number,
          max?: number
        ) => Wcdb4Message[]
        return finalize(username, collected, startTime, endTime, limit)
      }

      const asyncQuery = vi.fn((kind: string, dbPath: string, sql: string) =>
        execSqlOnShard(kind, dbPath, sql)
      )
      const syncQuery = vi.fn((_handle: number, kind: string, dbPath: string, sql: string) =>
        execSqlOnShard(kind, dbPath, sql)
      )

      const client = Object.assign(Object.create(Wcdb4Client.prototype), {
        dbStoragePath,
        accountRoot: path.join(root, 'wxid_self'),
        wxid: 'wxid_self',
        displayNameCache: new Map(),
        avatarCache: new Map(),
        wcdbGetMessageTableStats: vi.fn(() => []),
        wcdbExecQuery: asyncQuery,
        getGroupNicknames: vi.fn(() => new Map()),
        callJson: vi.fn((call: (handle: number, out: [null]) => unknown) => call(1, [null])),
        callJsonAsync: vi.fn(async (fn: (...args: unknown[]) => unknown, ...args: unknown[]) =>
          fn(...args)
        )
      }) as Wcdb4Client

      Reflect.set(client, 'getMessagesByCursor', (user: string, s?: number, e?: number, l?: number) => {
        expect(user).toBe(username)
        return runNativeLikeCursor(client, s, e, l)
      })
      Reflect.set(
        client,
        'getMessagesByCursorAsync',
        async (user: string, s?: number, e?: number, l?: number) => {
          expect(user).toBe(username)
          return runNativeLikeCursor(client, s, e, l)
        }
      )

      const windows: Array<[number | undefined, number | undefined]> = [
        [undefined, undefined],
        [undefined, 1_700_000_306],
        [1_700_000_105, undefined],
        [1_700_000_105, 1_700_000_305],
        [1_700_000_100, 1_700_000_208]
      ]

      for (const [startTime, endTime] of windows) {
        Reflect.set(client, 'wcdbExecQuery', asyncQuery)
        const unlimited = await client.getMessagesAsync(username, startTime, endTime)
        expect(unlimited.length).toBeGreaterThan(0)

        for (const limit of [1, 2, 3, 4, 5, 6, 8, 12, 20, 50]) {
          Reflect.set(client, 'wcdbExecQuery', asyncQuery)
          const limitedAsync = await client.getMessagesAsync(username, startTime, endTime, {
            limit
          })
          expect(limitedAsync).toEqual(unlimited.slice(-limit))

          Reflect.set(client, 'wcdbExecQuery', syncQuery)
          const limitedSync = client.getMessages(username, startTime, endTime, { limit })
          expect(limitedSync).toEqual(unlimited.slice(-limit))
        }
      }
    } finally {
      for (const db of dbs.values()) db.close()
    }
  })

  it('uses sort_seq index, Name2Id join, store cache, and skips native cursor on indexed shards', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wxe-indexed-shards-'))
    temporaryDirectories.push(root)
    const dbStoragePath = path.join(root, 'db_storage')
    const messageRoot = path.join(dbStoragePath, 'message')
    fs.ensureDirSync(messageRoot)

    const username = 'fixture-indexed@chatroom'
    const tableName = `Msg_${crypto.createHash('md5').update(username).digest('hex')}`
    const shard0Path = path.join(messageRoot, 'message_0.db')
    const shard1Path = path.join(messageRoot, 'message_1.db')
    const dbs = new Map<string, DatabaseSync>()

    const createIndexedShard = (dbPath: string, baseSec: number, count: number): void => {
      const db = new DatabaseSync(dbPath)
      dbs.set(dbPath, db)
      db.exec(`
        CREATE TABLE "Name2Id" ("user_name" TEXT);
        INSERT INTO "Name2Id" (rowid, "user_name") VALUES (1, 'wxid_self'), (2, 'wxid_fixture_member');
        CREATE TABLE "${tableName}" (
          "local_id" INTEGER PRIMARY KEY,
          "server_id" TEXT,
          "local_type" INTEGER,
          "sort_seq" INTEGER,
          "real_sender_id" INTEGER,
          "create_time" INTEGER,
          "message_content" TEXT,
          "source" TEXT
        );
        CREATE INDEX "${tableName}_SORTSEQ" ON "${tableName}"("sort_seq");
      `)
      const stmt = db.prepare(
        `INSERT INTO "${tableName}" ("local_id", "server_id", "local_type", "sort_seq", "real_sender_id", "create_time", "message_content", "source") VALUES (?, ?, 1, ?, ?, ?, ?, '<msgsource/>')`
      )
      for (let i = 0; i < count; i += 1) {
        const ct = baseSec + i * 10
        stmt.run(i + 1, `srv-${baseSec}-${i}`, ct * 1000, (i % 2) + 1, ct, `msg-${baseSec}-${i}`)
      }
    }

    try {
      const oldBase = 1_750_000_000
      const recentBase = 1_760_000_000
      createIndexedShard(shard0Path, oldBase, 10)
      createIndexedShard(shard1Path, recentBase, 10)

      const executedSqls: Array<{ dbPath: string; sql: string; plan: string }> = []
      const execQuery = vi.fn((_kind: string, dbPath: string, sql: string) => {
        const db = dbs.get(dbPath)
        if (!db) throw new Error(`unexpected shard: ${dbPath}`)
        if (sql.includes(`FROM "${tableName}"`) && sql.includes('ORDER BY')) {
          const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>)
            .map((row) => row.detail)
            .join(' | ')
          executedSqls.push({ dbPath, sql, plan })
        }
        return db.prepare(sql).all() as Record<string, unknown>[]
      })

      const stats = vi.fn(() => [
        { table_name: tableName, db_path: shard0Path },
        { table_name: tableName, db_path: shard1Path }
      ])
      const cursorSpy = vi.fn(async () => {
        throw new Error('bounded indexed read must not invoke full-scanning native cursor')
      })

      const client = Object.assign(Object.create(Wcdb4Client.prototype), {
        handle: 1,
        dbStoragePath,
        accountRoot: path.join(root, 'wxid_self'),
        wxid: 'wxid_self',
        displayNameCache: new Map(),
        avatarCache: new Map(),
        groupNicknameCache: new Map([[username, new Map()]]),
        sessionStatusCache: new Map(),
        wcdbGetMessageTableStats: stats,
        wcdbExecQuery: execQuery,
        getMessagesByCursorAsync: cursorSpy,
        getGroupNicknames: vi.fn(() => new Map()),
        callJsonAsync: vi.fn(async (fn: (...args: unknown[]) => unknown, ...args: unknown[]) =>
          fn(...args)
        )
      }) as Wcdb4Client

      const latest = await client.getMessagesAsync(username, undefined, undefined, { limit: 3 })
      expect(cursorSpy).not.toHaveBeenCalled()
      expect(latest.map((item) => item.msgCreateTime)).toEqual([
        String(recentBase + 70),
        String(recentBase + 80),
        String(recentBase + 90)
      ])
      expect(latest[0]?.sender).toBe('wxid_fixture_member')
      expect(latest[1]?.sender).toBe('wxid_self')
      expect(latest[1]?.mesDes).toBe(0)

      const range = await client.getMessagesAsync(username, recentBase + 50, recentBase + 90, {
        limit: 5
      })
      expect(range.map((item) => item.msgCreateTime)).toEqual([
        String(recentBase + 50),
        String(recentBase + 60),
        String(recentBase + 70),
        String(recentBase + 80),
        String(recentBase + 90)
      ])
      // 二次读取命中分片目录缓存，不重复扫所有数据库。
      expect(stats).toHaveBeenCalledOnce()

      const dataQueries = executedSqls.filter((entry) => entry.sql.includes('LEFT JOIN'))
      expect(dataQueries.length).toBeGreaterThan(0)
      for (const entry of dataQueries) {
        expect(entry.sql).toContain('ORDER BY "sort_seq" DESC, "local_id" DESC')
        expect(entry.plan).toContain('USING INDEX')
        expect(entry.plan).not.toContain('USE TEMP B-TREE FOR ORDER BY')
      }
      const rangeQueries = dataQueries.filter((entry) => entry.sql.includes('"create_time" >='))
      expect(rangeQueries.length).toBe(2)
      for (const entry of rangeQueries) {
        expect(entry.sql).toContain('"sort_seq" >=')
        expect(entry.sql).toContain('"sort_seq" <=')
      }

      client.invalidateSessionCache()
      await client.getMessagesAsync(username, undefined, undefined, { limit: 1 })
      expect(stats).toHaveBeenCalledTimes(2)
    } finally {
      for (const db of dbs.values()) db.close()
    }
  })

  it('skips sort_seq range pushdown when sort_seq is not millis-scaled', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wxe-nonmillis-sortseq-'))
    temporaryDirectories.push(root)
    const dbStoragePath = path.join(root, 'db_storage')
    const messageRoot = path.join(dbStoragePath, 'message')
    fs.ensureDirSync(messageRoot)

    const username = 'fixture-nonmillis@chatroom'
    const tableName = `Msg_${crypto.createHash('md5').update(username).digest('hex')}`
    const shardPath = path.join(messageRoot, 'message_0.db')
    const db = new DatabaseSync(shardPath)

    try {
      db.exec(`
        CREATE TABLE "${tableName}" (
          "local_id" INTEGER PRIMARY KEY,
          "server_id" TEXT,
          "local_type" INTEGER,
          "sort_seq" INTEGER,
          "real_sender_id" INTEGER,
          "create_time" INTEGER,
          "message_content" TEXT,
          "source" TEXT
        );
        CREATE INDEX "${tableName}_SORTSEQ" ON "${tableName}"("sort_seq");
        INSERT INTO "${tableName}" VALUES (1, 'srv-1', 1, 100, 1, 1760000100, 'older', '<msgsource/>');
        INSERT INTO "${tableName}" VALUES (2, 'srv-2', 1, 101, 1, 1760000200, 'newer', '<msgsource/>');
      `)

      const sqls: string[] = []
      const execQuery = vi.fn((_kind: string, _dbPath: string, sql: string) => {
        sqls.push(sql)
        return db.prepare(sql).all() as Record<string, unknown>[]
      })

      const client = Object.assign(Object.create(Wcdb4Client.prototype), {
        handle: 1,
        dbStoragePath,
        accountRoot: path.join(root, 'wxid_self'),
        wxid: 'wxid_self',
        displayNameCache: new Map(),
        avatarCache: new Map(),
        groupNicknameCache: new Map([[username, new Map()]]),
        wcdbGetMessageTableStats: vi.fn(() => [{ table_name: tableName, db_path: shardPath }]),
        wcdbExecQuery: execQuery,
        getGroupNicknames: vi.fn(() => new Map()),
        callJsonAsync: vi.fn(async (fn: (...args: unknown[]) => unknown, ...args: unknown[]) =>
          fn(...args)
        )
      }) as Wcdb4Client

      const rows = await client.getMessagesAsync(username, 1_760_000_050, 1_760_000_250, {
        limit: 10
      })
      expect(rows.map((item) => item.serverId)).toEqual(['srv-1', 'srv-2'])
      const dataSql = sqls.find((sql) => sql.includes('"create_time" >= 1760000050'))
      expect(dataSql).toBeDefined()
      expect(dataSql).not.toContain('"sort_seq" >=')
    } finally {
      db.close()
    }
  })
})
