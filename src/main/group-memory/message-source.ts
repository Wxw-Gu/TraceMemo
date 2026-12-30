import { stripGroupSenderPrefix } from '../../shared/extensions/events'
import {
  GROUP_MEMORY_MAX_EXTRACT_MESSAGES,
  type GroupMemoryEvidence,
  type GroupMemoryResolvedEvidenceItem
} from '../../shared/group-memory'
import type { GroupMemberStatsResult } from '../../shared/group-stats'
import type { KnowledgeMemberMessagesPageResult } from '../../shared/knowledge'
import type { FormattedMessage } from '../services/chat-service'
import { computeMessageFingerprint } from './identity'

export interface GroupMemberDirectoryEntry {
  senderId: string
  displayName: string
  groupNickname: string
  avatar: string
}

export interface GroupMemorySourceMessage {
  anchorMessageId: string
  localId?: number
  sentAtMs: number
  senderId: string
  senderName: string
  text: string
  sourceFingerprint: string
  isSelf: boolean
}

export interface MessagePageBatch {
  messages: FormattedMessage[]
  failedStores: string[]
}

export interface GroupMemoryMessageReader {
  getCurrentMembers(conversationKey: string): Promise<GroupMemberDirectoryEntry[]>
  /** 按指定 senderId 集合按需补齐显示名与头像，不整群 materialize。 */
  resolveMemberProfiles?: (
    conversationKey: string,
    senderIds: string[]
  ) => Promise<GroupMemberDirectoryEntry[]>
  getMemberStats(
    conversationKey: string,
    startMs: number,
    endMs: number
  ): Promise<GroupMemberStatsResult | null>
  /** 快速只读统计会话在指定起点后的原始消息总数（拿不到时返回 null）。 */
  countConversationMessages?: (conversationKey: string, sinceMs?: number) => Promise<number | null>
  /** 独立成员历史 keyset 分页（走 Knowledge 复合索引，无 100 条截断限制）。 */
  queryIndexedMemberMessagesPage?: (request: {
    conversationKey: string
    senderId?: string
    startMs: number
    endMs: number
    afterCreateTime?: number
    afterMessageId?: string
    limit?: number
  }) => Promise<KnowledgeMemberMessagesPageResult | null>
  iterateConversationPages(
    conversationKey: string,
    options: { pageSize?: number; sinceMs?: number }
  ): AsyncIterable<MessagePageBatch>
  readMessagesInWindow(
    conversationKey: string,
    startSec: number,
    endSec: number
  ): Promise<FormattedMessage[]>
}

export interface ScanProgressSnapshot {
  scannedMessages: number
  totalMessages: number | null
  matchedMessages: number
}

interface ScanTarget {
  accountKey?: string
  targetSenderId?: string
}

export interface ScanFullHistoryInput extends ScanTarget {
  conversationKey: string
  startMs: number
  endMs: number
  allowedSenderIds?: Set<string>
  excludedSenderIds?: Set<string>
  signal?: AbortSignal
  onProgress?: (progress: ScanProgressSnapshot) => void
}

export interface ScanFullHistoryResult {
  messages: GroupMemorySourceMessage[]
  groupTotalMessages: number
  scannedMessages: number
  participantIds: string[]
  messageCountBySender: Map<string, number>
  coverageGaps: string[]
  sourcePath: 'knowledge_index' | 'stream_fallback' | 'hybrid'
  highWaterMs: number
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

/** 将候选时间戳聚合成窄时间窗（单窗跨度不超过 180 秒），避免跨月大窗口把整库原始消息全部加载进内存。 */
function clusterNarrowTimestampWindows(
  timestampsMs: number[],
  maxGapSec = 90,
  maxSpanSec = 180
): Array<{ startSec: number; endSec: number }> {
  if (timestampsMs.length === 0) return []
  const secs = Array.from(new Set(timestampsMs.map((ms) => Math.floor(ms / 1000)))).sort(
    (a, b) => a - b
  )
  const windows: Array<{ startSec: number; endSec: number }> = []
  let start = Math.max(0, secs[0] - 2)
  let end = secs[0] + 2
  for (let i = 1; i < secs.length; i += 1) {
    const s = secs[i]
    if (s - (end - 2) <= maxGapSec && s + 2 - start <= maxSpanSec) {
      end = s + 2
    } else {
      windows.push({ startSec: start, endSec: end })
      start = Math.max(0, s - 2)
      end = s + 2
    }
  }
  windows.push({ startSec: start, endSec: end })
  return windows
}

export interface ScanEligibleMessagesInput extends ScanTarget {
  conversationKey: string
  startMs: number
  endMs: number
  excludedSenderIds?: Set<string>
  maxMessages?: number
  signal?: AbortSignal
}

export interface ScanEligibleMessagesResult {
  messages: GroupMemorySourceMessage[]
  scannedMessages: number
  truncated: boolean
  participantIds: string[]
  coverageGaps: string[]
  activeDaysBySender: Map<string, number>
}

export function normalizeAnchorMessageId(rawId: string | undefined, createTimeSec?: number, localId?: number): string {
  const cleaned = String(rawId || '')
    .trim()
    .replace(/^local:/, '')
  if (cleaned) return cleaned
  if (createTimeSec && localId !== undefined) return `${createTimeSec}:${localId}`
  return ''
}

function isRecalledOrRecovered(msg: FormattedMessage): boolean {
  const extended = msg as FormattedMessage & { recoveredFromRecallJournal?: boolean }
  return Boolean(extended.recalled || extended.recoveredFromRecallJournal)
}

export function isEligiblePlainTextMessage(msg: FormattedMessage, target: ScanTarget = {}): boolean {
  if (!msg) return false
  if (msg.from === 'system' || msg.type === '系统消息') return false
  if (isRecalledOrRecovered(msg)) return false
  if (msg.type !== '普通文本') return false
  if (msg.contentData && msg.contentData.type !== 'text') return false
  const senderId = String(msg.senderId || '').trim()
  if (!senderId || senderId === 'system') return false
  // 聊天记录用 assistant 标记本人发言，只有明确选中当前账号时才纳入。
  if (msg.isSender || msg.from === 'assistant' || senderId === target.accountKey) {
    if (senderId !== target.accountKey || senderId !== target.targetSenderId) return false
  }
  const text = extractCleanMessageText(msg, senderId)
  if (!text) return false
  return true
}

export function extractCleanMessageText(msg: FormattedMessage, senderId?: string): string {
  const raw =
    msg.contentData && msg.contentData.type === 'text' ? msg.contentData.content : msg.content
  return stripGroupSenderPrefix(String(raw ?? ''), true, senderId || msg.senderId).trim()
}

/**
 * 分页只读扫描单个群聊时间窗内的合规纯文本消息。
 * 使用稳定消息键去重并受上限截断，避免整库载入或逐成员重扫。
 */
export async function scanEligibleGroupMessages(
  reader: GroupMemoryMessageReader,
  input: ScanEligibleMessagesInput
): Promise<ScanEligibleMessagesResult> {
  const cap = Math.min(
    Math.max(1, input.maxMessages ?? GROUP_MEMORY_MAX_EXTRACT_MESSAGES),
    GROUP_MEMORY_MAX_EXTRACT_MESSAGES
  )
  const seenKeys = new Set<string>()
  const collected: GroupMemorySourceMessage[] = []
  const participants = new Set<string>()
  const daySetBySender = new Map<string, Set<string>>()
  const coverageGaps: string[] = []
  let scannedMessages = 0
  let truncated = false

  // 向前多留 3 秒重叠页，避免同秒边界或迟到消息被漏掉。
  const sinceMs = Math.max(0, input.startMs - 3_000)

  for await (const page of reader.iterateConversationPages(input.conversationKey, {
    pageSize: 200,
    sinceMs
  })) {
    if (input.signal?.aborted) break
    if (page.failedStores.length > 0) {
      coverageGaps.push(`有 ${page.failedStores.length} 个消息分片读取失败，覆盖不完整`)
      continue
    }

    for (const msg of page.messages) {
      if (input.signal?.aborted) break
      scannedMessages += 1

      const createTimeSec = Number(msg.createTime ?? 0)
      if (!Number.isFinite(createTimeSec) || createTimeSec <= 0) continue
      const sentAtMs = Math.round(createTimeSec * 1000)
      if (sentAtMs < input.startMs || sentAtMs > input.endMs) continue

      if (!isEligiblePlainTextMessage(msg, input)) continue
      const senderId = String(msg.senderId || '').trim()
      if (input.excludedSenderIds?.has(senderId)) continue
      if (input.targetSenderId && senderId !== input.targetSenderId) continue

      const anchorMessageId = normalizeAnchorMessageId(msg.id, createTimeSec, msg.localId)
      if (!anchorMessageId) continue
      const dedupeKey = `${anchorMessageId}|${sentAtMs}|${senderId}`
      if (seenKeys.has(dedupeKey)) continue
      seenKeys.add(dedupeKey)

      const text = extractCleanMessageText(msg, senderId)
      if (!text) continue

      const dayKey = new Date(sentAtMs).toISOString().slice(0, 10)
      const senderDays = daySetBySender.get(senderId) ?? new Set<string>()
      senderDays.add(dayKey)
      daySetBySender.set(senderId, senderDays)

      if (collected.length >= cap) {
        truncated = true
        continue
      }

      participants.add(senderId)
      collected.push({
        anchorMessageId,
        localId: msg.localId,
        sentAtMs,
        senderId,
        senderName: String(msg.name || senderId).trim(),
        text,
        sourceFingerprint: computeMessageFingerprint(senderId, text),
        isSelf: senderId === input.accountKey
      })
    }
  }

  collected.sort(
    (left, right) =>
      left.sentAtMs - right.sentAtMs ||
      (left.localId ?? 0) - (right.localId ?? 0) ||
      left.anchorMessageId.localeCompare(right.anchorMessageId)
  )

  const activeDaysBySender = new Map<string, number>()
  for (const [senderId, days] of daySetBySender.entries()) {
    activeDaysBySender.set(senderId, days.size)
  }

  return {
    messages: collected,
    scannedMessages,
    truncated,
    participantIds: Array.from(participants),
    coverageGaps,
    activeDaysBySender
  }
}

/**
 * 面向提炼流程的无截断历史扫描：单成员少量消息走 Knowledge 窄窗点查核验，
 * 大跨度、本群与全群综合提炼统一走单遍流式分页读取并实时汇报真实扫描进度，杜绝 N+1 全库重扫。
 */
export async function scanAllMemberHistory(
  reader: GroupMemoryMessageReader,
  input: ScanFullHistoryInput
): Promise<ScanFullHistoryResult> {
  const seenKeys = new Set<string>()
  const collected: GroupMemorySourceMessage[] = []
  const participants = new Set<string>()
  const messageCountBySender = new Map<string, number>()
  const coverageGaps: string[] = []
  let groupTotalMessages = 0
  let scannedMessages = 0
  let usedIndex = false
  let usedStream = false
  let indexHighWaterMs = 0
  let highWaterMs = 0

  const sinceMsForCount = Math.max(0, input.startMs - 3_000)
  const estimatedTotal = reader.countConversationMessages
    ? await reader.countConversationMessages(input.conversationKey, sinceMsForCount).catch(() => null)
    : null
  if (typeof estimatedTotal === 'number' && estimatedTotal > 0) {
    groupTotalMessages = estimatedTotal
  }

  let lastProgressEmitMs = 0
  const reportProgress = (force = false): void => {
    if (!input.onProgress) return
    const now = Date.now()
    if (!force && now - lastProgressEmitMs < 200) return
    lastProgressEmitMs = now
    input.onProgress({
      scannedMessages,
      totalMessages: groupTotalMessages > 0 ? Math.max(groupTotalMessages, scannedMessages) : null,
      matchedMessages: collected.length
    })
  }

  // 单成员且索引可用时先探测首页：窄时间窗（<= 16 个）走索引点查，跨度分散或本群/全群提炼走顺序分页。
  if (reader.queryIndexedMemberMessagesPage && input.targetSenderId) {
    const firstPage = await reader
      .queryIndexedMemberMessagesPage({
        conversationKey: input.conversationKey,
        senderId: input.targetSenderId,
        startMs: input.startMs,
        endMs: input.endMs,
        limit: 600
      })
      .catch(() => null)

    if (
      firstPage &&
      firstPage.indexLatestAt !== null &&
      !firstPage.hasMore &&
      firstPage.messages.length <= 600
    ) {
      const narrowWindows = clusterNarrowTimestampWindows(
        firstPage.messages.map((m) => m.createTime)
      )
      if (narrowWindows.length <= 16) {
        usedIndex = true
        groupTotalMessages = Math.max(groupTotalMessages, firstPage.totalConversationMessages)
        indexHighWaterMs = Math.max(indexHighWaterMs, firstPage.indexLatestAt)
        scannedMessages += firstPage.messages.length

        const rawById = new Map<string, FormattedMessage>()
        let anyRawWindowLoaded = false
        for (const win of narrowWindows) {
          if (input.signal?.aborted) break
          const rawWindow = await reader
            .readMessagesInWindow(input.conversationKey, win.startSec, win.endSec)
            .catch(() => [] as FormattedMessage[])
          if (rawWindow.length > 0) anyRawWindowLoaded = true
          for (const raw of rawWindow) {
            const norm = normalizeAnchorMessageId(raw.id, raw.createTime, raw.localId)
            if (norm) rawById.set(norm, raw)
            if (raw.id) rawById.set(raw.id, raw)
          }
        }

        for (const row of firstPage.messages) {
          if (input.signal?.aborted) break
          const senderId = String(row.senderId || '').trim()
          if (!senderId || input.excludedSenderIds?.has(senderId)) continue
          if (input.allowedSenderIds && !input.allowedSenderIds.has(senderId)) continue
          if (input.targetSenderId && senderId !== input.targetSenderId) continue

          const anchorMessageId = normalizeAnchorMessageId(row.messageId)
          if (!anchorMessageId) continue

          const rawMatch =
            rawById.get(anchorMessageId) ||
            rawById.get(row.messageId) ||
            rawById.get(anchorMessageId.split(':').pop() || '')
          let verifiedText = stripGroupSenderPrefix(row.searchableText, true, senderId).trim()
          if (rawMatch) {
            if (!isEligiblePlainTextMessage(rawMatch, input)) continue
            if (String(rawMatch.senderId || '').trim() !== senderId) continue
            verifiedText = extractCleanMessageText(rawMatch, senderId)
          } else if (anyRawWindowLoaded) {
            continue
          }
          if (!verifiedText) continue

          const dedupeKey = `${anchorMessageId}|${row.createTime}|${senderId}`
          if (seenKeys.has(dedupeKey)) continue
          seenKeys.add(dedupeKey)

          participants.add(senderId)
          messageCountBySender.set(senderId, (messageCountBySender.get(senderId) ?? 0) + 1)
          highWaterMs = Math.max(highWaterMs, row.createTime)
          collected.push({
            anchorMessageId,
            sentAtMs: row.createTime,
            senderId,
            senderName: row.senderName || senderId,
            text: verifiedText,
            sourceFingerprint: computeMessageFingerprint(senderId, verifiedText),
            isSelf: senderId === input.accountKey
          })
        }
        reportProgress(true)
      }
    }
  }

  // 单遍顺序流式分页读取（全量或仅补齐索引未追平的尾部增量），每页让出事件循环并推送真实进度。
  const needStream = !usedIndex || indexHighWaterMs + 60_000 < input.endMs
  if (needStream && !input.signal?.aborted) {
    usedStream = true
    const streamSinceMs = usedIndex
      ? Math.max(input.startMs, indexHighWaterMs - 3_000)
      : Math.max(0, input.startMs - 3_000)
    let pageCounter = 0

    for await (const page of reader.iterateConversationPages(input.conversationKey, {
      pageSize: 800,
      sinceMs: streamSinceMs
    })) {
      if (input.signal?.aborted) break
      if (page.failedStores.length > 0) {
        coverageGaps.push(`有 ${page.failedStores.length} 个消息分片读取失败，覆盖不完整`)
        continue
      }
      let rawInWindowCount = 0
      for (const msg of page.messages) {
        if (input.signal?.aborted) break
        scannedMessages += 1
        const createTimeSec = Number(msg.createTime ?? 0)
        if (!Number.isFinite(createTimeSec) || createTimeSec <= 0) continue
        const sentAtMs = Math.round(createTimeSec * 1000)
        if (sentAtMs < input.startMs || sentAtMs > input.endMs) continue
        rawInWindowCount += 1
        highWaterMs = Math.max(highWaterMs, sentAtMs)

        if (!isEligiblePlainTextMessage(msg, input)) continue
        const senderId = String(msg.senderId || '').trim()
        messageCountBySender.set(senderId, (messageCountBySender.get(senderId) ?? 0) + 1)
        participants.add(senderId)

        if (input.excludedSenderIds?.has(senderId)) continue
        if (input.allowedSenderIds && !input.allowedSenderIds.has(senderId)) continue
        if (input.targetSenderId && senderId !== input.targetSenderId) continue

        const anchorMessageId = normalizeAnchorMessageId(msg.id, createTimeSec, msg.localId)
        if (!anchorMessageId) continue
        const dedupeKey = `${anchorMessageId}|${sentAtMs}|${senderId}`
        if (seenKeys.has(dedupeKey)) continue
        seenKeys.add(dedupeKey)

        const text = extractCleanMessageText(msg, senderId)
        if (!text) continue

        collected.push({
          anchorMessageId,
          localId: msg.localId,
          sentAtMs,
          senderId,
          senderName: String(msg.name || senderId).trim(),
          text,
          sourceFingerprint: computeMessageFingerprint(senderId, text),
          isSelf: senderId === input.accountKey
        })
      }

      if (!usedIndex && estimatedTotal === null) {
        groupTotalMessages += rawInWindowCount
      }
      reportProgress(false)
      pageCounter += 1
      if (pageCounter % 2 === 0) {
        await yieldEventLoop()
      }
    }
  }

  collected.sort(
    (left, right) =>
      left.sentAtMs - right.sentAtMs ||
      (left.localId ?? 0) - (right.localId ?? 0) ||
      left.anchorMessageId.localeCompare(right.anchorMessageId)
  )
  reportProgress(true)

  const sourcePath: ScanFullHistoryResult['sourcePath'] =
    usedIndex && usedStream ? 'hybrid' : usedIndex ? 'knowledge_index' : 'stream_fallback'

  return {
    messages: collected,
    groupTotalMessages: Math.max(groupTotalMessages, scannedMessages, collected.length),
    scannedMessages,
    participantIds: Array.from(participants),
    messageCountBySender,
    coverageGaps,
    sourcePath,
    highWaterMs
  }
}

/**
 * 展开证据时按精确消息 ID、发言人与内容指纹向只读源重取原文。
 * 未命中、被撤回或指纹变化时诚实返回 unavailable，绝不编造引文。
 */
export async function verifyAndResolveEvidence(input: {
  reader: GroupMemoryMessageReader
  conversationKey: string
  evidence: GroupMemoryEvidence[]
  buildMessageRef: (conversationKey: string, anchorMessageId: string) => string
}): Promise<GroupMemoryResolvedEvidenceItem[]> {
  const results: GroupMemoryResolvedEvidenceItem[] = []
  for (const ev of input.evidence) {
    const anchorSec = Math.floor(ev.sentAtMs / 1000)
    const startSec = Math.max(0, anchorSec - 120)
    const endSec = anchorSec + 120
    try {
      const candidates = await input.reader.readMessagesInWindow(
        input.conversationKey,
        startSec,
        endSec
      )
      const targetNorm = normalizeAnchorMessageId(ev.anchorMessageId)
      const matched = candidates.find((msg) => {
        const msgId = normalizeAnchorMessageId(msg.id, msg.createTime, msg.localId)
        return msgId === targetNorm || msgId.endsWith(`:${targetNorm}`) || targetNorm.endsWith(`:${msgId}`)
      })
      if (!matched) {
        results.push({
          evidence: ev,
          status: 'unavailable',
          reason: '原消息未找到或已被清理'
        })
        continue
      }
      if (isRecalledOrRecovered(matched)) {
        results.push({
          evidence: ev,
          status: 'unavailable',
          reason: '原消息已撤回，原文暂不可用'
        })
        continue
      }
      const senderId = String(matched.senderId || '').trim()
      if (senderId !== ev.senderId) {
        results.push({
          evidence: ev,
          status: 'unavailable',
          reason: '发言人核验不一致，原文暂不可用'
        })
        continue
      }
      const text = extractCleanMessageText(matched, senderId)
      const actualFingerprint = computeMessageFingerprint(senderId, text)
      if (!text || actualFingerprint !== ev.sourceFingerprint) {
        results.push({
          evidence: ev,
          status: 'unavailable',
          reason: '原消息内容已变化，原文暂不可用'
        })
        continue
      }
      results.push({
        evidence: ev,
        status: 'verified',
        senderName: matched.name || senderId,
        text,
        messageRef: input.buildMessageRef(input.conversationKey, ev.anchorMessageId)
      })
    } catch {
      results.push({
        evidence: ev,
        status: 'unavailable',
        reason: '读取原消息失败，可稍后重试'
      })
    }
  }
  return results
}
