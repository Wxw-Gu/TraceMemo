import { createHash } from 'crypto'
import { existsSync, mkdirSync, rmSync, statSync } from 'fs'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join, resolve } from 'path'
import type {
  KnowledgeCapacityPreflight,
  KnowledgeCapacityPreflightRequest,
  KnowledgeChunk,
  KnowledgeChunkerConfig,
  KnowledgeConversationRetrieval,
  KnowledgeEvidence,
  KnowledgeVoiceCoverage,
  KnowledgeFtsConfig,
  KnowledgeIndexProgress,
  KnowledgeIndexRequest,
  KnowledgeIndexResult,
  KnowledgeMemberMessagesPageRequest,
  KnowledgeMemberMessagesPageResult,
  KnowledgeMemberStatsResult,
  KnowledgeRuntimeStatus,
  KnowledgeNormalizedMessage,
  KnowledgeQuery,
  KnowledgeSearchTimings,
  KnowledgeSearchResult,
  KnowledgeSourceMessage,
  KnowledgeConversationIndexState
} from '../../shared/knowledge'
import {
  emptyKnowledgeSearchTimings,
  KNOWLEDGE_SCHEMA_VERSION,
  toEvidenceDisplayText
} from '../../shared/knowledge'
import { chunkConversation, createChunkStreamer } from './chunker'
import { normalizeKnowledgeMessage } from './normalizer'

type DbRow = Record<string, unknown>

export interface KnowledgeStreamIndexResult {
  processedMessages: number
  chunkCount: number
  cancelled: boolean
  /** 最后一条已提交收盘 chunk 的结束秒；取消或失败后从这里续跑。 */
  resumeTime: number | null
  resumeMessageIds: string[]
}

const YIELD_EVERY = 500
const MAX_SAFE_ACCOUNT_SEGMENT = /^[a-f0-9]{32}$/
const MAX_CONVERSATION_SUMMARY_SOURCE_MESSAGES = 2_000
const MAX_CONVERSATION_SUMMARY_CANDIDATES = 60
const CONVERSATION_SUMMARY_MAX_MESSAGES_PER_CHUNK = 24
const CONVERSATION_SUMMARY_GAP_MS = 2 * 60 * 60 * 1000

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function asRows(value: unknown): DbRow[] {
  return Array.isArray(value) ? (value as DbRow[]) : []
}

function encodedJson(value: unknown): string {
  return JSON.stringify(value)
}

function byteLength(value: string): number {
  return Buffer.byteLength(value, 'utf8')
}

function normalizeComparable(value: string): string {
  return value.toLocaleLowerCase().replace(/\s+/g, '')
}

function normalizedQueryTerms(query: KnowledgeQuery): string[] {
  // An explicit empty term list means this is a person/session/time-only
  // query. Omitted terms retain the legacy direct-text behavior for callers.
  const values = query.terms === undefined ? [query.text] : query.terms
  return Array.from(
    new Set(
      values
        .map((value) => value.trim())
        .filter((value) => value.length >= 2 && value.length <= 160)
    )
  ).slice(0, 16)
}

function isTrigramEligible(term: string): boolean {
  const searchableCharacters = Array.from(term.replace(/[^\p{L}\p{N}_]+/gu, ''))
  return searchableCharacters.length >= 3
}

function messageTermScore(text: string, terms: string[]): number {
  const normalizedText = normalizeComparable(text)
  return terms.reduce((score, term) => {
    const comparable = normalizeComparable(term)
    return comparable && normalizedText.includes(comparable) ? score + comparable.length : score
  }, 0)
}

function waitForWorkerTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

/** The on-disk directory never exposes the account identifier directly. */
export function knowledgeAccountKey(accountId: string): string {
  return digest(`knowledge-account-v1:${accountId}`).slice(0, 32)
}

export function getKnowledgeDatabasePath(databaseRoot: string, accountId: string): string {
  const accountKey = knowledgeAccountKey(accountId)
  if (!MAX_SAFE_ACCOUNT_SEGMENT.test(accountKey)) throw new Error('Invalid knowledge account key')
  return join(resolve(databaseRoot), accountKey, 'knowledge.sqlite')
}

export function removeKnowledgeDatabase(databaseRoot: string, accountId: string): void {
  const databasePath = getKnowledgeDatabasePath(databaseRoot, accountId)
  // Only remove known derived files; never recurse into, inspect, or modify the source archive.
  for (const suffix of ['', '-wal', '-shm']) rmSync(`${databasePath}${suffix}`, { force: true })
}

function ftsTokenize(config: KnowledgeFtsConfig): string {
  return config.tokenizer === 'trigram' ? 'trigram' : 'unicode61 remove_diacritics 2'
}

function ftsConfigFingerprint(config: KnowledgeFtsConfig): string {
  return digest(JSON.stringify(config))
}

function normalizeFtsQuery(value: string, config: KnowledgeFtsConfig): string {
  const terms = value
    // FTS5 MATCH has its own punctuation grammar. URLs, file names and paths
    // are ordinary WeChat search inputs, so turn separators into independent
    // safe terms instead of passing `/`, `:`, `-`, or `.` through to MATCH.
    .replace(/[^\p{L}\p{N}_]+/gu, ' ')
    .split(/\s+/)
    .map((term) => term.trim())
    .filter(Boolean)
    .slice(0, 12)
  if (config.detail === 'full') {
    return terms.map((term) => `"${term.replace(/"/g, ' ')}"`).join(' OR ')
  }
  // detail=column/none does not retain positional data. Avoid passing a
  // multi-token phrase to FTS5; a single trigram still gives a valid, lower-
  // fidelity candidate set for this benchmark profile.
  const tokens = terms
    .map((term) => {
      if (config.tokenizer !== 'trigram') return term
      const characters = Array.from(term)
      return characters.length >= 3 ? characters.slice(0, 3).join('') : ''
    })
    .filter(Boolean)
  return Array.from(new Set(tokens)).join(' OR ')
}

export class KnowledgeStore {
  private readonly database: DatabaseSync
  private readonly databasePath: string
  private readonly ftsExternalContent: boolean
  private pendingStatsRefreshMs = 0

  constructor(
    private readonly databaseRoot: string,
    private readonly accountId: string,
    private readonly fts: KnowledgeFtsConfig
  ) {
    this.databasePath = getKnowledgeDatabasePath(databaseRoot, accountId)
    mkdirSync(dirname(this.databasePath), { recursive: true, mode: 0o700 })
    this.database = new DatabaseSync(this.databasePath)
    this.ftsExternalContent = fts.contentMode === 'external'
    this.initialize()
  }

  close(): void {
    this.database.close()
  }

  get path(): string {
    return this.databasePath
  }

  getStorageStats(): {
    databaseBytes: number
    walBytes: number
    shmBytes: number
    pageSize: number
    pageCount: number
    freelistCount: number
  } {
    const pageSize = Number((this.database.prepare('PRAGMA page_size').get() as DbRow).page_size)
    const pageCount = Number((this.database.prepare('PRAGMA page_count').get() as DbRow).page_count)
    const freelistCount = Number(
      (this.database.prepare('PRAGMA freelist_count').get() as DbRow).freelist_count
    )
    const shmPath = `${this.databasePath}-shm`
    return {
      databaseBytes: this.databaseBytes(),
      walBytes: this.walBytes(),
      shmBytes: existsSync(shmPath) ? statSync(shmPath).size : 0,
      pageSize,
      pageCount,
      freelistCount
    }
  }

  /** Flush WAL into the main derived database before reporting final size. */
  checkpoint(): void {
    this.database.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  }

  async index(
    request: Pick<KnowledgeIndexRequest, 'conversations' | 'chunker'> & {
      sourceMessageCount?: number
      sourceLatestAt?: number
    },
    signal?: AbortSignal,
    onProgress?: (progress: KnowledgeIndexProgress) => void
  ): Promise<KnowledgeIndexResult> {
    const startedAt = Date.now()
    const totalMessages = request.conversations.reduce(
      (total, conversation) => total + conversation.messages.length,
      0
    )
    let processedMessages = 0
    let indexedChunks = 0
    let updatedChunks = 0
    let unchangedConversations = 0
    this.markStatsStale()
    this.setRunState('indexing')
    try {
      for (const conversation of request.conversations) {
        this.assertNotAborted(signal)
        const result = await this.indexConversation(
          conversation,
          request.chunker,
          signal,
          (processed, chunks) => {
            onProgress?.({
              accountId: this.accountId,
              phase: 'indexing',
              conversationId: conversation.conversationId,
              processedMessages: processedMessages + processed,
              totalMessages,
              indexedChunks: indexedChunks + chunks
            })
          }
        )
        processedMessages += conversation.messages.length
        indexedChunks += result.chunkCount
        updatedChunks += result.updatedChunks
        if (!result.updatedChunks) unchangedConversations += 1
        onProgress?.({
          accountId: this.accountId,
          phase: 'indexing',
          conversationId: conversation.conversationId,
          processedMessages,
          totalMessages,
          indexedChunks
        })
        await waitForWorkerTurn()
      }
      if (request.sourceMessageCount !== undefined) {
        this.writeMeta('source_message_count', String(request.sourceMessageCount))
        this.refreshStatsSnapshot()
      }
      if (request.sourceLatestAt !== undefined) {
        this.writeMeta('source_latest_at', String(request.sourceLatestAt))
      }
      this.setRunState('ready')
      return {
        accountId: this.accountId,
        processedMessages,
        indexedChunks,
        updatedChunks,
        unchangedConversations,
        databaseBytes: this.databaseBytes(),
        walBytes: this.walBytes(),
        elapsedMs: Date.now() - startedAt,
        cancelled: false
      }
    } catch (error) {
      const cancelled = signal?.aborted === true
      this.setRunState(
        cancelled ? 'cancelled' : 'error',
        error instanceof Error ? error.message : String(error)
      )
      // Per-conversation transactions may already have committed. Keep the
      // snapshot stale so the next status/search/open reconciles it once.
      if (cancelled) {
        return {
          accountId: this.accountId,
          processedMessages,
          indexedChunks,
          updatedChunks,
          unchangedConversations,
          databaseBytes: this.databaseBytes(),
          walBytes: this.walBytes(),
          elapsedMs: Date.now() - startedAt,
          cancelled: true
        }
      }
      throw error
    }
  }

  async preflight(
    request: Pick<
      KnowledgeCapacityPreflightRequest,
      'conversations' | 'chunker' | 'availableDiskBytes'
    >
  ): Promise<KnowledgeCapacityPreflight> {
    return estimateKnowledgeCapacityPreflight({
      ...request,
      accountId: this.accountId,
      databaseRoot: this.databaseRoot
    })
  }

  getSearchStatus(): Omit<KnowledgeSearchResult, 'evidence'> {
    this.ensureStatsSnapshotForQuery()
    const indexedMessageCount = this.readStatNumber('stats_message_count')
    const indexedChunkCount = this.readStatNumber('stats_chunk_count')
    const runState = this.readMeta('run_state')
    return {
      // READY 的含义是「这个派生库可以被查询」。一次被中断的 pass 会把 run_state 留在
      // 'indexing'，但已落盘的分片仍然可用 —— 用它当 state 会让可查询的库看起来不可用。
      // 「正在同步」由 KnowledgeSearchService 依据真实索引任务表达，不靠这里的残留状态。
      state: runState === 'error' ? 'unavailable' : indexedChunkCount > 0 ? 'ready' : 'unavailable',
      indexedMessageCount,
      indexedChunkCount,
      indexLatestAt: this.readIndexLatestAt(),
      timings: emptyKnowledgeSearchTimings()
    }
  }

  /**
   * 单个会话在时间窗内的「按发送者聚合」统计。
   *
   * 只回聚合结果、不回消息正文：群员统计只需要「谁说了几条、最后一条是什么时候」，
   * 把消息逐条搬到主进程再统计会把几十万行推过 IPC 边界。
   *
   * 三条硬规则**全部由 SQL 保证**，不指望调用方记得：
   * 1. `kind <> 'system'`：系统消息不是任何成员的发言（微信侧 10000/10002 在建库时
   *    已归一为 `kind = 'system'`，见 `knowledge-search-service` 的 kind 映射）；
   * 2. `sender_id IS NULL` 的行不归给任何人，只计入 `unattributedMessages` ——
   *    硬塞给某个成员会让「未发言」名单出现错误否定；
   * 3. 时间窗口是**闭区间**，单位 **epoch 毫秒**，与 knowledge 内部口径一致，
   *    不经过 WCDB 的秒级边界（跨错单位会静默读到 0 条）。
   */
  memberStats(request: {
    conversationId: string
    startTime: number
    endTime: number
  }): KnowledgeMemberStatsResult {
    const { conversationId, startTime, endTime } = request
    const indexLatestAt = this.readIndexLatestAt()
    const empty: KnowledgeMemberStatsResult = {
      conversationId,
      totalMessages: 0,
      senders: [],
      unattributedMessages: 0,
      excludedSystemMessages: 0,
      earliestMessageTime: null,
      indexLatestAt
    }
    if (!conversationId) return empty

    // 用 `(conversation_id, create_time)` 索引直接命中：这是本查询唯一的访问路径，
    // 写成全表扫描等价于把单群统计的 26ms 变成 10s。
    const scope = 'conversation_id = ? AND create_time >= ? AND create_time <= ?'
    const args = [conversationId, startTime, endTime]

    const count = (extra: string): number => {
      const row = this.database
        .prepare(`SELECT COUNT(*) AS n FROM knowledge_messages WHERE ${scope} AND ${extra}`)
        .get(...args) as DbRow | undefined
      return Number(row?.n) || 0
    }

    const rows = asRows(
      this.database
        .prepare(
          `SELECT sender_id,
                  COUNT(*) AS message_count,
                  MAX(create_time) AS last_message_time
             FROM knowledge_messages
            WHERE ${scope} AND kind <> 'system' AND sender_id IS NOT NULL
            GROUP BY sender_id
            ORDER BY message_count DESC, last_message_time DESC`
        )
        .all(...args)
    )

    const senders: KnowledgeMemberStatsResult['senders'] = []
    for (const row of rows) {
      const senderId = String(row.sender_id ?? '').trim()
      if (!senderId) continue
      senders.push({
        senderId,
        messageCount: Number(row.message_count) || 0,
        lastMessageTime: Number(row.last_message_time) || 0
      })
    }

    // 窗口内最早一条消息：**不过滤 kind** —— 群的第一条常常是建群通知，
    // 那才是用户认知里的「这个群第一条消息」。选「全部」时用它显示真实起点。
    const earliestRow = this.database
      .prepare(`SELECT MIN(create_time) AS m FROM knowledge_messages WHERE ${scope}`)
      .get(...args) as DbRow | undefined
    const earliestValue = Number(earliestRow?.m)

    return {
      conversationId,
      totalMessages: count("kind <> 'system'"),
      senders,
      unattributedMessages: count("kind <> 'system' AND sender_id IS NULL"),
      excludedSystemMessages: count("kind = 'system'"),
      earliestMessageTime: Number.isFinite(earliestValue) && earliestValue > 0 ? earliestValue : null,
      indexLatestAt
    }
  }

  /**
   * 群记忆专用成员历史 keyset 分页查询（无 100 条截断限制）。
   * 走复合索引 `(conversation_id, sender_id, create_time, message_id)`，时间口径为 epoch ms。
   */
  queryMemberMessagesPage(
    request: Pick<
      KnowledgeMemberMessagesPageRequest,
      | 'conversationId'
      | 'senderId'
      | 'startTime'
      | 'endTime'
      | 'afterCreateTime'
      | 'afterMessageId'
      | 'limit'
    >
  ): KnowledgeMemberMessagesPageResult {
    const indexLatestAt = this.readIndexLatestAt()
    const conversationId = String(request.conversationId || '').trim()
    if (!conversationId) {
      return {
        conversationId,
        totalConversationMessages: 0,
        totalMatchedMessages: 0,
        messages: [],
        hasMore: false,
        nextCursor: null,
        indexLatestAt
      }
    }

    const senderId = request.senderId ? String(request.senderId).trim() : ''
    const pageLimit = Math.max(1, Math.min(1000, Math.floor(request.limit ?? 500)))
    const baseScope = 'conversation_id = ? AND create_time >= ? AND create_time <= ?'
    const baseArgs: Array<string | number> = [conversationId, request.startTime, request.endTime]

    const totalConvRow = this.database
      .prepare(`SELECT COUNT(*) AS n FROM knowledge_messages WHERE ${baseScope}`)
      .get(...baseArgs) as DbRow | undefined
    const totalConversationMessages = Number(totalConvRow?.n) || 0

    const matchClauses = [baseScope, "kind = 'text'"]
    const matchArgs: Array<string | number> = [...baseArgs]
    if (senderId) {
      matchClauses.push('sender_id = ?')
      matchArgs.push(senderId)
    } else {
      matchClauses.push('sender_id IS NOT NULL')
    }

    const totalMatchedRow = this.database
      .prepare(`SELECT COUNT(*) AS n FROM knowledge_messages WHERE ${matchClauses.join(' AND ')}`)
      .get(...matchArgs) as DbRow | undefined
    const totalMatchedMessages = Number(totalMatchedRow?.n) || 0

    const pageClauses = [...matchClauses]
    const pageArgs = [...matchArgs]
    if (request.afterCreateTime !== undefined && request.afterMessageId !== undefined) {
      pageClauses.push('(create_time > ? OR (create_time = ? AND message_id > ?))')
      pageArgs.push(request.afterCreateTime, request.afterCreateTime, request.afterMessageId)
    }

    const rows = asRows(
      this.database
        .prepare(
          `SELECT message_id, create_time, sender_id, sender_name, searchable_text, content_hash, kind
             FROM knowledge_messages
            WHERE ${pageClauses.join(' AND ')}
            ORDER BY create_time ASC, message_id ASC
            LIMIT ?`
        )
        .all(...pageArgs, pageLimit + 1)
    )

    const hasMore = rows.length > pageLimit
    const slice = hasMore ? rows.slice(0, pageLimit) : rows
    const messages = slice.map((row) => ({
      messageId: String(row.message_id ?? ''),
      createTime: Number(row.create_time) || 0,
      senderId: String(row.sender_id ?? ''),
      senderName: String(row.sender_name ?? ''),
      searchableText: String(row.searchable_text ?? ''),
      contentHash: String(row.content_hash ?? ''),
      kind: String(row.kind ?? 'text')
    }))
    const last = messages[messages.length - 1]

    return {
      conversationId,
      totalConversationMessages,
      totalMatchedMessages,
      messages,
      hasMore,
      nextCursor: hasMore && last ? { createTime: last.createTime, messageId: last.messageId } : null,
      indexLatestAt
    }
  }

  /**
   * 索引已经覆盖到的源数据时间（epoch ms）——「索引更新到哪」的权威口径。
   *
   * 优先用 per-conversation 的 `source_high_water_time` 聚合（`MAX(...)`）：每个**成功处理**
   * 的会话都会立刻推进并持久化它（不是等整遍 pass 结束才写），所以增量 pass 同样能让
   * freshness 前进。
   *
   * 为什么这是源侧口径：它是会话最后活跃时间与原始消息 create_time 的最大值，对不可建模的
   * 图片/空正文也照算，不是"索引里最新一条可建模消息的时间"，所以不会被不可建模消息带偏；
   * 并且它在 delta 空读可疑时**不推进**（安全阀在 KnowledgeSearchService 侧），
   * 不会把"没读到"谎报成"已覆盖"。
   *
   * 不用 `source_latest_at` meta 优先：它的写入条件要求「这一遍没有任何跳过」，
   * 而增量世界里"有跳过"是常态，于是它会冻结在最后一次全量 pass 的值上，
   * 导致 `isKnowledgeFresh()` 恒为 false。
   *
   * 回退顺序：老库没有该列（或整列为 NULL）→ `source_latest_at` meta →
   * `MAX(high_water_time)`（被建模消息的最新时间，只会偏旧，作下限是安全的）。
   */
  private readIndexLatestAt(): number | null {
    try {
      const covered = this.database
        .prepare('SELECT MAX(source_high_water_time) AS latest FROM knowledge_index_state')
        .get() as DbRow | undefined
      const value = Number(covered?.latest)
      if (Number.isFinite(value) && value > 0) return value
    } catch {
      // 老库可能还没有 source_high_water_time 这一列（migration 之前）→ 走回退。
    }
    const recorded = Number(this.readMeta('source_latest_at'))
    if (Number.isFinite(recorded) && recorded > 0) return recorded
    try {
      const row = this.database
        .prepare('SELECT MAX(high_water_time) AS latest FROM knowledge_index_state')
        .get() as DbRow | undefined
      const value = Number(row?.latest)
      return Number.isFinite(value) && value > 0 ? value : null
    } catch {
      return null
    }
  }

  getRuntimeStatus(): KnowledgeRuntimeStatus {
    const search = this.getSearchStatus()
    const storage = this.getStorageStats()
    const sourceRaw = this.readMeta('source_message_count')
    const sourceMessageCount =
      sourceRaw && Number.isFinite(Number(sourceRaw)) ? Number(sourceRaw) : null
    const runState = this.readMeta('run_state')
    const error = this.readMeta('run_error') || undefined
    return {
      accountId: this.accountId,
      // 注意区分三种「不是 ready」：
      // - 'error'     ：这一遍真的失败了；
      // - 'cancelled' ：用户主动取消（已提交的会话保留、可继续，绝不留一个假的 indexing）；
      // - 'unavailable'：还没有任何可用分片。
      // 这里**不**用 `search.state`（那是「能不能查」）：取消后派生库仍然可查，
      // 但 UI 需要区分「可用 · 已追至最新」与「可用 · 同步已取消」。
      state:
        runState === 'error'
          ? 'error'
          : runState === 'cancelled'
            ? 'cancelled'
            : search.state === 'ready'
              ? 'ready'
              : 'unavailable',
      indexedMessageCount: search.indexedMessageCount,
      indexedChunkCount: search.indexedChunkCount,
      sourceMessageCount,
      processedMessages: search.indexedMessageCount,
      totalMessages: sourceMessageCount,
      estimatedRemainingMs: null,
      databaseBytes: storage.databaseBytes,
      walBytes: storage.walBytes,
      shmBytes: storage.shmBytes,
      lastError: error,
      // sourceLatestAt 属于源数据（WCDB），派生库本身看不到，由 KnowledgeSearchService 补齐。
      indexLatestAt: search.indexLatestAt,
      sourceLatestAt: null
    }
  }

  search(query: KnowledgeQuery): KnowledgeEvidence[] {
    return this.searchMeasured(query).evidence
  }

  private searchMeasured(query: KnowledgeQuery): {
    evidence: KnowledgeEvidence[]
    timings: KnowledgeSearchTimings
    conversationRetrieval?: KnowledgeConversationRetrieval
  } {
    const startedAt = Date.now()
    let ftsMs = 0
    let shortTermSearchMs = 0
    let messageLoadMs = 0
    let chunkExpandMs = 0
    let rankingMs = 0
    if (query.accountId !== this.accountId)
      throw new Error('Knowledge query account does not match database')
    const terms = normalizedQueryTerms(query)
    const conversationIds = Array.from(
      new Set([
        ...(query.conversationIds || []),
        ...(query.conversationId ? [query.conversationId] : [])
      ])
    ).filter(Boolean)
    const senderIds = new Set(query.senderIds || [])
    if (query.conversationBoundary && conversationIds.length === 1) {
      const direction = query.conversationBoundary === 'first' ? 'ASC' : 'DESC'
      const row = this.database
        .prepare(
          `SELECT conversation_id, message_id, create_time, searchable_text, kind, sender_id, sender_name
           FROM knowledge_messages
           WHERE conversation_id = ? AND kind <> 'system'
           ORDER BY create_time ${direction}, message_id ${direction}
           LIMIT 1`
        )
        .get(conversationIds[0]) as DbRow | undefined
      const count = this.database
        .prepare('SELECT COUNT(*) AS total FROM knowledge_messages WHERE conversation_id = ?')
        .get(conversationIds[0]) as DbRow | undefined
      const indexState = this.database
        .prepare('SELECT state, complete_snapshot FROM knowledge_index_state WHERE conversation_id = ?')
        .get(conversationIds[0]) as DbRow | undefined
      return {
        evidence: row ? [this.metadataEvidence(row)] : [],
        conversationRetrieval: {
          conversationId: conversationIds[0],
          totalMessages: Number(count?.total || 0),
          chunkCount: 0,
          candidateMessages: row ? 1 : 0,
          systemMessagesDeprioritized: 0,
          complete: String(indexState?.state || '') === 'ready' && Number(indexState?.complete_snapshot || 0) === 1
        },
        timings: { ...emptyKnowledgeSearchTimings(), messageLoadMs: Date.now() - startedAt, totalMs: Date.now() - startedAt }
      }
    }
    if (!terms.length) {
      const messageLoadStartedAt = Date.now()
      const metadata = this.searchByMetadata(query, conversationIds, senderIds)
      messageLoadMs = Date.now() - messageLoadStartedAt
      return {
        evidence: metadata.evidence,
        conversationRetrieval: metadata.conversationRetrieval,
        timings: {
          ...emptyKnowledgeSearchTimings(),
          messageLoadMs,
          totalMs: Date.now() - startedAt
        }
      }
    }
    const ftsTerms = this.fts.tokenizer === 'trigram' ? terms.filter(isTrigramEligible) : terms
    const match = normalizeFtsQuery(ftsTerms.join(' '), this.fts)
    const clauses = match ? ['knowledge_fts MATCH ?'] : []
    const values: (string | number)[] = match ? [match] : []
    if (conversationIds.length) {
      clauses.push(`c.conversation_id IN (${conversationIds.map(() => '?').join(', ')})`)
      values.push(...conversationIds)
    }
    if (query.startTime !== undefined) {
      clauses.push('c.end_time >= ?')
      values.push(query.startTime)
    }
    if (query.endTime !== undefined) {
      clauses.push('c.start_time <= ?')
      values.push(query.endTime)
    }
    const ftsStartedAt = Date.now()
    const chunks = match
      ? asRows(
          this.database
            .prepare(
              `SELECT c.chunk_id, c.conversation_id, c.start_time, c.end_time, c.message_ids_json,
                      bm25(knowledge_fts) AS score
               FROM knowledge_fts
               JOIN knowledge_chunks c ON c.rowid = knowledge_fts.rowid
               WHERE ${clauses.join(' AND ')}
               ORDER BY score, c.end_time DESC
               LIMIT ?`
            )
            .all(...values, Math.max(1, Math.min(query.limit * 4, 100)))
        )
      : []
    ftsMs = Date.now() - ftsStartedAt
    const evidenceByMessage = new Map<string, KnowledgeEvidence>()
    for (const chunk of chunks) {
      const chunkExpandStartedAt = Date.now()
      const conversationId = String(chunk.conversation_id)
      const messageIds = JSON.parse(String(chunk.message_ids_json)) as string[]
      const messageLoadStartedAt = Date.now()
      const messages = asRows(
        this.database
          .prepare(
            `SELECT message_id, create_time, searchable_text, kind, sender_id, sender_name
             FROM knowledge_messages
             WHERE conversation_id = ? AND message_id IN (${messageIds.map(() => '?').join(', ')})`
          )
          .all(conversationId, ...messageIds)
      )
      messageLoadMs += Date.now() - messageLoadStartedAt
      const ranked = messages
        .filter((message) => !senderIds.size || senderIds.has(String(message.sender_id || '')))
        .map((message) => ({
          row: message,
          termScore: messageTermScore(String(message.searchable_text), terms)
        }))
        .filter((item) => item.termScore > 0 || senderIds.size > 0)
        .sort(
          (left, right) =>
            right.termScore - left.termScore ||
            Number(right.row.create_time) - Number(left.row.create_time)
        )
      for (const item of ranked) {
        const row = item.row
        const messageId = String(row.message_id)
        const identity = `${conversationId}\u0000${messageId}`
        if (evidenceByMessage.has(identity)) continue
        evidenceByMessage.set(identity, {
          chunkId: String(chunk.chunk_id),
          conversationId,
          startTime: Number(chunk.start_time),
          endTime: Number(chunk.end_time),
          messageId,
          senderId: row.sender_id ? String(row.sender_id) : undefined,
          sender: String(row.sender_name || row.sender_id || '未知成员'),
          timestamp: Number(row.create_time),
          messageIds,
          sourceKind: String(row.kind) as KnowledgeEvidence['sourceKind'],
          text: String(row.searchable_text),
          score: Number(chunk.score) - item.termScore / 1000
        })
      }
      chunkExpandMs += Date.now() - chunkExpandStartedAt
    }
    if (!chunks.length && this.fts.tokenizer === 'trigram') {
      const shortTermStartedAt = Date.now()
      for (const item of this.searchShortTerms(query, terms, conversationIds, senderIds)) {
        evidenceByMessage.set(`${item.conversationId}\u0000${item.messageId}`, item)
      }
      // The trigram short-term fallback uses a real local SQLite query but not MATCH.
      ftsMs += Date.now() - shortTermStartedAt
    }
    const rankingStartedAt = Date.now()
    const evidence = Array.from(evidenceByMessage.values())
      .sort(
        (left, right) => (left.score ?? 0) - (right.score ?? 0) || right.timestamp - left.timestamp
      )
      .slice(0, Math.max(1, Math.min(query.limit, 100)))
    rankingMs = Date.now() - rankingStartedAt
    return {
      evidence,
      timings: {
        ...emptyKnowledgeSearchTimings(),
        ftsMs,
        shortTermSearchMs,
        messageLoadMs,
        chunkExpandMs,
        rankingMs,
        totalMs: Date.now() - startedAt
      }
    }
  }

  private searchShortTerms(
    query: KnowledgeQuery,
    terms: string[],
    conversationIds: string[],
    senderIds: Set<string>
  ): KnowledgeEvidence[] {
    const shortTerms = terms.filter((term) => !isTrigramEligible(term))
    if (!shortTerms.length) return []
    const clauses = ['1 = 1']
    const values: (string | number)[] = []
    if (conversationIds.length) {
      clauses.push(`m.conversation_id IN (${conversationIds.map(() => '?').join(', ')})`)
      values.push(...conversationIds)
    }
    if (query.startTime !== undefined) {
      clauses.push('m.create_time >= ?')
      values.push(query.startTime)
    }
    if (query.endTime !== undefined) {
      clauses.push('m.create_time <= ?')
      values.push(query.endTime)
    }
    if (senderIds.size) {
      clauses.push(
        `m.sender_id IN (${Array.from(senderIds)
          .map(() => '?')
          .join(', ')})`
      )
      values.push(...senderIds)
    }
    clauses.push(
      `(${shortTerms.map(() => 'm.searchable_text LIKE ? COLLATE NOCASE').join(' OR ')})`
    )
    values.push(...shortTerms.map((term) => `%${term}%`))
    values.push(Math.max(1, Math.min(query.limit, 100)))
    return asRows(
      this.database
        .prepare(
          `SELECT m.conversation_id, m.message_id, m.create_time, m.searchable_text, m.kind, m.sender_id, m.sender_name
           FROM knowledge_messages m
           WHERE ${clauses.join(' AND ')}
           ORDER BY m.create_time DESC
           LIMIT ?`
        )
        .all(...values)
    )
      .map((row) => ({
        messageId: String(row.message_id),
        text: String(row.searchable_text),
        termScore: messageTermScore(String(row.searchable_text), shortTerms),
        row
      }))
      .sort(
        (left, right) =>
          right.termScore - left.termScore ||
          Number(right.row.create_time) - Number(left.row.create_time)
      )
      .map(({ messageId, text, row, termScore }) => ({
        chunkId: `short-exact:${String(row.conversation_id)}:${messageId}`,
        conversationId: String(row.conversation_id),
        startTime: Number(row.create_time),
        endTime: Number(row.create_time),
        messageId,
        senderId: row.sender_id ? String(row.sender_id) : undefined,
        sender: String(row.sender_name || row.sender_id || '未知成员'),
        timestamp: Number(row.create_time),
        messageIds: [messageId],
        sourceKind: String(row.kind) as KnowledgeEvidence['sourceKind'],
        text,
        score: -termScore / 1000
      }))
  }

  private searchByMetadata(
    query: KnowledgeQuery,
    conversationIds: string[],
    senderIds: Set<string>
  ): {
    evidence: KnowledgeEvidence[]
    conversationRetrieval?: KnowledgeConversationRetrieval
  } {
    const clauses = ['1 = 1']
    const values: (string | number)[] = []
    if (conversationIds.length) {
      clauses.push(`m.conversation_id IN (${conversationIds.map(() => '?').join(', ')})`)
      values.push(...conversationIds)
    }
    if (query.startTime !== undefined) {
      clauses.push('m.create_time >= ?')
      values.push(query.startTime)
    }
    if (query.endTime !== undefined) {
      clauses.push('m.create_time <= ?')
      values.push(query.endTime)
    }
    if (senderIds.size) {
      clauses.push(
        `m.sender_id IN (${Array.from(senderIds)
          .map(() => '?')
          .join(', ')})`
      )
      values.push(...senderIds)
    }
    const singleConversation = conversationIds.length === 1 && senderIds.size === 0
    if (singleConversation) {
      const count = this.database
        .prepare(
          `SELECT COUNT(*) AS total FROM knowledge_messages m WHERE ${clauses.join(' AND ')}`
        )
        .get(...values) as DbRow | undefined
      const totalMessages = Number(count?.total || 0)
      const rows = asRows(
        this.database
          .prepare(
            `SELECT m.conversation_id, m.message_id, m.create_time, m.searchable_text, m.kind,
                    m.sender_id, m.sender_name
             FROM knowledge_messages m
             WHERE ${clauses.join(' AND ')}
             ORDER BY m.create_time ASC
             LIMIT ?`
          )
          .all(...values, MAX_CONVERSATION_SUMMARY_SOURCE_MESSAGES)
      )
      const chunks: DbRow[][] = []
      for (const row of rows) {
        const previous = chunks.at(-1)?.at(-1)
        const isNewChunk =
          !previous ||
          Number(row.create_time) - Number(previous.create_time) > CONVERSATION_SUMMARY_GAP_MS ||
          chunks.at(-1)!.length >= CONVERSATION_SUMMARY_MAX_MESSAGES_PER_CHUNK
        if (isNewChunk) chunks.push([])
        chunks.at(-1)!.push(row)
      }
      const representativesByChunk: Array<Array<{ row: DbRow; chunk: DbRow[] }>> = []
      for (const chunk of chunks) {
        const preferred = chunk.filter((row) => String(row.kind) !== 'system')
        const pool = preferred.length ? preferred : chunk
        const ranked = [...pool].sort(
          (left, right) =>
            String(right.searchable_text).length - String(left.searchable_text).length ||
            Number(right.create_time) - Number(left.create_time)
        )
        const representatives = [ranked[0], pool[0], pool.at(-1)].filter(
          (row, index, items): row is DbRow => Boolean(row) && items.indexOf(row) === index
        )
        representativesByChunk.push(representatives.map((row) => ({ row, chunk })))
      }
      // Preserve at least one representative from every time slice before
      // adding a second/third. A simple first-60 cap would silently discard
      // the latest slices in long conversations, which is the opposite of a
      // useful "最近聊了什么" recap.
      const selected: Array<{ row: DbRow; chunk: DbRow[] }> = []
      for (
        let representativeIndex = 0;
        selected.length < MAX_CONVERSATION_SUMMARY_CANDIDATES;
        representativeIndex += 1
      ) {
        let added = false
        for (const representatives of representativesByChunk) {
          const representative = representatives[representativeIndex]
          if (representative && selected.length < MAX_CONVERSATION_SUMMARY_CANDIDATES) {
            selected.push(representative)
            added = true
          }
        }
        if (!added) break
      }
      const systemMessagesDeprioritized = rows.filter((row) => String(row.kind) === 'system').length
      return {
        evidence: selected.map(({ row, chunk }) => this.metadataEvidence(row, chunk)),
        conversationRetrieval: {
          conversationId: conversationIds[0],
          totalMessages,
          chunkCount: chunks.length,
          candidateMessages: selected.length,
          systemMessagesDeprioritized,
          complete: totalMessages <= MAX_CONVERSATION_SUMMARY_SOURCE_MESSAGES
        }
      }
    }
    values.push(Math.max(1, Math.min(query.limit, 100)))
    return {
      evidence: asRows(
        this.database
          .prepare(
            `SELECT m.conversation_id, m.message_id, m.create_time, m.searchable_text, m.kind, m.sender_id, m.sender_name,
                    m.image_ocr_text, m.voice_transcript
           FROM knowledge_messages m
           WHERE ${clauses.join(' AND ')}
           ORDER BY m.create_time DESC
           LIMIT ?`
          )
          .all(...values)
      ).map((row) => this.metadataEvidence(row))
    }
  }

  private metadataEvidence(row: DbRow, chunk?: DbRow[]): KnowledgeEvidence {
    const messageId = String(row.message_id)
    const first = chunk?.[0]
    const last = chunk?.at(-1)
    return {
      chunkId: chunk
        ? `conversation-summary:${String(row.conversation_id)}:${Number(first?.create_time || row.create_time)}`
        : `metadata:${String(row.conversation_id)}:${messageId}`,
      conversationId: String(row.conversation_id),
      startTime: Number(first?.create_time || row.create_time),
      endTime: Number(last?.create_time || row.create_time),
      messageId,
      senderId: row.sender_id ? String(row.sender_id) : undefined,
      sender: String(row.sender_name || row.sender_id || '未知成员'),
      timestamp: Number(row.create_time),
      messageIds: chunk ? chunk.map((item) => String(item.message_id)) : [messageId],
      sourceKind: String(row.kind) as KnowledgeEvidence['sourceKind'],
      // 内部前缀（`图片文字：`）绝不能进 Evidence：面向用户与模型的是可读文本，
      // 来源信息由下面的结构化字段表达。
      text: toEvidenceDisplayText(String(row.searchable_text)),
      ...(row.image_ocr_text ? { imageOcrText: String(row.image_ocr_text) } : {}),
      /*
       * 来源标记按"这条消息带什么派生内容"判定，与 `sourceKind` 正交：
       * `image_ocr` = 靠图片里的文字命中，`voice_transcript` = 靠语音转写命中。
       *
       * 两者都有时以图片 OCR 为先 —— 图片消息不会同时带语音转写，这里只是取确定值，
       * 实际不会出现需要二选一的数据。
       */
      ...(row.image_ocr_text
        ? { derivedSource: 'image_ocr' as const }
        : String(row.voice_transcript || '').trim()
          ? { derivedSource: 'voice_transcript' as const }
          : {}),
      score: String(row.kind) === 'system' ? 1 : 0
    }
  }

  searchWithStatus(query: KnowledgeQuery): KnowledgeSearchResult {
    const startedAt = Date.now()
    const statusStartedAt = Date.now()
    const status = this.getSearchStatus()
    const statusMs = Date.now() - statusStartedAt
    const measured = status.indexedChunkCount > 0 ? this.searchMeasured(query) : null
    const voiceStartedAt = Date.now()
    const voiceCoverage = this.getVoiceCoverage(query)
    const voiceCoverageMs = Date.now() - voiceStartedAt
    const workerExecutionMs = Date.now() - startedAt
    const statsRefreshMs = this.consumeStatsRefreshMs()
    return {
      ...status,
      // A long incremental pass can already have durable chunks. Those chunks are
      // safe to query and avoid falling back to a second scan of the source archive.
      evidence: measured?.evidence || [],
      timings: {
        ...(measured?.timings || emptyKnowledgeSearchTimings()),
        totalMs: workerExecutionMs,
        globalCountMs: statsRefreshMs,
        voiceCoverageMs,
        statusMs,
        workerExecutionMs
      },
      conversationRetrieval: measured?.conversationRetrieval,
      voiceCoverage
    }
  }

  private getVoiceCoverage(query: KnowledgeQuery): KnowledgeVoiceCoverage {
    const clauses = ["kind = 'voice'"]
    const values: (string | number)[] = []
    const conversationIds = Array.from(
      new Set([
        ...(query.conversationIds || []),
        ...(query.conversationId ? [query.conversationId] : [])
      ])
    ).filter(Boolean)
    // The common global query can use the same truthful snapshot as status.
    // Scoped or time-bounded coverage remains a real SQL aggregation because
    // its answer depends on the requested slice.
    if (!conversationIds.length && query.startTime === undefined && query.endTime === undefined) {
      return {
        voiceMessageCount: this.readStatNumber('stats_voice_message_count'),
        transcribedVoiceCount: this.readStatNumber('stats_transcribed_voice_count'),
        failedVoiceCount: this.readStatNumber('stats_failed_voice_count'),
        voiceCoverageComplete:
          this.readStatNumber('stats_voice_message_count') ===
          this.readStatNumber('stats_transcribed_voice_count')
      }
    }
    if (conversationIds.length) {
      clauses.push(`conversation_id IN (${conversationIds.map(() => '?').join(', ')})`)
      values.push(...conversationIds)
    }
    if (query.startTime !== undefined) {
      clauses.push('create_time >= ?')
      values.push(query.startTime)
    }
    if (query.endTime !== undefined) {
      clauses.push('create_time <= ?')
      values.push(query.endTime)
    }
    const row = this.database
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN voice_transcript IS NOT NULL AND trim(voice_transcript) <> '' THEN 1 ELSE 0 END) AS transcribed,
                SUM(CASE WHEN voice_transcript_state = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM knowledge_messages WHERE ${clauses.join(' AND ')}`
      )
      .get(...values) as DbRow | undefined
    const voiceMessageCount = Number(row?.total || 0)
    const transcribedVoiceCount = Number(row?.transcribed || 0)
    const failedVoiceCount = Number(row?.failed || 0)
    return {
      voiceMessageCount,
      transcribedVoiceCount,
      failedVoiceCount,
      voiceCoverageComplete: voiceMessageCount === transcribedVoiceCount
    }
  }

  private initialize(): void {
    this.database.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS knowledge_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS knowledge_messages (
        account_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        create_time INTEGER NOT NULL,
        content_hash TEXT NOT NULL,
        searchable_text TEXT NOT NULL,
        kind TEXT NOT NULL,
        sender_id TEXT,
        sender_name TEXT,
        attachment_json TEXT,
        voice_transcript TEXT,
        voice_transcript_state TEXT,
        image_ocr_text TEXT,
        PRIMARY KEY (conversation_id, message_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS knowledge_messages_conversation_time
        ON knowledge_messages (conversation_id, create_time);
      CREATE INDEX IF NOT EXISTS knowledge_messages_conversation_sender_time
        ON knowledge_messages (conversation_id, sender_id, create_time, message_id);
      -- 跨会话 lexical probe 的短词回退路径是「全表 LIKE + ORDER BY create_time DESC LIMIT k」。
      -- 没有这个索引时 SQLite 只能 SCAN + TEMP B-TREE，代价随表增长线性上升；
      -- 有了它就能按时间倒序走索引并提前终止（同一 ORDER BY / 同一 LIMIT，结果集完全一致），
      -- 降到毫秒级。它不改变任何检索语义，只是让同一条 SQL 有可用的访问路径。
      CREATE INDEX IF NOT EXISTS knowledge_messages_time
        ON knowledge_messages (create_time);
      -- 语音覆盖聚合按 (kind, conversation_id[, create_time]) 过滤；没有它就只能全表扫。
      CREATE INDEX IF NOT EXISTS knowledge_messages_kind_conversation
        ON knowledge_messages (kind, conversation_id);
      CREATE TABLE IF NOT EXISTS knowledge_chunks (
        rowid INTEGER PRIMARY KEY,
        chunk_id TEXT NOT NULL UNIQUE,
        account_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        start_time INTEGER NOT NULL,
        end_time INTEGER NOT NULL,
        text TEXT NOT NULL,
        message_ids_json TEXT NOT NULL,
        participant_ids_json TEXT NOT NULL,
        message_kinds_json TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        chunker_version TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS knowledge_chunks_conversation_time
        ON knowledge_chunks (conversation_id, end_time);
      CREATE TABLE IF NOT EXISTS knowledge_index_state (
        conversation_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        chunker_version TEXT NOT NULL,
        state TEXT NOT NULL,
        high_water_time INTEGER,
        indexed_message_count INTEGER NOT NULL DEFAULT 0,
        complete_snapshot INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        updated_at INTEGER NOT NULL,
        source_high_water_time INTEGER,
        backfill_resume_time INTEGER,
        backfill_resume_message_ids TEXT
      ) STRICT;
    `)
    const stateColumns = new Set(asRows(this.database.prepare('PRAGMA table_info(knowledge_index_state)').all()).map((row) => String(row.name)))
    if (!stateColumns.has('complete_snapshot')) {
      this.database.exec('ALTER TABLE knowledge_index_state ADD COLUMN complete_snapshot INTEGER NOT NULL DEFAULT 0')
    }
    if (!stateColumns.has('source_high_water_time')) {
      this.database.exec('ALTER TABLE knowledge_index_state ADD COLUMN source_high_water_time INTEGER')
    }
    // 分批回填的续跑位置：最后一条**已提交**收盘 chunk 的结束秒与它的消息 id。
    // 进程退出后从这里重读并跳过这些 id，重切结果才能与不间断运行一致。
    if (!stateColumns.has('backfill_resume_time')) {
      this.database.exec('ALTER TABLE knowledge_index_state ADD COLUMN backfill_resume_time INTEGER')
    }
    if (!stateColumns.has('backfill_resume_message_ids')) {
      this.database.exec(
        'ALTER TABLE knowledge_index_state ADD COLUMN backfill_resume_message_ids TEXT'
      )
    }
    const messageColumns = new Set(
      asRows(this.database.prepare('PRAGMA table_info(knowledge_messages)').all()).map((row) =>
        String(row.name)
      )
    )
    if (!messageColumns.has('voice_transcript_state')) {
      this.database.exec('ALTER TABLE knowledge_messages ADD COLUMN voice_transcript_state TEXT')
    }
    // 图片 OCR 派生文本单独留一列（不只是埋进 searchable_text）。
    //
    // 为什么必须落列而不是从 searchable_text 里截字符串：Evidence 需要回答
    // "这条结果是不是来自图片里的文字"，并按此给出来源标记与 OCR 片段。
    // 靠解析前缀来判来源，一旦前缀格式调整就会静默失效。
    if (!messageColumns.has('image_ocr_text')) {
      this.database.exec('ALTER TABLE knowledge_messages ADD COLUMN image_ocr_text TEXT')
    }
    const storedSchemaVersion = Number(this.readMeta('schema_version') ?? 0)
    if (storedSchemaVersion > 0 && storedSchemaVersion !== KNOWLEDGE_SCHEMA_VERSION) {
      // 身份规则变了：旧 message_id 与新身份完全失配，保留等于留下一堆指向错误消息的证据。
      // 索引是派生的、可重建，这里整体作废，让下一遍 pass 按新身份重建。
      this.database.exec(
        'DELETE FROM knowledge_chunks; DELETE FROM knowledge_messages; DELETE FROM knowledge_index_state;'
      )
      this.database.exec('DROP TABLE IF EXISTS knowledge_fts')
      this.createFtsTable()
      this.writeMeta('schema_version', String(KNOWLEDGE_SCHEMA_VERSION))
    } else {
      this.writeMetaIfMissing('schema_version', String(KNOWLEDGE_SCHEMA_VERSION))
    }
    const storedAccount = this.readMeta('account_id')
    if (storedAccount && storedAccount !== this.accountId) {
      throw new Error('Knowledge database account isolation check failed')
    }
    this.writeMetaIfMissing('account_id', this.accountId)
    const fingerprint = ftsConfigFingerprint(this.fts)
    const existingFingerprint = this.readMeta('fts_config')
    if (existingFingerprint && existingFingerprint !== fingerprint) {
      throw new Error('Knowledge FTS profile changed; rebuild this derived index before reuse')
    }
    this.writeMetaIfMissing('fts_config', fingerprint)
    this.createFtsTable()
    this.ensureStatsSnapshot()
  }

  private createFtsTable(): void {
    const content = this.ftsExternalContent
      ? ", content = 'knowledge_chunks', content_rowid = 'rowid'"
      : ''
    this.database.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(
        text,
        tokenize = '${ftsTokenize(this.fts)}'${content},
        detail = '${this.fts.detail}',
        columnsize = ${this.fts.columnsize}
      );
    `)
  }

  private async indexConversation(
    conversation: KnowledgeCapacityPreflightRequest['conversations'][number],
    chunker: KnowledgeCapacityPreflightRequest['chunker'],
    signal: AbortSignal | undefined,
    onProgress: (processed: number, chunks: number) => void
  ): Promise<{ chunkCount: number; updatedChunks: number }> {
    if (!conversation.conversationId) throw new Error('Knowledge conversation id is required')
    const normalized = conversation.messages.map((message) => {
      if (message.accountId !== this.accountId)
        throw new Error('Knowledge source account does not match database')
      if (message.conversationId !== conversation.conversationId) {
        throw new Error('Knowledge source conversation does not match request')
      }
      return normalizeKnowledgeMessage(message)
    })
    normalized.sort(
      (left, right) =>
        left.createTime - right.createTime || left.messageId.localeCompare(right.messageId)
    )

    const existingState = this.database
      .prepare('SELECT state FROM knowledge_index_state WHERE conversation_id = ?')
      .get(conversation.conversationId) as DbRow | undefined
    const existingMessages = new Map(
      asRows(
        this.database
          .prepare(
            'SELECT message_id, create_time, content_hash FROM knowledge_messages WHERE conversation_id = ?'
          )
          .all(conversation.conversationId)
      ).map((row) => [String(row.message_id), row])
    )
    const incomingIds = new Set(normalized.map((message) => message.messageId))
    let changedAt = existingState?.state === 'ready' ? -1 : 0
    for (let index = 0; index < normalized.length; index += 1) {
      const message = normalized[index]
      const existing = existingMessages.get(message.messageId)
      if (!existing || String(existing.content_hash) !== message.contentHash) {
        changedAt = changedAt < 0 ? index : Math.min(changedAt, index)
      }
    }
    if (conversation.completeSnapshot) {
      for (const messageId of existingMessages.keys()) {
        if (!incomingIds.has(messageId)) {
          // A removal can change any following chunk boundary, so safely rebuild this conversation.
          changedAt = 0
          break
        }
      }
    }
    if (changedAt < 0) {
      // 内容没有变化 → 不必重建分片。但仍然要记下这一遍扫到的**源侧**边界，
      // 否则下一次增量 pass 又会因为缺少标记而重读这个会话（永远无法跳过）。
      //
      // 单调推进：checkpoint 只应该前进。让一个"看起来更旧"的值覆盖它，会把已经追到最新的
      // 会话重新打回"有新消息"，于是每一遍都白读一次，还会让 freshness 误判回退。
      if (conversation.sourceHighWaterTime !== undefined) {
        this.database
          .prepare(
            `UPDATE knowledge_index_state
                SET source_high_water_time = MAX(COALESCE(source_high_water_time, 0), ?),
                    updated_at = ?
              WHERE conversation_id = ?`
          )
          .run(conversation.sourceHighWaterTime, Date.now(), conversation.conversationId)
      }
      return { chunkCount: 0, updatedChunks: 0 }
    }

    const rebuildStart = Math.max(0, changedAt - chunker.overlapMessages)
    const boundaryTime = normalized[rebuildStart]?.createTime ?? 0
    this.database.exec('BEGIN IMMEDIATE')
    try {
      this.upsertState(
        conversation.conversationId,
        chunker.version,
        'indexing',
        null,
        normalized.length,
        null,
        conversation.completeSnapshot
      )
      await this.writeMessageLedger(
        conversation.conversationId,
        normalized,
        conversation.completeSnapshot,
        signal,
        onProgress
      )

      const staleChunks = asRows(
        this.database
          .prepare(
            `SELECT rowid, text FROM knowledge_chunks
             WHERE conversation_id = ? AND chunker_version = ? AND end_time >= ?`
          )
          .all(conversation.conversationId, chunker.version, boundaryTime)
      )
      for (let index = 0; index < staleChunks.length; index += 1) {
        this.assertNotAborted(signal)
        this.deleteFtsRow(Number(staleChunks[index].rowid), String(staleChunks[index].text))
        if (index % YIELD_EVERY === 0) await waitForWorkerTurn()
      }
      this.database
        .prepare(
          'DELETE FROM knowledge_chunks WHERE conversation_id = ? AND chunker_version = ? AND end_time >= ?'
        )
        .run(conversation.conversationId, chunker.version, boundaryTime)

      const chunks = chunkConversation(normalized, chunker).filter(
        (chunk) => chunk.endTime >= boundaryTime
      )
      const now = Date.now()
      for (let index = 0; index < chunks.length; index += 1) {
        this.assertNotAborted(signal)
        this.upsertChunk(chunks[index], now)
        if (index % YIELD_EVERY === 0) {
          onProgress(normalized.length, index + 1)
          await waitForWorkerTurn()
        }
      }
      const highWater = normalized.length ? normalized[normalized.length - 1].createTime : null
      this.upsertState(
        conversation.conversationId,
        chunker.version,
        'ready',
        highWater,
        normalized.length,
        null,
        conversation.completeSnapshot,
        conversation.sourceHighWaterTime ?? null
      )
      this.database.exec('COMMIT')
      return { chunkCount: chunks.length, updatedChunks: chunks.length }
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  /** 分批索引：不持有整会话消息；旧 chunk 不预删，取消后原索引仍可用。 */
  async indexConversationStreaming(
    conversationId: string,
    batches: AsyncIterable<readonly KnowledgeSourceMessage[]>,
    chunker: KnowledgeChunkerConfig,
    options: {
      completeSnapshot: boolean
      sourceHighWaterTime?: number
      /** 上次中断位置；从该秒重读并跳过这些已提交消息。 */
      resume?: { time: number; messageIds: string[] }
    },
    signal: AbortSignal | undefined,
    onProgress: (processed: number, chunks: number) => void
  ): Promise<KnowledgeStreamIndexResult> {
    if (!conversationId) throw new Error('Knowledge conversation id is required')
    const streamer = createChunkStreamer(chunker)
    const passStartedAt = Date.now()
    const skipIds = new Set(options.resume?.messageIds ?? [])
    // 续跑只重建边界之后的部分；边界那一秒已提交的消息必须整秒排除，
    // 否则重切出的 chunk 会与已提交的那一个重复。
    const rebuildFromTime = options.resume ? options.resume.time + 1 : 0
    if (options.resume) {
      const rows = asRows(
        this.database
          .prepare(
            'SELECT message_id FROM knowledge_messages WHERE conversation_id = ? AND create_time = ?'
          )
          .all(conversationId, options.resume.time)
      )
      for (const row of rows) skipIds.add(String(row.message_id))
    }
    let processed = 0
    let chunkCount = 0
    let resumeTime = options.resume?.time ?? null
    let resumeIds: string[] = options.resume?.messageIds?.slice() ?? []

    const commitChunks = (chunks: KnowledgeChunk[], now: number): void => {
      for (const chunk of chunks) {
        this.upsertChunkIdempotent(chunk, now)
        chunkCount += 1
        resumeTime = chunk.endTime
        resumeIds = chunk.messageIds.slice()
      }
    }

    const commitBatch = async (normalized: KnowledgeNormalizedMessage[]): Promise<void> => {
      this.database.exec('BEGIN IMMEDIATE')
      try {
        await this.writeMessageLedger(conversationId, normalized, false, signal, (count) => {
          onProgress(processed + count, chunkCount)
        })
        commitChunks(streamer.push(normalized), Date.now())
        this.writeBackfillCursor(
          conversationId,
          chunker.version,
          processed,
          resumeTime,
          resumeIds
        )
        this.database.exec('COMMIT')
      } catch (error) {
        this.database.exec('ROLLBACK')
        throw error
      }
    }

    let cancelled = false
    try {
      for await (const batch of batches) {
        this.assertNotAborted(signal)
        if (!batch.length) continue
        const normalized: KnowledgeNormalizedMessage[] = []
        for (const message of batch) {
          if (message.accountId !== this.accountId) {
            throw new Error('Knowledge source account does not match database')
          }
          if (message.conversationId !== conversationId) {
            throw new Error('Knowledge source conversation does not match request')
          }
          const item = normalizeKnowledgeMessage(message)
          // 续跑重读到的已提交消息不能再进入切分，否则会产生内容重复的 chunk。
          if (skipIds.delete(item.messageId)) continue
          normalized.push(item)
        }
        processed += normalized.length
        // 空批次也要落一次游标：上游可能连续返回"全是已提交消息"的页。
        if (normalized.length) await commitBatch(normalized)
        onProgress(processed, chunkCount)
      }

      this.database.exec('BEGIN IMMEDIATE')
      try {
        commitChunks(streamer.drain(), Date.now())
        await this.purgeStaleChunks(
          conversationId,
          chunker.version,
          rebuildFromTime,
          passStartedAt,
          signal
        )
        this.upsertState(
          conversationId,
          chunker.version,
          'ready',
          resumeTime,
          processed,
          null,
          options.completeSnapshot,
          options.sourceHighWaterTime ?? null
        )
        this.clearBackfillCursor(conversationId)
        this.database.exec('COMMIT')
      } catch (error) {
        this.database.exec('ROLLBACK')
        throw error
      }
    } catch (error) {
      if (signal?.aborted) {
        cancelled = true
      } else {
        this.markBackfillFailed(conversationId, error)
        throw error
      }
    }

    return { processedMessages: processed, chunkCount, cancelled, resumeTime, resumeMessageIds: resumeIds }
  }

  /** 每个会话的索引状态快照：覆盖度判断只能看它，不能看全局最新时间。 */
  readConversationIndexStates(): Record<string, KnowledgeConversationIndexState> {
    const rows = asRows(
      this.database
        .prepare(
          `SELECT conversation_id, state, complete_snapshot, source_high_water_time, indexed_message_count
             FROM knowledge_index_state`
        )
        .all()
    )
    const result: Record<string, KnowledgeConversationIndexState> = {}
    for (const row of rows) {
      const highWater = Number(row.source_high_water_time)
      result[String(row.conversation_id)] = {
        state: String(row.state ?? ''),
        completeSnapshot: Number(row.complete_snapshot) === 1,
        sourceHighWaterTime: Number.isFinite(highWater) && highWater > 0 ? highWater : null,
        indexedMessageCount: Number(row.indexed_message_count) || 0
      }
    }
    return result
  }

  /** 分批回填结束后补写源侧边界；只前进，不回退。 */
  advanceSourceHighWater(conversationId: string, value: number): void {
    if (!Number.isFinite(value) || value <= 0) return
    this.database
      .prepare(
        `UPDATE knowledge_index_state
            SET source_high_water_time = MAX(COALESCE(source_high_water_time, 0), ?),
                updated_at = ?
          WHERE conversation_id = ?`
      )
      .run(Math.floor(value), Date.now(), conversationId)
  }

  /** 整遍读完时才刷新的全局口径；分批 pass 不得调用。 */
  writeSourceTotals(sourceMessageCount: number, sourceLatestAt?: number): void {
    this.writeMeta('source_message_count', String(sourceMessageCount))
    this.refreshStatsSnapshot()
    if (typeof sourceLatestAt === 'number' && sourceLatestAt > 0) {
      this.writeMeta('source_latest_at', String(Math.floor(sourceLatestAt)))
    }
  }

  /** 上次中断的分页位置；没有可复用的位置时返回 null。 */
  readBackfillResume(conversationId: string): { time: number; messageIds: string[] } | null {
    const row = this.database
      .prepare(
        'SELECT backfill_resume_time, backfill_resume_message_ids FROM knowledge_index_state WHERE conversation_id = ?'
      )
      .get(conversationId) as DbRow | undefined
    const time = Number(row?.backfill_resume_time)
    if (!Number.isFinite(time) || time <= 0) return null
    let messageIds: string[] = []
    try {
      const parsed = JSON.parse(String(row?.backfill_resume_message_ids || '[]'))
      if (Array.isArray(parsed)) messageIds = parsed.map((value) => String(value))
    } catch {
      messageIds = []
    }
    return { time, messageIds }
  }

  private writeBackfillCursor(
    conversationId: string,
    chunkerVersion: string,
    messageCount: number,
    resumeTime: number | null,
    resumeMessageIds: string[]
  ): void {
    this.database
      .prepare(
        `INSERT INTO knowledge_index_state (
          conversation_id, account_id, chunker_version, state, high_water_time,
          indexed_message_count, complete_snapshot, last_error, updated_at,
          backfill_resume_time, backfill_resume_message_ids
        ) VALUES (?, ?, ?, 'backfilling', NULL, ?, 0, NULL, ?, ?, ?)
        ON CONFLICT(conversation_id) DO UPDATE SET
          chunker_version = excluded.chunker_version,
          state = 'backfilling',
          indexed_message_count = excluded.indexed_message_count,
          complete_snapshot = 0,
          updated_at = excluded.updated_at,
          backfill_resume_time = excluded.backfill_resume_time,
          backfill_resume_message_ids = excluded.backfill_resume_message_ids`
      )
      .run(
        conversationId,
        this.accountId,
        chunkerVersion,
        messageCount,
        Date.now(),
        resumeTime,
        encodedJson(resumeMessageIds)
      )
  }

  private clearBackfillCursor(conversationId: string): void {
    this.database
      .prepare(
        `UPDATE knowledge_index_state
            SET backfill_resume_time = NULL, backfill_resume_message_ids = NULL
          WHERE conversation_id = ?`
      )
      .run(conversationId)
  }

  private markBackfillFailed(conversationId: string, error: unknown): void {
    try {
      this.database
        .prepare(
          `UPDATE knowledge_index_state
              SET state = 'partial', last_error = ?, updated_at = ?
            WHERE conversation_id = ?`
        )
        .run(error instanceof Error ? error.message : String(error), Date.now(), conversationId)
    } catch {
      // 失败标记本身失败时保留原状态，调用方仍能从异常得知结果。
    }
  }

  /** 两个条件缺一不可：漏掉 `end_time >= fromEndTime` 会把已提交的前半段整段删掉。 */
  private async purgeStaleChunks(
    conversationId: string,
    chunkerVersion: string,
    fromEndTime: number,
    beforeUpdatedAt: number,
    signal: AbortSignal | undefined
  ): Promise<void> {
    const select = this.database.prepare(
      `SELECT rowid, text FROM knowledge_chunks
        WHERE conversation_id = ? AND chunker_version = ? AND updated_at < ? AND end_time >= ?
        LIMIT 200`
    )
    const remove = this.database.prepare('DELETE FROM knowledge_chunks WHERE rowid = ?')
    while (true) {
      this.assertNotAborted(signal)
      const rows = asRows(select.all(conversationId, chunkerVersion, beforeUpdatedAt, fromEndTime))
      if (!rows.length) break
      for (const row of rows) {
        this.deleteFtsRow(Number(row.rowid), String(row.text))
        remove.run(Number(row.rowid))
      }
      await waitForWorkerTurn()
    }
  }

  private upsertChunkIdempotent(chunk: KnowledgeChunk, now: number): void {
    const existing = this.database
      .prepare('SELECT rowid FROM knowledge_chunks WHERE chunk_id = ?')
      .get(chunk.chunkId) as DbRow | undefined
    // chunk_id 由 messageIds 决定，同 id 即同正文；重读时先撤旧 FTS 行再插入，
    // 否则 FTS5 会对已存在的 rowid 报唯一约束。
    if (existing) this.deleteFtsRow(Number(existing.rowid), chunk.text)
    this.upsertChunk(chunk, now)
  }

  private async writeMessageLedger(    conversationId: string,
    messages: KnowledgeNormalizedMessage[],
    completeSnapshot: boolean,
    signal: AbortSignal | undefined,
    onProgress: (processed: number, chunks: number) => void
  ): Promise<void> {
    const upsert = this.database.prepare(
      `INSERT INTO knowledge_messages (
        account_id, conversation_id, message_id, create_time, content_hash, searchable_text,
        kind, sender_id, sender_name, attachment_json, voice_transcript, voice_transcript_state,
        image_ocr_text
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(conversation_id, message_id) DO UPDATE SET
        create_time = excluded.create_time,
        content_hash = excluded.content_hash,
        searchable_text = excluded.searchable_text,
        kind = excluded.kind,
        sender_id = excluded.sender_id,
        sender_name = excluded.sender_name,
        attachment_json = excluded.attachment_json,
        voice_transcript = excluded.voice_transcript,
        voice_transcript_state = excluded.voice_transcript_state,
        image_ocr_text = excluded.image_ocr_text`
    )
    for (let index = 0; index < messages.length; index += 1) {
      this.assertNotAborted(signal)
      const message = messages[index]
      upsert.run(
        this.accountId,
        conversationId,
        message.messageId,
        message.createTime,
        message.contentHash,
        message.searchableText,
        message.kind,
        message.senderId ?? null,
        message.senderName ?? null,
        message.attachment ? encodedJson(message.attachment) : null,
        message.voiceTranscript ?? null,
        message.voiceTranscriptState ?? null,
        message.imageOcrText ?? null
      )
      if (index % YIELD_EVERY === 0) {
        onProgress(index + 1, 0)
        await waitForWorkerTurn()
      }
    }
    if (!completeSnapshot) return
    const incoming = new Set(messages.map((message) => message.messageId))
    const existing = asRows(
      this.database
        .prepare('SELECT message_id FROM knowledge_messages WHERE conversation_id = ?')
        .all(conversationId)
    )
    const remove = this.database.prepare(
      'DELETE FROM knowledge_messages WHERE conversation_id = ? AND message_id = ?'
    )
    for (const row of existing) {
      const messageId = String(row.message_id)
      if (!incoming.has(messageId)) remove.run(conversationId, messageId)
    }
  }

  private upsertChunk(chunk: KnowledgeChunk, now: number): void {
    this.database
      .prepare(
        `INSERT INTO knowledge_chunks (
          chunk_id, account_id, conversation_id, start_time, end_time, text, message_ids_json,
          participant_ids_json, message_kinds_json, content_hash, chunker_version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(chunk_id) DO UPDATE SET
          text = excluded.text,
          message_ids_json = excluded.message_ids_json,
          participant_ids_json = excluded.participant_ids_json,
          message_kinds_json = excluded.message_kinds_json,
          content_hash = excluded.content_hash,
          updated_at = excluded.updated_at`
      )
      .run(
        chunk.chunkId,
        this.accountId,
        chunk.conversationId,
        chunk.startTime,
        chunk.endTime,
        chunk.text,
        encodedJson(chunk.messageIds),
        encodedJson(chunk.participantIds),
        encodedJson(chunk.messageKinds),
        chunk.contentHash,
        chunk.chunkerVersion,
        now,
        now
      )
    const row = this.database
      .prepare('SELECT rowid FROM knowledge_chunks WHERE chunk_id = ?')
      .get(chunk.chunkId) as DbRow
    this.insertFtsRow(Number(row.rowid), chunk.text)
  }

  private insertFtsRow(rowid: number, text: string): void {
    if (this.ftsExternalContent) {
      this.database.prepare('INSERT INTO knowledge_fts(rowid, text) VALUES (?, ?)').run(rowid, text)
      return
    }
    // FTS5 virtual tables do not implement SQLite UPSERT. Replace the row in
    // two statements so the internal-content benchmark profile remains valid.
    this.database.prepare('DELETE FROM knowledge_fts WHERE rowid = ?').run(rowid)
    this.database.prepare('INSERT INTO knowledge_fts(rowid, text) VALUES (?, ?)').run(rowid, text)
  }

  private deleteFtsRow(rowid: number, text: string): void {
    if (this.ftsExternalContent) {
      this.database
        .prepare("INSERT INTO knowledge_fts(knowledge_fts, rowid, text) VALUES ('delete', ?, ?)")
        .run(rowid, text)
      return
    }
    this.database.prepare('DELETE FROM knowledge_fts WHERE rowid = ?').run(rowid)
  }

  private setRunState(state: string, error: string | null = null): void {
    this.writeMeta('run_state', state)
    this.writeMeta('run_error', error || '')
    this.writeMeta('updated_at', String(Date.now()))
  }

  private upsertState(
    conversationId: string,
    chunkerVersion: string,
    state: string,
    highWater: number | null,
    messageCount: number,
    error: string | null = null,
    completeSnapshot = false,
    /**
     * 这一遍从 WCDB 读到的**原始**最新 create_time（epoch ms，未经过滤）。
     * 与 `highWater`（索引里最后一条可建模消息的时间）不同：图片等不可建模消息会被后者漏掉，
     * 于是「最后一条恰好是图片」的会话每次都会被认为是"有新消息"。源侧边界没有这个问题。
     */
    sourceHighWater: number | null = null
  ): void {
    this.database
      .prepare(
        `INSERT INTO knowledge_index_state (
          conversation_id, account_id, chunker_version, state, high_water_time,
          indexed_message_count, complete_snapshot, last_error, updated_at, source_high_water_time
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(conversation_id) DO UPDATE SET
          account_id = excluded.account_id,
          chunker_version = excluded.chunker_version,
          state = excluded.state,
          high_water_time = excluded.high_water_time,
          indexed_message_count = excluded.indexed_message_count,
          complete_snapshot = excluded.complete_snapshot,
          last_error = excluded.last_error,
          updated_at = excluded.updated_at,
          -- 单调推进 + 保留 NULL 语义：新值为 NULL 时保持旧值；否则取两者较大者。
          -- 若退化成写 0，readSourceHighWaterMarks() 的 IS NOT NULL 就会把该会话
          -- 当成"有 checkpoint 但等于 0"，从而每遍都误走 backfill 全量读。
          source_high_water_time = CASE
            WHEN excluded.source_high_water_time IS NULL THEN knowledge_index_state.source_high_water_time
            ELSE MAX(COALESCE(knowledge_index_state.source_high_water_time, 0), excluded.source_high_water_time)
          END`
      )
      .run(
        conversationId,
        this.accountId,
        chunkerVersion,
        state,
        highWater,
        messageCount,
        completeSnapshot ? 1 : 0,
        error,
        Date.now(),
        sourceHighWater
      )
  }

  /**
   * 每个会话「已经索引到源数据的哪个时刻」（epoch ms）。
   *
   * 增量 pass 用它判断哪些会话真的需要重新读取：Session 行的 `last_timestamp` 不晚于这个值
   * 就说明没有新消息，可以直接跳过（不读 WCDB、不写索引）。
   */
  readSourceHighWaterMarks(): Record<string, number> {
    const marks: Record<string, number> = {}
    for (const row of asRows(
      this.database
        .prepare(
          'SELECT conversation_id, source_high_water_time FROM knowledge_index_state WHERE source_high_water_time IS NOT NULL'
        )
        .all()
    )) {
      marks[String(row.conversation_id)] = Number(row.source_high_water_time)
    }
    return marks
  }

  private readMeta(key: string): string | null {
    const row = this.database.prepare('SELECT value FROM knowledge_meta WHERE key = ?').get(key) as
      | DbRow
      | undefined
    return row ? String(row.value) : null
  }

  private writeMetaIfMissing(key: string, value: string): void {
    this.database
      .prepare('INSERT INTO knowledge_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING')
      .run(key, value)
  }

  private writeMeta(key: string, value: string): void {
    this.database
      .prepare(
        'INSERT INTO knowledge_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
      .run(key, value)
  }

  /**
   * Counts are a database-state snapshot, not a per-search query. The snapshot
   * is marked stale before indexing and refreshed only after the final request
   * in a complete source pass. If the process is reopened while stale (for
   * example after an incremental update, cancellation or crash), the first
   * Worker operation reconciles it once before serving status/search.
   */
  private ensureStatsSnapshot(): void {
    if (this.readMeta('stats_state') === 'fresh') return
    this.refreshStatsSnapshot()
  }

  /**
   * 搜索热路径专用的快照读取（**不做全表聚合**）。
   *
   * 分开的原因：`markStatsStale()` 在**每次** `index()` 调用时都会执行，而
   * `KnowledgeSearchService.indexAccount` 是**逐会话**调用 `index()` 的，所以一遍后台 pass
   * 进行中 `stats_state` 几乎永远是 `'stale'`，pass 被中断后更是会一直留在 `'stale'`。
   * 如果每次搜索都因此重做三次全表聚合（messages / chunks / voice），单个 probe 的代价就是
   * 数十秒级，交互查询会被卡住。
   *
   * 规则：只有在快照**从未建立**（首库）或**明显与真实数据不符**（快照说 0 个分片、
   * 但库里确实有分片 → 会把可查询的库误报成 unavailable）时才刷新。其余情况沿用上一次完整
   * pass 写下的结论：数字可能略旧，但不会把可查询的库说成不可用，也不会把交互查询卡在
   * 全表聚合上。
   */
  private ensureStatsSnapshotForQuery(): void {
    const state = this.readMeta('stats_state')
    if (state === 'fresh') return
    if (state === null) {
      this.refreshStatsSnapshot()
      return
    }
    if (this.readStatNumber('stats_chunk_count') === 0 && this.hasAnyChunk()) {
      this.refreshStatsSnapshot()
    }
  }

  /** 只探一行，用于避免把"有分片但快照过期"的库报成不可用。 */
  private hasAnyChunk(): boolean {
    try {
      return Boolean(
        this.database.prepare('SELECT 1 AS present FROM knowledge_chunks LIMIT 1').get()
      )
    } catch {
      return false
    }
  }

  private markStatsStale(): void {
    this.writeMeta('stats_state', 'stale')
  }

  private refreshStatsSnapshot(): void {
    const startedAt = Date.now()
    const messageCount = Number(
      (this.database.prepare('SELECT COUNT(*) AS count FROM knowledge_messages').get() as DbRow)
        .count
    )
    const chunkCount = Number(
      (this.database.prepare('SELECT COUNT(*) AS count FROM knowledge_chunks').get() as DbRow).count
    )
    const voice = this.database
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN voice_transcript IS NOT NULL AND trim(voice_transcript) <> '' THEN 1 ELSE 0 END) AS transcribed,
                SUM(CASE WHEN voice_transcript_state = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM knowledge_messages WHERE kind = 'voice'`
      )
      .get() as DbRow
    this.writeMeta('stats_message_count', String(messageCount))
    this.writeMeta('stats_chunk_count', String(chunkCount))
    this.writeMeta('stats_voice_message_count', String(Number(voice.total || 0)))
    this.writeMeta('stats_transcribed_voice_count', String(Number(voice.transcribed || 0)))
    this.writeMeta('stats_failed_voice_count', String(Number(voice.failed || 0)))
    this.writeMeta('stats_updated_at', String(Date.now()))
    this.writeMeta('stats_state', 'fresh')
    this.pendingStatsRefreshMs += Date.now() - startedAt
  }

  private readStatNumber(key: string): number {
    const raw = this.readMeta(key)
    const value = raw === null ? NaN : Number(raw)
    return Number.isFinite(value) && value >= 0 ? value : 0
  }

  private consumeStatsRefreshMs(): number {
    const value = this.pendingStatsRefreshMs
    this.pendingStatsRefreshMs = 0
    return value
  }

  private databaseBytes(): number {
    return existsSync(this.databasePath) ? statSync(this.databasePath).size : 0
  }

  private walBytes(): number {
    const path = `${this.databasePath}-wal`
    return existsSync(path) ? statSync(path).size : 0
  }

  private assertNotAborted(signal: AbortSignal | undefined): void {
    if (signal?.aborted) throw new DOMException('Knowledge indexing cancelled', 'AbortError')
  }
}

/**
 * Pure, read-only capacity estimate. It intentionally does not construct a
 * SQLite database or open the source archive, so callers can show a preflight
 * before enabling a knowledge base.
 */
export async function estimateKnowledgeCapacityPreflight(
  request: KnowledgeCapacityPreflightRequest
): Promise<KnowledgeCapacityPreflight> {
  const sources = request.conversations.flatMap((conversation) => conversation.messages)
  if (sources.some((message) => message.accountId !== request.accountId)) {
    throw new Error('Knowledge preflight received messages from another account')
  }
  const normalized = sources.map(normalizeKnowledgeMessage)
  const indexable = normalized.filter((message) => Boolean(message.searchableText))
  const sampleSize = Math.min(indexable.length, 2_000)
  const stride = sampleSize ? Math.max(1, Math.floor(indexable.length / sampleSize)) : 1
  const sampled = indexable.filter((_, index) => index % stride === 0).slice(0, sampleSize)
  const sampledByConversation = new Map<string, KnowledgeNormalizedMessage[]>()
  for (const message of sampled) {
    const existing = sampledByConversation.get(message.conversationId) || []
    existing.push(message)
    sampledByConversation.set(message.conversationId, existing)
  }
  const sampledChunks = Array.from(sampledByConversation.values()).flatMap((messages) =>
    chunkConversation(messages, request.chunker)
  )
  const averageMessagesPerChunk = sampledChunks.length
    ? sampled.length / sampledChunks.length
    : Math.max(1, request.chunker.maxMessages)
  const estimatedChunkCount = Math.ceil(indexable.length / averageMessagesPerChunk)
  const textBytes = indexable.reduce(
    (total, message) => total + byteLength(message.searchableText),
    0
  )
  const estimatedDatabaseBytesLow = Math.max(
    4 * 1024 * 1024,
    Math.ceil(textBytes * 1.2 + estimatedChunkCount * 360)
  )
  const estimatedDatabaseBytesHigh = Math.max(
    estimatedDatabaseBytesLow,
    Math.ceil(textBytes * 3.2 + estimatedChunkCount * 980)
  )
  const estimatedBuildPeakBytesLow = Math.ceil(estimatedDatabaseBytesLow * 1.5 + 1024 * 1024 * 1024)
  const estimatedBuildPeakBytesHigh = Math.ceil(estimatedDatabaseBytesHigh * 2 + 1024 * 1024 * 1024)
  const warnings: string[] = []
  if (!indexable.length) warnings.push('当前样本没有可索引的文本、附件元数据或语音转写')
  let hasSufficientDiskSpace: boolean | undefined
  if (request.availableDiskBytes !== undefined) {
    hasSufficientDiskSpace = request.availableDiskBytes >= estimatedBuildPeakBytesHigh
    if (!hasSufficientDiskSpace) warnings.push('可用磁盘空间低于保守建库峰值预估，建议暂缓建立索引')
  }
  return {
    accountId: request.accountId,
    sourceMessageCount: sources.length,
    indexableMessageCount: indexable.length,
    indexableTextBytes: textBytes,
    voiceTranscriptCount: normalized.filter((message) => Boolean(message.voiceTranscript)).length,
    attachmentMetadataCount: normalized.filter((message) => Boolean(message.attachment?.name))
      .length,
    sampledChunkCount: sampledChunks.length,
    estimatedChunkCount,
    estimatedDatabaseBytesLow,
    estimatedDatabaseBytesHigh,
    estimatedBuildPeakBytesLow,
    estimatedBuildPeakBytesHigh,
    availableDiskBytes: request.availableDiskBytes,
    hasSufficientDiskSpace,
    warnings
  }
}
