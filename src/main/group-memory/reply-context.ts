import {
  GROUP_MEMORY_REPLY_MAX_CHARS,
  GROUP_MEMORY_REPLY_MAX_GROUP_FACTS,
  GROUP_MEMORY_REPLY_MAX_MEMBER_PREFS,
  isEntryExpired,
  isEntryReviewStale,
  normalizeMemoryText,
  type GroupMemoryEntry,
  type GroupMemoryKind,
  type GroupMemoryReplyContextItem,
  type GroupMemoryReplyContextRequest,
  type GroupMemoryReplyContextResult
} from '../../shared/group-memory'
import type { GroupMemoryStore } from './store'

export interface BuildReplyContextOptions {
  store: GroupMemoryStore
  /** 当前群有效成员集合；离群成员的个人档案停止参与回复。 */
  currentMemberIds?: ReadonlySet<string>
  /** 可选原文可用性校验器；返回 false 时跳过该条目。 */
  verifyEntryEvidence?: (entry: GroupMemoryEntry) => Promise<boolean>
}

interface ScoredCandidate {
  entry: GroupMemoryEntry
  score: number
}

const TIME_QUESTION_PATTERN = /(?:几点|什么时候|哪天|周[一二三四五六日天]|星期[一二三四五六日天]|时间|安排|计划|截止|发包|开测|集合|出发|路线)/
const TROUBLESHOOT_PATTERN = /(?:先看|排查|复现|步骤|日志|bug|报错|测|测试|发我|环境|版本|怎么看|做什么)/
const GLOSSARY_PATTERN = /(?:什么意思|指什么|啥意思|是指|黑话|梗|词典|「[^」]+」|“[^”]+”)/

/**
 * 共享只读回复上下文构建服务：先按主进程边界严格过滤，再按问题相关性排序与裁剪。
 * 供桌面回复预演与未来扩展/Agent/日报统一调用，不依赖向量库也不额外调模型。
 */
export async function buildReplyContext(
  request: GroupMemoryReplyContextRequest,
  options: BuildReplyContextOptions
): Promise<GroupMemoryReplyContextResult> {
  const nowMs = request.nowMs ?? Date.now()
  const ignoredSet = new Set(request.ignoredEntryIds ?? [])
  const excludedReasons: Record<string, number> = {}
  const bumpExcluded = (reason: string): void => {
    excludedReasons[reason] = (excludedReasons[reason] ?? 0) + 1
  }

  const groupSettings = options.store.getEffectiveSettings(
    request.accountKey,
    request.conversationKey
  )
  const settingsVersion = groupSettings.settingsVersion

  if (!groupSettings.canUseInReply) {
    bumpExcluded('group_disabled')
    return {
      accountKey: request.accountKey,
      conversationKey: request.conversationKey,
      senderId: request.senderId,
      settingsVersion,
      facts: [],
      preferences: [],
      totalChars: 0,
      excludedReasons
    }
  }

  const enabledGroupKinds = new Set<GroupMemoryKind>(
    groupSettings.groupModules.filter((m) => m.enabled).map((m) => m.kind)
  )

  const groupEntries = options.store.listEntries(
    {
      accountKey: request.accountKey,
      conversationKey: request.conversationKey,
      subject: { type: 'group' }
    },
    { nowMs, staleReviewDays: groupSettings.staleReviewDays }
  )

  let memberEntries: GroupMemoryEntry[] = []
  let enabledMemberKinds = new Set<GroupMemoryKind>()
  let memberCanReply = false
  if (request.senderId) {
    const isActiveMember =
      !options.currentMemberIds || options.currentMemberIds.has(request.senderId)
    if (!isActiveMember) {
      bumpExcluded('former_member')
    } else {
      const memberSettings = options.store.getEffectiveSettings(
        request.accountKey,
        request.conversationKey,
        request.senderId
      )
      memberCanReply = memberSettings.canUseInReply
      if (!memberCanReply) {
        bumpExcluded('member_disabled')
      } else {
        enabledMemberKinds = new Set<GroupMemoryKind>(
          memberSettings.memberModules.filter((m) => m.enabled).map((m) => m.kind)
        )
        memberEntries = options.store.listEntries(
          {
            accountKey: request.accountKey,
            conversationKey: request.conversationKey,
            subject: { type: 'member', senderId: request.senderId }
          },
          { nowMs, staleReviewDays: memberSettings.staleReviewDays }
        )
      }
    }
  }

  const questionNorm = normalizeMemoryText(request.question)
  const questionTokens = extractQueryTokens(questionNorm)
  const quotedTerms = extractQuotedTerms(request.question)

  const filterEntry = async (
    entry: GroupMemoryEntry,
    allowedKinds: Set<GroupMemoryKind>,
    staleReviewDays: number
  ): Promise<boolean> => {
    if (ignoredSet.has(entry.id)) {
      bumpExcluded('temporarily_omitted')
      return false
    }
    if (entry.kind === 'private_note') {
      bumpExcluded('private_note')
      return false
    }
    if (!allowedKinds.has(entry.kind)) {
      bumpExcluded('kind_disabled')
      return false
    }
    if (!entry.allowReply) {
      bumpExcluded('not_authorized')
      return false
    }
    if (entry.review !== 'confirmed') {
      bumpExcluded(`review_${entry.review}`)
      return false
    }
    if (isEntryExpired(entry, nowMs)) {
      bumpExcluded('expired')
      return false
    }
    if (entry.needsExpiryDate && !entry.expiresAtMs) {
      bumpExcluded('missing_expiry_date')
      return false
    }
    if (isEntryReviewStale(entry, nowMs, staleReviewDays)) {
      bumpExcluded('stale_review')
      return false
    }
    if (entry.evidence.length === 0) {
      bumpExcluded('missing_evidence')
      return false
    }
    if (options.verifyEntryEvidence) {
      const ok = await options.verifyEntryEvidence(entry)
      if (!ok) {
        bumpExcluded('evidence_unavailable')
        return false
      }
    }
    return true
  }

  const scoredFacts: ScoredCandidate[] = []
  for (const entry of groupEntries) {
    if (!(await filterEntry(entry, enabledGroupKinds, groupSettings.staleReviewDays))) continue
    const score = scoreRelevance(entry, questionNorm, questionTokens, quotedTerms, nowMs)
    if (score > 0) scoredFacts.push({ entry, score })
  }

  const scoredPrefs: ScoredCandidate[] = []
  if (memberCanReply) {
    const memberStaleDays = options.store.getEffectiveSettings(
      request.accountKey,
      request.conversationKey,
      request.senderId
    ).staleReviewDays
    for (const entry of memberEntries) {
      if (!(await filterEntry(entry, enabledMemberKinds, memberStaleDays))) continue
      const score = scoreRelevance(entry, questionNorm, questionTokens, quotedTerms, nowMs)
      if (score > 0) scoredPrefs.push({ entry, score })
    }
  }

  scoredFacts.sort((a, b) => b.score - a.score || (b.entry.lastEvidenceAtMs ?? 0) - (a.entry.lastEvidenceAtMs ?? 0))
  scoredPrefs.sort((a, b) => b.score - a.score || (b.entry.lastEvidenceAtMs ?? 0) - (a.entry.lastEvidenceAtMs ?? 0))

  const facts: GroupMemoryReplyContextItem[] = []
  const preferences: GroupMemoryReplyContextItem[] = []
  const seenSummaries = new Set<string>()
  let totalChars = 0

  for (const candidate of scoredFacts) {
    if (facts.length >= GROUP_MEMORY_REPLY_MAX_GROUP_FACTS) break
    const norm = normalizeMemoryText(candidate.entry.summary)
    if (seenSummaries.has(norm)) continue
    if (totalChars + candidate.entry.summary.length > GROUP_MEMORY_REPLY_MAX_CHARS) continue
    seenSummaries.add(norm)
    totalChars += candidate.entry.summary.length
    facts.push({
      refKey: `g${facts.length + 1}`,
      entryId: candidate.entry.id,
      subjectType: 'group',
      kind: candidate.entry.kind,
      summary: candidate.entry.summary,
      anchorMessageId: candidate.entry.evidence[0]?.anchorMessageId,
      sentAtMs: candidate.entry.evidence[0]?.sentAtMs,
      score: candidate.score
    })
  }

  for (const candidate of scoredPrefs) {
    if (preferences.length >= GROUP_MEMORY_REPLY_MAX_MEMBER_PREFS) break
    const norm = normalizeMemoryText(candidate.entry.summary)
    if (seenSummaries.has(norm)) continue
    if (totalChars + candidate.entry.summary.length > GROUP_MEMORY_REPLY_MAX_CHARS) continue
    seenSummaries.add(norm)
    totalChars += candidate.entry.summary.length
    preferences.push({
      refKey: `p${preferences.length + 1}`,
      entryId: candidate.entry.id,
      subjectType: 'member',
      kind: candidate.entry.kind,
      summary: candidate.entry.summary,
      anchorMessageId: candidate.entry.evidence[0]?.anchorMessageId,
      sentAtMs: candidate.entry.evidence[0]?.sentAtMs,
      score: candidate.score
    })
  }

  return {
    accountKey: request.accountKey,
    conversationKey: request.conversationKey,
    senderId: request.senderId,
    settingsVersion,
    facts,
    preferences,
    totalChars,
    excludedReasons
  }
}

function extractQuotedTerms(text: string): string[] {
  const terms: string[] = []
  const regex = /[「“"']([^」”"']{1,16})[」”"']/g
  for (const match of text.matchAll(regex)) {
    const term = normalizeMemoryText(match[1])
    if (term) terms.push(term)
  }
  return terms
}

function extractQueryTokens(normalizedQuestion: string): string[] {
  const stopWords = new Set([
    '什么', '怎么', '怎样', '可以', '一下', '这个', '那个', '我们', '你们',
    '他们', '这边', '那边', '来着', '吗', '呢', '吧', '啊', '的', '了', '是'
  ])
  const tokens = new Set<string>()

  // 英文/数字词组
  for (const match of normalizedQuestion.matchAll(/[a-z0-9]{2,}/g)) {
    tokens.add(match[0])
  }

  // 中文连续段提取双字词与关键领域词
  const cjkSegments = normalizedQuestion.match(/[\u4e00-\u9fa5]{2,}/g) ?? []
  for (const seg of cjkSegments) {
    if (seg.length <= 4 && !stopWords.has(seg)) tokens.add(seg)
    for (let i = 0; i < seg.length - 1; i += 1) {
      const bi = seg.slice(i, i + 2)
      if (!stopWords.has(bi)) tokens.add(bi)
    }
  }
  return Array.from(tokens)
}

function scoreRelevance(
  entry: GroupMemoryEntry,
  questionNorm: string,
  questionTokens: string[],
  quotedTerms: string[],
  nowMs: number
): number {
  if (!questionNorm) return 0
  const summaryNorm = normalizeMemoryText(entry.summary)
  const entryQuoted = extractQuotedTerms(entry.summary)
  let baseRelevance = 0

  // 1) 群梗词典必须有显式词条命中或明确问术语，防止无关问题被群梗干扰。
  if (entry.kind === 'glossary') {
    const glossaryHit =
      entryQuoted.some((term) => questionNorm.includes(term)) ||
      quotedTerms.some((term) => summaryNorm.includes(term))
    if (!glossaryHit) return 0
    baseRelevance += 8
    if (GLOSSARY_PATTERN.test(questionNorm)) baseRelevance += 3
  } else {
    // 2) 主题词重叠
    let lexicalHits = 0
    for (const token of questionTokens) {
      if (summaryNorm.includes(token)) lexicalHits += 1
    }
    baseRelevance += Math.min(lexicalHits, 5) * 2

    // 3) 意图匹配（时间/安排 vs 沟通/排查）
    if (
      (entry.kind === 'group_rule' || entry.kind === 'commitment') &&
      TIME_QUESTION_PATTERN.test(questionNorm) &&
      TIME_QUESTION_PATTERN.test(summaryNorm)
    ) {
      baseRelevance += 4
    }
    if (
      entry.kind === 'communication' &&
      TROUBLESHOOT_PATTERN.test(questionNorm) &&
      (TROUBLESHOOT_PATTERN.test(summaryNorm) || /(?:步骤|日志|录屏|先|方式|路线)/.test(summaryNorm))
    ) {
      baseRelevance += 4
    }
    if (
      entry.kind === 'collaboration' &&
      /(?:谁负责|怎么安排|分工|清单|公告|帮忙|协助)/.test(questionNorm)
    ) {
      baseRelevance += 3
    }
  }

  // 无相关性直接淘汰：置顶不能绕过相关性。
  if (baseRelevance <= 0) return 0

  let bonus = 0
  if (entry.pinned) bonus += 1.5
  if (entry.locked) bonus += 0.5
  const ageDays = Math.max(0, (nowMs - (entry.lastEvidenceAtMs ?? entry.updatedAtMs)) / 86_400_000)
  if (ageDays <= 7) bonus += 1
  else if (ageDays <= 30) bonus += 0.5

  return baseRelevance + bonus
}
