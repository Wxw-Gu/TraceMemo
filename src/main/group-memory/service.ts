import {
  memoryPermissions,
  readPermission,
  cleanAliases,
  type MemoryRead,
  type ProfileAction,
  type ProfileResult,
  type MemoryProfile
} from '../../shared/memory-profile'
import { slangPattern } from '../../shared/memory-atlas'
import { profilePlan, organize, reassess, safeFact } from './profile'
import path from 'node:path'
import {
  buildSubjectKey,
  formatEstimatedCostLabel,
  isEntryExpired,
  inferModelContextWindow,
  type GroupMemoryBackgroundTask,
  type GroupMemoryClearScope,
  type GroupMemoryConflictResolution,
  type GroupMemoryDataChangedEvent,
  type GroupMemoryDataDestination,
  type GroupMemoryEntry,
  type GroupMemoryExtractPreflight,
  type GroupMemoryExtractProgress,
  type GroupMemoryExtractRequest,
  type GroupMemoryExtractResult,
  type GroupMemoryKind,
  type GroupMemoryMemberSummary,
  type GroupMemoryOverview,
  type GroupMemoryPreflightProgress,
  type GroupMemoryPreviewRequest,
  type GroupMemoryPreviewResult,
  type GroupMemoryProviderSelection,
  type GroupMemoryReplyContextResult,
  type GroupMemoryResolvedEvidenceItem,
  type GroupMemoryScope,
  type GroupMemorySettingsPatch,
  type GroupMemorySettingsSnapshot,
  type GroupMemorySubject,
  type GroupMemorySubjectDetail,
  type GroupMemoryTag,
  type GroupMemoryTaskNotification
} from '../../shared/group-memory'
import type { AIProviderService } from '../services/ai-provider-service'
import * as chat from '../services/chat-service'
import type { GroupStatsService } from '../services/group-stats-service'
import type { KnowledgeSearchService } from '../knowledge/knowledge-search-service'
import { GroupMemoryExtractor, type GroupMemoryAIAdapter } from './extractor'
import { type AccountIdentityResolver, GroupMemoryIdentityGuard } from './identity'
import {
  type GroupMemberDirectoryEntry,
  type GroupMemoryMessageReader,
  verifyAndResolveEvidence
} from './message-source'
import { GroupMemoryPreviewService } from './preview'
import { GroupMemoryStore } from './store'
import { GroupMemoryTaskManager } from './task-manager'

export interface GroupMemoryServiceDeps {
  store: GroupMemoryStore
  identity: GroupMemoryIdentityGuard
  reader: GroupMemoryMessageReader
  ai: GroupMemoryAIAdapter
  now?: () => number
  onExtractProgress?: (progress: GroupMemoryExtractProgress) => void
  onPreflightProgress?: (progress: GroupMemoryPreflightProgress) => void
  onTaskUpdated?: (task: GroupMemoryBackgroundTask) => void
  onDataChanged?: (event: GroupMemoryDataChangedEvent) => void
  onTaskNotification?: (notification: GroupMemoryTaskNotification) => void
}

export class GroupMemoryService {
  readonly store: GroupMemoryStore
  readonly identity: GroupMemoryIdentityGuard
  readonly reader: GroupMemoryMessageReader
  readonly extractor: GroupMemoryExtractor
  readonly taskManager: GroupMemoryTaskManager
  readonly preview: GroupMemoryPreviewService
  private readonly ai: GroupMemoryAIAdapter
  private readonly organizing = new Set<string>()
  private readonly nowFn: () => number
  private readonly onDataChangedFn?: (event: GroupMemoryDataChangedEvent) => void
  // 只增不减的本进程轻量显示名缓存，供同步任务列表回填历史占位名。
  private readonly memberNameCache = new Map<string, GroupMemberDirectoryEntry>()

  constructor(deps: GroupMemoryServiceDeps) {
    this.ai = deps.ai
    this.store = deps.store
    this.identity = deps.identity
    this.reader = deps.reader
    this.nowFn = deps.now ?? (() => Date.now())
    this.onDataChangedFn = deps.onDataChanged

    let tmRef: GroupMemoryTaskManager | null = null
    this.extractor = new GroupMemoryExtractor({
      store: deps.store,
      identity: deps.identity,
      reader: deps.reader,
      ai: deps.ai,
      now: this.nowFn,
      onProgress: (progress) => {
        tmRef?.handleExtractorProgress(progress)
        deps.onExtractProgress?.(progress)
      },
      onPreflightProgress: deps.onPreflightProgress,
      onDataChanged: deps.onDataChanged
    })
    this.taskManager = new GroupMemoryTaskManager({
      store: deps.store,
      identity: deps.identity,
      extractor: this.extractor,
      now: this.nowFn,
      onTaskUpdated: deps.onTaskUpdated,
      onNotification: deps.onTaskNotification
    })
    tmRef = this.taskManager
    this.preview = new GroupMemoryPreviewService({
      store: deps.store,
      identity: deps.identity,
      reader: deps.reader,
      ai: deps.ai,
      now: this.nowFn
    })
  }

  onAccountChanged(nextAccountKey?: string | null): void {
    const prev = this.identity.getCurrentContext()?.accountKey ?? null
    this.taskManager.onAccountChanged(prev)
    this.extractor.cancelAll()
    this.memberNameCache.clear()
    this.identity.onAccountChanged(nextAccountKey)
  }

  private cacheMemberEntry(conversationKey: string, entry: GroupMemberDirectoryEntry): void {
    if (!entry.senderId || !entry.displayName || entry.displayName === '群成员') return
    this.memberNameCache.set(`${conversationKey}::${entry.senderId}`, entry)
  }

  private getCachedMemberEntry(
    conversationKey: string,
    senderId: string
  ): GroupMemberDirectoryEntry | undefined {
    return this.memberNameCache.get(`${conversationKey}::${senderId}`)
  }

  close(): void {
    this.taskManager.shutdown()
    this.extractor.cancelAll()
    this.store.close()
  }

  private requireAccountKey(): string {
    const ctx = this.identity.getCurrentContext()
    if (!ctx) throw new Error('尚未连接微信账号，无法读写群记忆')
    return ctx.accountKey
  }

  async profileAction(req: ProfileAction): Promise<ProfileResult> {
    const accountKey = this.requireAccountKey()
    const { conversationKey, subject, action } = req
    this.identity.assertStandardGroupConversation(conversationKey)
    const scope = { accountKey, conversationKey, subject }
    const key = buildSubjectKey(subject).subjectId
    const generation = this.identity.getGeneration()
    if (action === 'search')
      return {
        matches: this.store.searchMembers(
          accountKey,
          conversationKey,
          String(req.text || '').slice(0, 100)
        )
      }
    if (action === 'grant' || action === 'grants') {
      if (
        action === 'grant' &&
        (!req.extensionId || !req.permission || !memoryPermissions.includes(req.permission))
      )
        throw new Error('无效授权')
      return {
        grants: this.store.access(
          accountKey,
          conversationKey,
          action === 'grant'
            ? { id: req.extensionId!, permission: req.permission!, enabled: req.enabled === true }
            : undefined
        )
      }
    }
    const now = this.nowFn()
    const stored = this.store.profiles(accountKey, conversationKey).get(key)
    if (action === 'manual' || action === 'favorite') {
      const data: MemoryProfile = stored ?? {
        impression: '',
        sources: [],
        tags: [],
        cards: [],
        updatedAt: now
      }
      if (action === 'manual') data.manual = cleanAliases(String(req.text ?? '')).slice(0, 50)
      else data.favorite = req.enabled === true
      this.store.saveProfile(scope, { ...data, updatedAt: now })
      return {}
    }
    const settings = this.store.getEffectiveSettings(
      accountKey,
      conversationKey,
      subject.type === 'member' ? key : undefined
    )
    const entries = this.store.listEntries(scope, {
      nowMs: now,
      staleReviewDays: settings.staleReviewDays
    })
    const plan = profilePlan(
      entries,
      scope,
      now,
      stored,
      settings.atlas,
      this.store.listTags(scope),
      this.store
    )
    const dest = this.ai.describeDestination(settings.extractProvider)
    const digest = JSON.stringify([
      plan.digest,
      dest.providerId,
      dest.modelId,
      dest.willSendExternal,
      conversationKey,
      key,
      accountKey,
      generation
    ])
    const cost = formatEstimatedCostLabel({
      inputTokens: Math.max(0, plan.tokens - plan.outputTokens),
      outputTokens: plan.outputTokens,
      destination: dest
    })
    const info = {
      cost,
      count: entries.length,
      clusters: plan.clusters,
      labels: plan.labels.length,
      tokens: plan.tokens,
      calls: plan.calls,
      digest,
      destination: dest.configured
        ? [dest.providerName, dest.modelName, dest.willSendExternal ? '外部模型' : '本地模型'].join(
            ' · '
          )
        : '请先配置模型'
    }
    if (action === 'estimate') return info
    if (action !== 'organize' || digest !== req.digest)
      throw new Error('内容或模型已变化，请重新查看预计用量')
    if (this.organizing.has(digest)) throw new Error('正在整理，请稍候')
    this.organizing.add(digest)
    try {
      if (!plan.calls) this.store.saveProfile(scope, plan.profile)
      else {
        if (!dest.configured) throw new Error('请先在设置中选择模型')
        await organize(
          this.store,
          this.ai,
          scope,
          now,
          () => this.identity.getCurrentContext()?.generation === generation,
          plan.digest,
          undefined,
          this.extractor.quoteVerifier(accountKey, conversationKey)
        )
      }
    } finally {
      this.organizing.delete(digest)
    }
    return info
  }

  revokeExtension(id: string): void {
    this.store.revokeExtension(id)
  }

  readMemory(extension: string, account: string, conversationKey: string, req: MemoryRead) {
    const permission = readPermission(req.method)
    if (
      !account ||
      this.requireAccountKey() !== account ||
      this.identity.assertStandardGroupConversation(conversationKey) !== req.conversationId ||
      !this.store.access(account, conversationKey).includes(extension + '/' + permission)
    )
      throw new Error('未授权读取该群记忆')
    const now = this.nowFn()
    const read = (subject: GroupMemorySubject) => {
      const settings = this.store.getEffectiveSettings(
        account,
        conversationKey,
        subject.type === 'member' ? subject.senderId : undefined
      )
      const scope = { accountKey: account, conversationKey, subject }
      if (!settings.enabled || settings.forbidReplyReference || settings.excludeFromAnalysis)
        return []
      return this.store
        .listEntries(scope, { nowMs: now, staleReviewDays: settings.staleReviewDays })
        .filter(
          (e) =>
            e.review === 'confirmed' &&
            !e.localOnly &&
            !slangPattern.test(e.summary + (e.suggestedTag ?? '')) &&
            e.kind !== 'private_note' &&
            e.origin === 'extract' &&
            !e.isProposal &&
            !e.needsExpiryDate &&
            !e.conflictWithId &&
            !isEntryExpired(e, now) &&
            safeFact(e.summary) &&
            (!e.suggestedTag || safeFact(e.suggestedTag)) &&
            e.evidence.length &&
            (subject.type === 'group' || e.evidence.every((ev) => ev.senderId === subject.senderId))
        )
    }
    const sender = String(req.senderId || '').trim()
    if (permission === 'memory.member.read' && !sender) throw new Error('缺少成员标识')
    const member = { type: 'member' as const, senderId: sender }
    const group = { type: 'group' as const }
    if (req.method === 'getRelevantContext') {
      const query = String(req.text ?? '')
        .slice(0, 500)
        .toLowerCase()
      const words = new Set(query.match(/[a-z0-9]{2,}|[\u4e00-\u9fff](?=[\u4e00-\u9fff])/g) ?? [])
      const related = (e: GroupMemoryEntry) =>
        [...words].some((w) => w.length > 1 && e.summary.toLowerCase().includes(w)) ||
        [...query].some(
          (_, i) =>
            i + 1 < query.length &&
            /[\u4e00-\u9fff]{2}/.test(query.slice(i, i + 2)) &&
            e.summary.includes(query.slice(i, i + 2))
        )
      const grants = this.store.access(account, conversationKey)
      const facts =
        req.allowed?.includes('memory.group.read') &&
        grants.includes(extension + '/memory.group.read')
          ? read(group)
          : []
      const prefs =
        sender &&
        req.allowed?.includes('memory.member.read') &&
        grants.includes(extension + '/memory.member.read')
          ? read(member)
          : []
      return {
        facts: facts
          .filter(related)
          .slice(0, 3)
          .map((e) => e.summary.slice(0, 120)),
        preferences: prefs
          .filter(related)
          .slice(0, 2)
          .map((e) => e.summary.slice(0, 120))
      }
    }
    const subject = permission === 'memory.member.read' ? member : group
    const entries = read(subject)
    if (req.method.endsWith('Memories'))
      return entries
        .slice(0, 30)
        .map((e) => ({ kind: e.kind, summary: e.summary, updatedAt: e.updatedAtMs }))
    const { profile } = profilePlan(entries, { accountKey: account, conversationKey, subject }, now)
    return {
      impression: profile.impression,
      tags: profile.tags,
      interests: profile.cards.filter((c) => c.section === '兴趣爱好').map((c) => c.text),
      recentEvents: profile.cards
        .filter((c) => ['最近动态', '群内大事件'].includes(c.section))
        .map((c) => c.text),
      updatedAt: profile.updatedAt
    }
  }

  async getOverview(conversationKey: string): Promise<GroupMemoryOverview> {
    const accountKey = this.requireAccountKey()
    this.identity.assertStandardGroupConversation(conversationKey)

    const nowMs = this.nowFn()
    const settings = this.store.getSettingsSnapshot(accountKey, conversationKey)
    const statsStartMs = nowMs - 30 * 86_400_000

    const [currentMembers, stats] = await Promise.all([
      this.reader.getCurrentMembers(conversationKey).catch(() => []),
      this.reader.getMemberStats(conversationKey, statsStartMs, nowMs).catch(() => null)
    ])

    const statsMap = new Map<string, number>()
    for (const active of stats?.activeMembers ?? []) {
      statsMap.set(active.senderId, active.messageCount)
    }

    const entryCounts = this.store.listMemberEntryCounts(
      accountKey,
      conversationKey,
      nowMs,
      settings.effective.staleReviewDays
    )
    const tagMap = this.store.listAllMemberTags(accountKey, conversationKey)
    const archivedIds = this.store.listKnownArchiveMemberIds(accountKey, conversationKey)
    const recentTasks = this.store.listBackgroundTasks(accountKey, conversationKey)
    const taskNameHints = new Map<string, string>()
    for (const t of recentTasks) {
      if (t.subject.type === 'member' && t.subject.senderId) {
        if (t.targetDisplayName && t.targetDisplayName !== '群成员') {
          taskNameHints.set(t.subject.senderId, t.targetDisplayName)
        } else {
          taskNameHints.set(t.subject.senderId, '')
        }
      }
    }

    const hasAuthoritativeRoster = currentMembers.length > 0
    const directoryBySender = new Map<
      string,
      GroupMemberDirectoryEntry & { inCurrentRoster: boolean }
    >()
    for (const member of currentMembers) {
      this.cacheMemberEntry(conversationKey, member)
      directoryBySender.set(member.senderId, {
        ...member,
        inCurrentRoster: true
      })
    }

    // 当群名录返回为空时，用统计索引中的发言成员补齐列表；当群名录非空时，不在名录内的人视为已离群。
    for (const active of stats?.activeMembers ?? []) {
      if (!active.senderId || directoryBySender.has(active.senderId)) continue
      const resolvedName = active.groupNickname || active.displayName || active.senderId
      const entry: GroupMemberDirectoryEntry = {
        senderId: active.senderId,
        displayName: resolvedName,
        groupNickname: active.groupNickname || '',
        avatar: ''
      }
      this.cacheMemberEntry(conversationKey, entry)
      if (!hasAuthoritativeRoster) {
        directoryBySender.set(active.senderId, {
          ...entry,
          inCurrentRoster: true
        })
      }
    }
    for (const silent of stats?.silentMembers ?? []) {
      if (!silent.senderId || directoryBySender.has(silent.senderId)) continue
      const entry: GroupMemberDirectoryEntry = {
        senderId: silent.senderId,
        displayName: silent.groupNickname || silent.displayName || silent.senderId,
        groupNickname: silent.groupNickname || '',
        avatar: ''
      }
      this.cacheMemberEntry(conversationKey, entry)
      if (!hasAuthoritativeRoster) {
        directoryBySender.set(silent.senderId, {
          ...entry,
          inCurrentRoster: true
        })
      }
    }

    const extraSenderIds = new Set<string>([...archivedIds, ...taskNameHints.keys()])
    const missingProfileIds = Array.from(extraSenderIds).filter(
      (sid) => !directoryBySender.has(sid) && !this.getCachedMemberEntry(conversationKey, sid)
    )
    if (missingProfileIds.length > 0 && this.reader.resolveMemberProfiles) {
      const resolved = await this.reader
        .resolveMemberProfiles(conversationKey, missingProfileIds)
        .catch(() => [])
      for (const item of resolved) {
        this.cacheMemberEntry(conversationKey, item)
        if (!hasAuthoritativeRoster) {
          directoryBySender.set(item.senderId, {
            ...item,
            inCurrentRoster: true
          })
        }
      }
    }

    const members: GroupMemoryMemberSummary[] = []
    const preferences = new Map<string, GroupMemorySettingsPatch['atlas']>()

    for (const item of directoryBySender.values()) {
      const counts = entryCounts.get(item.senderId) ?? { total: 0, pending: 0 }
      const isFormer = hasAuthoritativeRoster && !item.inCurrentRoster
      const memberSettings = this.store.getEffectiveSettings(
        accountKey,
        conversationKey,
        item.senderId
      )
      preferences.set(item.senderId, memberSettings.atlas)
      members.push({
        senderId: item.senderId,
        displayName: item.displayName,
        groupNickname: item.groupNickname,
        avatar: item.avatar,
        messageCount: stats ? (statsMap.get(item.senderId) ?? 0) : null,
        activeDays: null,
        statsFreshness: stats?.freshness ?? 'unknown',
        entryCount: counts.total,
        pendingCount: counts.pending,
        tags: tagMap.get(item.senderId) ?? [],
        isFormerMember: isFormer,
        excludeFromAnalysis: isFormer ? true : memberSettings.excludeFromAnalysis,
        forbidReplyReference: isFormer ? true : memberSettings.forbidReplyReference
      })
    }

    // 已离群但仍有本机档案或任务的成员保留供查看与清理，绝不按同名新成员继承。
    for (const sid of extraSenderIds) {
      if (directoryBySender.has(sid)) continue
      const cached = this.getCachedMemberEntry(conversationKey, sid)
      const hint = taskNameHints.get(sid)
      const counts = entryCounts.get(sid) ?? { total: 0, pending: 0 }
      const isFormer = hasAuthoritativeRoster
      const memberSettings = this.store.getEffectiveSettings(accountKey, conversationKey, sid)
      preferences.set(sid, memberSettings.atlas)
      members.push({
        senderId: sid,
        displayName: isFormer
          ? `已离群成员 (${sid.slice(0, 8)})`
          : cached?.displayName || hint || `群成员 (${sid.slice(0, 8)})`,
        groupNickname: isFormer ? '' : cached?.groupNickname || '',
        avatar: isFormer ? '' : cached?.avatar || '',
        messageCount: isFormer ? null : stats ? (statsMap.get(sid) ?? null) : null,
        activeDays: null,
        statsFreshness: stats?.freshness ?? 'unknown',
        entryCount: counts.total,
        pendingCount: counts.pending,
        tags: tagMap.get(sid) ?? [],
        isFormerMember: isFormer,
        excludeFromAnalysis: isFormer ? true : memberSettings.excludeFromAnalysis,
        forbidReplyReference: isFormer ? true : memberSettings.forbidReplyReference
      })
    }

    const profiles = this.store.profiles(accountKey, conversationKey)
    for (const member of members) {
      const stored = profiles.get(member.senderId)
      if (!stored && !member.entryCount && !member.tags.length) continue
      const subject = { type: 'member' as const, senderId: member.senderId }
      const scope = { accountKey, conversationKey, subject }
      const plan = profilePlan(
        entryCounts.get(member.senderId)?.entries ?? [],
        scope,
        nowMs,
        stored,
        preferences.get(member.senderId),
        member.tags
      )
      member.profile = { ...plan.profile, cards: [], sources: [] }
    }
    members.sort(
      (a, b) =>
        Number(a.isFormerMember) - Number(b.isFormerMember) ||
        b.entryCount - a.entryCount ||
        (b.messageCount ?? -1) - (a.messageCount ?? -1) ||
        a.displayName.localeCompare(b.displayName, 'zh-Hans-CN')
    )

    const groupEntries = this.store.listEntries(
      { accountKey, conversationKey, subject: { type: 'group' } },
      { nowMs, staleReviewDays: settings.effective.staleReviewDays }
    )
    const groupPendingCount = groupEntries.filter(
      (entry) => entry.review === 'pending' || entry.review === 'conflict'
    ).length

    return {
      accountKey,
      conversationKey,
      groupName: this.identity.getGroupDisplayName(conversationKey),
      settings,
      members,
      lastViewedSenderId: this.store.getLastViewedMember(accountKey, conversationKey),
      groupEntryCount: groupEntries.length,
      groupPendingCount,
      statsFreshness: stats?.freshness ?? 'unknown'
    }
  }

  async getSubjectDetail(
    conversationKey: string,
    subject: GroupMemorySubject,
    includeProfile = true
  ): Promise<GroupMemorySubjectDetail> {
    const accountKey = this.requireAccountKey()
    this.identity.assertStandardGroupConversation(conversationKey)

    const nowMs = this.nowFn()
    const senderId = subject.type === 'member' ? subject.senderId : undefined
    const settings = this.store.getSettingsSnapshot(accountKey, conversationKey, senderId)
    const scope: GroupMemoryScope = { accountKey, conversationKey, subject }

    if (senderId) {
      this.store.setLastViewedMember(accountKey, conversationKey, senderId, nowMs)
    }

    const entries = this.store.listEntries(scope, {
      nowMs,
      staleReviewDays: settings.effective.staleReviewDays
    })
    const tags = this.store.listTags(scope)
    const stored = this.store
      .profiles(accountKey, conversationKey)
      .get(buildSubjectKey(subject).subjectId)
    const { profile } = profilePlan(
      entries,
      scope,
      nowMs,
      stored,
      settings.effective.atlas,
      tags,
      this.store
    )
    const impression =
      profile.manual || profile.impression
        ? {
            summary: profile.manual || profile.impression,
            sourceEntryIds: profile.manual ? [] : profile.sources,
            updatedAtMs: profile.updatedAt
          }
        : null

    let member: GroupMemoryMemberSummary | undefined
    if (senderId && includeProfile) {
      // 优先查实时名录以响应改群昵称，名录缺失时再用统计快照与缓存兜底，不做全表流式回扫。
      const [currentMembers, stats] = await Promise.all([
        this.reader.getCurrentMembers(conversationKey).catch(() => []),
        this.reader
          .getMemberStats(conversationKey, nowMs - 30 * 86_400_000, nowMs)
          .catch(() => null)
      ])
      for (const item of currentMembers) {
        this.cacheMemberEntry(conversationKey, item)
      }
      const activeStat = stats?.activeMembers.find((a) => a.senderId === senderId)
      const silentStat = stats?.silentMembers.find((s) => s.senderId === senderId)

      let profile: GroupMemberDirectoryEntry | undefined = currentMembers.find(
        (m) => m.senderId === senderId
      )
      const isFormerMember = currentMembers.length > 0 && !profile

      if (!profile && !isFormerMember && this.reader.resolveMemberProfiles) {
        const resolved = await this.reader
          .resolveMemberProfiles(conversationKey, [senderId])
          .catch(() => [])
        if (resolved[0]) {
          profile = resolved[0]
          this.cacheMemberEntry(conversationKey, profile)
        }
      }

      if (!profile && !isFormerMember && (activeStat || silentStat)) {
        const statItem = activeStat ?? silentStat!
        profile = {
          senderId,
          displayName: statItem.groupNickname || statItem.displayName || senderId,
          groupNickname: statItem.groupNickname || '',
          avatar: ''
        }
        this.cacheMemberEntry(conversationKey, profile)
      }

      if (!profile && !isFormerMember) {
        profile = this.getCachedMemberEntry(conversationKey, senderId)
      }

      const pendingCount = entries.filter(
        (e) => e.review === 'pending' || e.review === 'conflict'
      ).length
      const taskHint = this.store
        .listBackgroundTasks(accountKey, conversationKey)
        .find(
          (t) =>
            t.subject.type === 'member' &&
            t.subject.senderId === senderId &&
            t.targetDisplayName &&
            t.targetDisplayName !== '群成员'
        )?.targetDisplayName

      member = {
        senderId,
        displayName: isFormerMember
          ? `已离群成员 (${senderId.slice(0, 8)})`
          : profile?.displayName || taskHint || `群成员 (${senderId.slice(0, 8)})`,
        groupNickname: isFormerMember ? '' : profile?.groupNickname || '',
        avatar: isFormerMember ? '' : profile?.avatar || '',
        messageCount: isFormerMember ? null : stats ? (activeStat?.messageCount ?? 0) : null,
        activeDays: null,
        statsFreshness: stats?.freshness ?? 'unknown',
        entryCount: entries.length,
        pendingCount,
        tags,
        isFormerMember,
        excludeFromAnalysis: isFormerMember ? true : settings.effective.excludeFromAnalysis,
        forbidReplyReference: isFormerMember ? true : settings.effective.forbidReplyReference
      }
    }

    return {
      accountKey,
      conversationKey,
      subject,
      ...(member ? { member } : {}),
      impression,
      profile,
      entries: reassess(entries),
      tags,
      settings
    }
  }

  async resolveEntryEvidence(
    conversationKey: string,
    entryId: string
  ): Promise<GroupMemoryResolvedEvidenceItem[]> {
    const accountKey = this.requireAccountKey()
    this.identity.assertStandardGroupConversation(conversationKey)
    const entry = this.store.getEntry(accountKey, conversationKey, entryId)
    if (!entry) throw new Error('找不到指定记忆条目')
    if (entry.evidence.length === 0) return []

    const resolved = await verifyAndResolveEvidence({
      reader: this.reader,
      conversationKey,
      evidence: entry.evidence,
      buildMessageRef: (convKey, anchorId) =>
        this.identity.buildArchiveMessageRef(convKey, anchorId)
    })

    // 所有证据都不可用时标记条目 unavailable 并停止用于回复。
    if (resolved.length > 0 && resolved.every((item) => item.status === 'unavailable')) {
      this.store.markEntryUnavailable(accountKey, conversationKey, entryId, this.nowFn())
    }
    return resolved
  }

  createManualEntry(input: {
    conversationKey: string
    subject: GroupMemorySubject
    kind: GroupMemoryKind
    summary: string
    expiresAtMs?: number
    pinned?: boolean
  }): GroupMemoryEntry {
    const accountKey = this.requireAccountKey()
    this.identity.assertStandardGroupConversation(input.conversationKey)
    return this.store.createManualEntry({
      scope: { accountKey, conversationKey: input.conversationKey, subject: input.subject },
      kind: input.kind,
      summary: input.summary,
      expiresAtMs: input.expiresAtMs,
      pinned: input.pinned,
      nowMs: this.nowFn()
    })
  }

  confirmEntry(input: {
    conversationKey: string
    entryId: string
    expectedRevision: number
  }): GroupMemoryEntry {
    const accountKey = this.requireAccountKey()
    this.identity.assertStandardGroupConversation(input.conversationKey)
    return this.store.confirmEntry({
      accountKey,
      conversationKey: input.conversationKey,
      entryId: input.entryId,
      expectedRevision: input.expectedRevision,
      nowMs: this.nowFn()
    })
  }

  confirmEntriesBatch(input: { conversationKey: string; entryIds: string[] }): GroupMemoryEntry[] {
    const accountKey = this.requireAccountKey()
    this.identity.assertStandardGroupConversation(input.conversationKey)
    const confirmed = this.store.confirmEntriesBatch({
      accountKey,
      conversationKey: input.conversationKey,
      entryIds: input.entryIds,
      nowMs: this.nowFn()
    })
    if (confirmed.length > 0) {
      this.onDataChangedFn?.({
        accountKey,
        conversationKey: input.conversationKey,
        subjectType: 'all',
        subjectId: '__all__',
        reason: 'manual_mutation'
      })
    }
    return confirmed
  }

  repairZeroOutputHistory(input: { conversationKey: string; subject?: GroupMemorySubject }): {
    resetMessageCount: number
    clearedRunCount: number
  } {
    const accountKey = this.requireAccountKey()
    this.identity.assertStandardGroupConversation(input.conversationKey)
    const res = this.store.repairHistoricalZeroOutputStates({
      accountKey,
      conversationKey: input.conversationKey,
      subject: input.subject,
      nowMs: this.nowFn()
    })
    this.store.invalidatePreflightCache(
      accountKey,
      input.conversationKey,
      input.subject?.type === 'member' ? input.subject.senderId : undefined
    )
    this.onDataChangedFn?.({
      accountKey,
      conversationKey: input.conversationKey,
      subjectType: 'all',
      subjectId: '__all__',
      reason: 'repaired'
    })
    return res
  }

  updateEntry(input: {
    conversationKey: string
    entryId: string
    expectedRevision: number
    summary?: string
    kind?: GroupMemoryKind
    locked?: boolean
    pinned?: boolean
    expiresAtMs?: number | null
    needsExpiryDate?: boolean
  }): GroupMemoryEntry {
    const accountKey = this.requireAccountKey()
    this.identity.assertStandardGroupConversation(input.conversationKey)
    return this.store.updateEntry({
      ...input,
      accountKey,
      nowMs: this.nowFn()
    })
  }

  setAllowReply(input: {
    conversationKey: string
    entryId: string
    allowReply: boolean
    expectedRevision: number
  }): GroupMemoryEntry {
    const accountKey = this.requireAccountKey()
    this.identity.assertStandardGroupConversation(input.conversationKey)
    return this.store.setAllowReply({
      ...input,
      accountKey,
      nowMs: this.nowFn()
    })
  }

  resolveConflict(
    conversationKey: string,
    resolution: GroupMemoryConflictResolution
  ): { primary: GroupMemoryEntry | null; peer: GroupMemoryEntry | null } {
    const accountKey = this.requireAccountKey()
    this.identity.assertStandardGroupConversation(conversationKey)
    return this.store.resolveConflict({
      ...resolution,
      accountKey,
      conversationKey,
      nowMs: this.nowFn()
    })
  }

  forgetEntry(input: {
    conversationKey: string
    entryId: string
    expectedRevision?: number
    reason?: 'forgotten' | 'ignored'
  }): boolean {
    const accountKey = this.requireAccountKey()
    this.identity.assertStandardGroupConversation(input.conversationKey)
    return this.store.forgetEntry({
      ...input,
      accountKey,
      nowMs: this.nowFn()
    })
  }

  upsertTag(input: {
    conversationKey: string
    subject: GroupMemorySubject
    tagId?: string
    name: string
  }): GroupMemoryTag {
    const accountKey = this.requireAccountKey()
    this.identity.assertStandardGroupConversation(input.conversationKey)
    return this.store.upsertManualTag({
      scope: { accountKey, conversationKey: input.conversationKey, subject: input.subject },
      tagId: input.tagId,
      name: input.name,
      nowMs: this.nowFn()
    })
  }

  deleteTag(conversationKey: string, tagId: string): boolean {
    const accountKey = this.requireAccountKey()
    this.identity.assertStandardGroupConversation(conversationKey)
    return this.store.deleteTag(accountKey, conversationKey, tagId)
  }

  getSettings(conversationKey: string, senderId?: string): GroupMemorySettingsSnapshot {
    const accountKey = this.requireAccountKey()
    this.identity.assertStandardGroupConversation(conversationKey)
    return this.store.getSettingsSnapshot(accountKey, conversationKey, senderId)
  }

  saveSettings(input: {
    scopeType: 'account' | 'group' | 'member'
    conversationKey: string
    senderId?: string
    patch: GroupMemorySettingsPatch
  }): GroupMemorySettingsSnapshot {
    const accountKey = this.requireAccountKey()
    if (input.scopeType !== 'account') {
      this.identity.assertStandardGroupConversation(input.conversationKey)
    }
    const snapshot = this.store.saveSettingsPatch({
      accountKey,
      scopeType: input.scopeType,
      conversationKey: input.conversationKey,
      senderId: input.senderId,
      patch: input.patch,
      nowMs: this.nowFn()
    })
    if (input.patch.enabled === false || input.patch.excludeFromAnalysis === true) {
      this.extractor.cancelAll()
    }
    return snapshot
  }

  resetSettingsKey(input: {
    scopeType: 'group' | 'member'
    conversationKey: string
    senderId?: string
    keys: Array<keyof GroupMemorySettingsPatch>
  }): GroupMemorySettingsSnapshot {
    const accountKey = this.requireAccountKey()
    this.identity.assertStandardGroupConversation(input.conversationKey)
    return this.store.resetSettingsKey({
      ...input,
      accountKey,
      nowMs: this.nowFn()
    })
  }

  clearScope(scope: GroupMemoryClearScope): void {
    const accountKey = this.requireAccountKey()
    this.identity.assertStandardGroupConversation(scope.conversationKey)
    this.extractor.cancelAll()
    this.store.clearScope({
      accountKey,
      conversationKey: scope.conversationKey,
      senderId: scope.senderId,
      nowMs: this.nowFn()
    })
  }

  preflightExtract(request: GroupMemoryExtractRequest): Promise<GroupMemoryExtractPreflight> {
    return this.extractor.preflight(request)
  }

  runExtract(
    request: GroupMemoryExtractRequest,
    taskId?: string
  ): Promise<GroupMemoryExtractResult> {
    return this.extractor.run(request, taskId)
  }

  cancelExtract(taskId: string): boolean {
    const bg = this.taskManager.cancelTask(taskId)
    const raw = this.extractor.cancelTask(taskId)
    return Boolean(bg || raw)
  }

  pauseExtract(taskId: string): boolean {
    const bg = this.taskManager.pauseTask(taskId)
    const raw = this.extractor.pauseTask(taskId)
    return Boolean(bg || raw)
  }

  startOrAttachPreflightTask(
    request: GroupMemoryExtractRequest
  ): Promise<GroupMemoryBackgroundTask> {
    return this.taskManager.startOrAttachPreflight(request)
  }

  startBackgroundExtractTask(input: {
    request: GroupMemoryExtractRequest
    preflightTaskId?: string
  }): Promise<GroupMemoryBackgroundTask> {
    return this.taskManager.startBackgroundExtract(input)
  }

  resumeBackgroundTask(input: {
    taskId: string
    retryFailedOnly?: boolean
    additionalAiCalls?: number
    additionalTokens?: number
  }): Promise<GroupMemoryBackgroundTask> {
    return this.taskManager.resumeBackgroundTask(input)
  }

  pauseBackgroundTask(taskId: string): GroupMemoryBackgroundTask | null {
    return this.taskManager.pauseTask(taskId)
  }

  cancelBackgroundTask(taskId: string): GroupMemoryBackgroundTask | null {
    return this.taskManager.cancelTask(taskId)
  }

  listBackgroundTasks(conversationKey?: string): GroupMemoryBackgroundTask[] {
    return this.taskManager.listTasks(conversationKey).map((task) => {
      if (
        task.subject.type === 'member' &&
        (!task.targetDisplayName || task.targetDisplayName === '群成员')
      ) {
        const cached = this.getCachedMemberEntry(task.conversationKey, task.subject.senderId)
        if (cached?.displayName) {
          return { ...task, targetDisplayName: cached.displayName }
        }
      }
      return task
    })
  }

  getBackgroundTask(taskId: string): GroupMemoryBackgroundTask | null {
    return this.taskManager.getTask(taskId)
  }

  inspectReplyContext(input: {
    conversationKey: string
    senderId?: string
    question: string
    ignoredEntryIds?: string[]
  }): Promise<GroupMemoryReplyContextResult> {
    return this.preview.inspectContext(input)
  }

  generateReplyPreview(request: GroupMemoryPreviewRequest): Promise<GroupMemoryPreviewResult> {
    return this.preview.generatePreview(request)
  }
}

/** 生产环境工厂：把群记忆服务接到真实的只读 chat-service、GroupStatsService 与 AIProviderService。 */
export function createProductionGroupMemoryService(input: {
  userDataPath: string
  aiProviderService: AIProviderService
  getGroupStatsService: () => GroupStatsService | null
  getKnowledgeSearchService?: () => KnowledgeSearchService | null
  onExtractProgress?: (progress: GroupMemoryExtractProgress) => void
  onPreflightProgress?: (progress: GroupMemoryPreflightProgress) => void
  onTaskUpdated?: (task: GroupMemoryBackgroundTask) => void
  onDataChanged?: (event: GroupMemoryDataChangedEvent) => void
  onTaskNotification?: (notification: GroupMemoryTaskNotification) => void
}): GroupMemoryService {
  const dbPath = path.join(input.userDataPath, 'group-memory', 'group-memory.sqlite')
  const store = new GroupMemoryStore(dbPath)

  const resolver: AccountIdentityResolver = {
    resolveCurrentAccount: () => {
      if (!chat.isReady()) return null
      const self = chat.getSelfAccountInfo()
      const wxid = self?.wxid?.trim()
      if (!wxid) return null
      return {
        accountKey: wxid,
        accountRoot: chat.getCurrentAccountRoot() || undefined
      }
    },
    resolveConversationRoomId: (conversationKey: string) =>
      chat.resolveGroupRoomId(conversationKey),
    resolveConversationDisplayName: (conversationKey: string) => {
      const contacts = chat.listContacts()
      const hit = contacts.find((c) => c.md5 === conversationKey)
      return hit?.m_nsNickName || hit?.remark || hit?.m_nsUsrName || '未命名群聊'
    }
  }

  const reader: GroupMemoryMessageReader = {
    async getCurrentMembers(conversationKey: string): Promise<GroupMemberDirectoryEntry[]> {
      const roomId = chat.resolveGroupRoomId(conversationKey)
      if (!roomId) return []
      const membership = await chat.getGroupMemberIdsAsync(roomId)
      const memberIds = membership?.memberIds ?? []
      if (memberIds.length === 0) return []
      const named = await chat.getGroupMemberNamesAsync(conversationKey, memberIds)
      return named.map((m) => ({
        senderId: m.wxid,
        displayName: m.groupNickname || m.nickname || m.remark || m.wechatNickname || m.wxid,
        groupNickname: m.groupNickname || '',
        avatar: m.avatar || ''
      }))
    },
    async resolveMemberProfiles(
      conversationKey: string,
      senderIds: string[]
    ): Promise<GroupMemberDirectoryEntry[]> {
      const named = await chat.getGroupMemberNamesAsync(conversationKey, senderIds)
      return named
        .map((m) => ({
          senderId: m.wxid,
          displayName: m.groupNickname || m.nickname || m.remark || m.wechatNickname || m.wxid,
          groupNickname: m.groupNickname || '',
          avatar: m.avatar || ''
        }))
        .filter((m) => Boolean(m.senderId && m.displayName))
    },
    async getMemberStats(conversationKey: string, startMs: number, endMs: number) {
      const statsService = input.getGroupStatsService()
      if (!statsService) return null
      return statsService.getMemberStats({
        userMd5: conversationKey,
        startTime: startMs,
        endTime: endMs
      })
    },
    async countConversationMessages(conversationKey: string, sinceMs?: number) {
      const counted = await chat
        .countConversationMessagesAsync(conversationKey, { sinceMs })
        .catch(() => null)
      return counted?.count ?? null
    },
    async queryIndexedMemberMessagesPage(request) {
      const knowledge = input.getKnowledgeSearchService?.()
      if (!knowledge) return null
      const { result } = await knowledge.queryMemberMessagesPage({
        conversationId: request.conversationKey,
        senderId: request.senderId,
        startTime: request.startMs,
        endTime: request.endMs,
        afterCreateTime: request.afterCreateTime,
        afterMessageId: request.afterMessageId,
        limit: request.limit
      })
      return result
    },
    iterateConversationPages(conversationKey: string, options) {
      return chat.iterateMessagesAsync(conversationKey, options)
    },
    readMessagesInWindow(conversationKey: string, startSec: number, endSec: number) {
      return chat.listMessagesAsync(conversationKey, startSec, endSec, undefined, '', 'archive')
    }
  }

  const ai: GroupMemoryAIAdapter = {
    describeDestination(
      selection?: GroupMemoryProviderSelection | null
    ): GroupMemoryDataDestination {
      const list = input.aiProviderService.list()
      const provider =
        (selection?.providerId
          ? list.providers.find((item) => item.id === selection.providerId)
          : undefined) ||
        list.providers.find((item) => item.id === list.defaultProviderId) ||
        list.providers[0]

      if (!provider) {
        return {
          configured: false,
          isLocal: false,
          providerName: '尚未配置',
          modelName: '尚未选择模型',
          willSendExternal: false
        }
      }
      const status = input.aiProviderService.getAiSearchProviderStatus(provider.id)
      const modelId = selection?.modelId || provider.defaultModel
      const model = provider.models.find((m) => m.id === modelId)
      const configured = Boolean(status.configured && model)
      const isLocal = configured && !status.requiresConsent
      const contextWindowTokens = inferModelContextWindow({
        modelId: model?.id || modelId,
        longContext: model?.capabilities.longContext
      })
      // AIProvider.maxTokens 是输出限制，不能当作上下文窗口。
      const outputReserveTokens = Math.min(
        4096,
        Math.max(800, model?.maxTokens ?? provider.advanced.maxTokens ?? 1200)
      )
      return {
        configured,
        isLocal,
        providerId: provider.id,
        providerName: provider.name,
        modelId: model?.id || modelId,
        modelName: model?.name || modelId || '尚未选择模型',
        recipient: status.recipient,
        willSendExternal: configured && !isLocal,
        contextWindowTokens,
        outputReserveTokens
      }
    },
    async chat({ messages, selection, signal }) {
      return input.aiProviderService.chat(
        messages,
        {
          ...(selection?.providerId ? { providerId: selection.providerId } : {}),
          ...(selection?.modelId ? { modelId: selection.modelId } : {})
        },
        signal
      )
    }
  }

  return new GroupMemoryService({
    store,
    identity: new GroupMemoryIdentityGuard(resolver),
    reader,
    ai,
    onExtractProgress: input.onExtractProgress,
    onPreflightProgress: input.onPreflightProgress,
    onTaskUpdated: input.onTaskUpdated,
    onDataChanged: input.onDataChanged,
    onTaskNotification: input.onTaskNotification
  })
}
