import { slangPattern, inappropriate } from '../../shared/memory-atlas'
import { organize, profileBudget } from './profile'
import { createHash, randomUUID } from 'node:crypto'
import {
  GROUP_MEMORY_DEPTH_LIMITS,
  GROUP_MEMORY_EXTRACT_BATCH_SIZE,
  GROUP_MEMORY_GROUP_REFINE_TOPICS,
  GROUP_MEMORY_GROUP_SUBJECT_ID,
  GROUP_MEMORY_PROMPT_VERSION,
  GROUP_MEMORY_REFINE_TOPICS,
  buildSubjectKey,
  computeDynamicBatchTokenBudget,
  createEmptyTaskDiagnostics,
  estimateTextTokens,
  formatEstimatedCostLabel,
  inferModelContextWindow,
  resolveRangeWindowMs,
  type GroupMemoryDataChangedEvent,
  type GroupMemoryDataDestination,
  type GroupMemoryEffectiveSettings,
  type GroupMemoryExtractPreflight,
  type GroupMemoryExtractProgress,
  type GroupMemoryExtractRequest,
  type GroupMemoryExtractResult,
  type GroupMemoryKind,
  type GroupMemoryPreflightProgress,
  type GroupMemoryPreflightStage,
  type GroupMemoryProviderSelection,
  type GroupMemoryRefineScopeMode,
  type GroupMemorySubject,
  type GroupMemoryBackgroundTask,
  type GroupMemoryTaskDiagnostics
} from '../../shared/group-memory'
import { verifyAndResolveEvidence } from './message-source'
import { type GroupMemoryIdentityGuard, logGroupMemoryEvent } from './identity'
import {
  scanAllMemberHistory,
  type GroupMemberDirectoryEntry,
  type GroupMemoryMessageReader,
  type GroupMemorySourceMessage
} from './message-source'
import {
  GROUP_MEMORY_EXTRACT_SYSTEM_PROMPT,
  GROUP_MEMORY_REDUCE_SYSTEM_PROMPT,
  buildExtractSystemPrompt,
  buildExtractUserPayload,
  prepareExtractBatchFromUnits,
  reduceExtractedCandidatesLocally,
  validateExtractModelOutput,
  type ValidatedExtractItem
} from './prompt-and-validation'
import {
  runLocalRefinementPipeline,
  selectUnitsByStrategy,
  toPreflightCandidates,
  type CoalescedMessageUnit
} from './refiner-pipeline'
import {
  computeBatchFingerprint,
  type GroupMemoryStore,
  type MessageProcessStateRecord
} from './store'

export interface GroupMemoryAIAdapter {
  describeDestination(selection?: GroupMemoryProviderSelection | null): GroupMemoryDataDestination
  chat(input: {
    outputReserve?: number
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
    selection?: GroupMemoryProviderSelection | null
    signal?: AbortSignal
  }): Promise<{
    success: boolean
    data?: string
    usage?: { input?: number; output?: number; total?: number; estimated?: boolean }
    error?: string
    errorCode?: string
    errorStatus?: number
  }>
}

export interface PlannedTargetBatch {
  batchId: string
  subject: GroupMemorySubject
  targetDisplayName: string
  allowedKinds: GroupMemoryKind[]
  units: CoalescedMessageUnit[]
}

export interface CompiledExtractionPlan {
  preflight: GroupMemoryExtractPreflight
  effective: GroupMemoryEffectiveSettings
  scopeMode: GroupMemoryRefineScopeMode
  targetBatches: PlannedTargetBatch[]
  deferredUnitsByTarget: Array<{ targetSubject: string; units: CoalescedMessageUnit[] }>
  filteredMessagesByTarget: Array<{ targetSubject: string; messages: GroupMemorySourceMessage[] }>
}

export interface GroupMemoryExtractorDeps {
  store: GroupMemoryStore
  identity: GroupMemoryIdentityGuard
  reader: GroupMemoryMessageReader
  ai: GroupMemoryAIAdapter
  now?: () => number
  onProgress?: (progress: GroupMemoryExtractProgress) => void
  onPreflightProgress?: (progress: GroupMemoryPreflightProgress) => void
  onDataChanged?: (event: GroupMemoryDataChangedEvent) => void
}

const CONTEXT_OVERFLOW_PATTERN =
  /(?:context[_\s-]*length|maximum\s+context|too\s+many\s+tokens|token\s+limit|max\s+tokens?\s+exceeded|prompt\s+is\s+too\s+long|上下文超限|超出上下文)/i

const FATAL_AUTH_OR_QUOTA_PATTERN =
  /(?:insufficient[_\s-]*quota|quota\s+exceeded|billing|invalid[_\s-]*api[_\s-]*key|unauthorized|authentication|forbidden|余额不足|额度不足|鉴权失败|密钥无效)/i

const TRANSIENT_PROVIDER_ERROR_PATTERN =
  /(?:timeout|timed?\s*out|rate[_\s-]*limit|too\s+many\s+requests|429|502|503|504|econnreset|etimedout|network|繁忙|超时|限流)/i

export function isContextLengthOverflowError(res: {
  error?: string
  errorCode?: string
  errorStatus?: number
}): boolean {
  const combined = `${res.errorCode || ''} ${res.error || ''}`
  return CONTEXT_OVERFLOW_PATTERN.test(combined)
}

export function isFatalProviderAuthOrQuotaError(res: {
  error?: string
  errorCode?: string
  errorStatus?: number
}): boolean {
  if (res.errorStatus === 401 || res.errorStatus === 402 || res.errorStatus === 403) return true
  const combined = `${res.errorCode || ''} ${res.error || ''}`
  return FATAL_AUTH_OR_QUOTA_PATTERN.test(combined)
}

export function isTransientProviderError(res: {
  error?: string
  errorCode?: string
  errorStatus?: number
}): boolean {
  if (
    res.errorStatus === 429 ||
    res.errorStatus === 500 ||
    res.errorStatus === 502 ||
    res.errorStatus === 503 ||
    res.errorStatus === 504
  ) {
    return true
  }
  const combined = `${res.errorCode || ''} ${res.error || ''}`
  return TRANSIENT_PROVIDER_ERROR_PATTERN.test(combined)
}

/** 按动态 Token 预算与单批最大条数（≤80）切分候选单元。 */
export function buildDynamicTokenBatches(
  units: CoalescedMessageUnit[],
  batchTokenBudget: number,
  maxMessagesPerBatch = GROUP_MEMORY_EXTRACT_BATCH_SIZE
): CoalescedMessageUnit[][] {
  if (units.length === 0) return []
  const batches: CoalescedMessageUnit[][] = []
  let current: CoalescedMessageUnit[] = []
  let currentTokens = 0

  for (const unit of units) {
    const unitTokens = Math.max(20, unit.estimatedTokens)
    const exceedsTokens = current.length > 0 && currentTokens + unitTokens > batchTokenBudget
    const exceedsCount = current.length >= maxMessagesPerBatch
    if (exceedsTokens || exceedsCount) {
      batches.push(current)
      current = [unit]
      currentTokens = unitTokens
    } else {
      current.push(unit)
      currentTokens += unitTokens
    }
  }
  if (current.length > 0) batches.push(current)
  return batches
}

interface TargetMessagePolicy {
  allowSlang: boolean
  permits(message: Pick<GroupMemorySourceMessage, 'senderId' | 'text'>): boolean
  permitsSlang(sender: string): boolean
}

interface CachedPreflightPayload {
  settingsVersion: number
  dedupedUnits: CoalescedMessageUnit[]
  cacheCompleteForFull: boolean
  tailFingerprints: string[]
  alreadyAnalyzedCount: number
  participantCount: number
  sourcePath: 'knowledge_index' | 'stream_fallback' | 'hybrid'
  coverageGaps: string[]
}

const MAX_CACHED_CANDIDATE_UNITS = 1800

function buildPreflightCacheKey(input: {
  accountKey: string
  conversationKey: string
  scopeMode: GroupMemoryRefineScopeMode
  subjectId: string
  rangePreset: string
  startMs: number
  endMs: number
}): string {
  // 对齐到分钟窗口，避免同一分钟内连续打开因毫秒抖动导致缓存失配。
  const alignedStart = Math.floor(input.startMs / 60_000)
  const alignedEnd = input.rangePreset === 'custom' ? Math.floor(input.endMs / 60_000) : 0
  return createHash('sha256')
    .update(
      `${input.accountKey}|${input.conversationKey}|${input.scopeMode}|${input.subjectId}|${input.rangePreset}|${alignedStart}|${alignedEnd}`
    )
    .digest('hex')
    .slice(0, 32)
}

function formatFilterReasonsSummary(reasons: Record<string, number>): string {
  const labelMap: Record<string, string> = {
    disallowed_kind: '分类未在当前勾选范围内',
    evidence_id_not_found: '证据消息编号不匹配',
    evidence_count_invalid: '缺少原文证据引用',
    sender_attribution_mismatch: '消息发言人与目标成员不一致',
    privacy_or_injection: '涉及敏感隐私或越权指令',
    privilege_injection: '包含非法权限字段',
    invalid_summary_length: '记忆摘要长度不合规',
    rumor_or_joke: '非本人确定性事实（玩笑或传闻）',
    over_batch_limit: '超出单批条数上限'
  }
  const parts = Object.entries(reasons)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k, n]) => `${labelMap[k] || k}（${n} 条）`)
  return parts.join('、') || '未通过证据与分类核验'
}

function delayMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true }
    )
  })
}

export class GroupMemoryExtractor {
  private readonly activeControllers = new Map<string, AbortController>()
  private readonly pausedTasks = new Set<string>()
  private readonly groupLocks = new Map<string, Promise<void>>()

  constructor(private readonly deps: GroupMemoryExtractorDeps) {}

  private nowMs(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  pauseTask(taskId: string): boolean {
    if (!this.activeControllers.has(taskId)) return false
    this.pausedTasks.add(taskId)
    return true
  }

  cancelTask(taskId: string): boolean {
    const controller = this.activeControllers.get(taskId)
    if (!controller) return false
    controller.abort()
    this.activeControllers.delete(taskId)
    this.pausedTasks.delete(taskId)
    return true
  }

  cancelAll(): void {
    for (const controller of this.activeControllers.values()) {
      controller.abort()
    }
    this.activeControllers.clear()
    this.pausedTasks.clear()
  }

  resolveAllowedKinds(
    subject: GroupMemorySubject,
    effective: GroupMemoryEffectiveSettings
  ): GroupMemoryKind[] {
    if (subject.type === 'group') {
      const enabledGroupKinds = new Set<GroupMemoryKind>(
        effective.groupModules.filter((m) => m.enabled).map((m) => m.kind)
      )
      const selectedGroupKinds = new Set<GroupMemoryKind>()
      for (const topicKey of effective.groupRefineTopics) {
        const meta = GROUP_MEMORY_GROUP_REFINE_TOPICS.find((t) => t.key === topicKey)
        if (meta && enabledGroupKinds.has(meta.mappedKind)) {
          selectedGroupKinds.add(meta.mappedKind)
        }
      }
      if (selectedGroupKinds.size > 0) return Array.from(selectedGroupKinds)
      return Array.from(enabledGroupKinds)
    }

    const enabledModuleKinds = new Set<GroupMemoryKind>(
      effective.memberModules.filter((m) => m.enabled).map((m) => m.kind)
    )
    const selectedTopicKinds = new Set<GroupMemoryKind>()
    for (const topicKey of effective.refineTopics) {
      const meta = GROUP_MEMORY_REFINE_TOPICS.find((t) => t.key === topicKey)
      if (meta && enabledModuleKinds.has(meta.mappedKind)) {
        selectedTopicKinds.add(meta.mappedKind)
      }
    }
    if (selectedTopicKinds.size > 0) return Array.from(selectedTopicKinds)
    return Array.from(enabledModuleKinds)
  }

  resolveBatchTokenBudget(
    destination: GroupMemoryDataDestination,
    configuredBudget: number,
    customPrompt: string
  ): number {
    const contextWindow = inferModelContextWindow({
      modelId: destination.modelId,
      explicitContextWindow: destination.contextWindowTokens
    })
    const systemTokens =
      estimateTextTokens(GROUP_MEMORY_EXTRACT_SYSTEM_PROMPT) + estimateTextTokens(customPrompt)
    return computeDynamicBatchTokenBudget({
      contextWindowTokens: contextWindow,
      systemPromptTokens: systemTokens,
      outputReserveTokens: destination.outputReserveTokens ?? 1200,
      configuredBudget
    })
  }

  quoteVerifier(accountKey: string, conversationKey: string) {
    return async (id: string, text: string) => {
      if (this.deps.identity.getCurrentContext()?.accountKey !== accountKey) return false
      const evidence = this.deps.store.getEntry(accountKey, conversationKey, id)?.evidence ?? []
      const items = await verifyAndResolveEvidence({
        reader: this.deps.reader,
        conversationKey,
        evidence: evidence.slice(0, 6),
        buildMessageRef: (c, a) => this.deps.identity.buildArchiveMessageRef(c, a)
      })
      return items.some((e) => e.status === 'verified' && e.text?.includes(text))
    }
  }

  private messageAccess(
    accountKey: string,
    conversationKey: string
  ): {
    version: number
    excluded: Set<string>
    forTarget(memberId?: string): TargetMessagePolicy
  } {
    const { store } = this.deps
    const group = store.getEffectiveSettings(accountKey, conversationKey)
    const excluded = store.listExcludedMemberIds(accountKey, conversationKey)
    const memberSlang = new Map<string, boolean>()
    const forTarget = (memberId?: string): TargetMessagePolicy => {
      const target = memberId
        ? store.getEffectiveSettings(accountKey, conversationKey, memberId)
        : group
      const allowSlang = target.atlas?.slang === true
      // 公共记忆只使用群与发言人都授权的话题，个人档案仍按成员设置继承。
      const permitsSlang = (sender: string): boolean => {
        if (!allowSlang) return false
        if (memberId) return memberId === sender
        if (!memberSlang.has(sender)) {
          const member = store.getEffectiveSettings(accountKey, conversationKey, sender)
          memberSlang.set(sender, member.canExtract && member.atlas?.slang === true)
        }
        return memberSlang.get(sender) === true
      }
      const permits: TargetMessagePolicy['permits'] = ({ text, senderId }) =>
        !!senderId &&
        (!memberId || memberId === senderId) &&
        !excluded.has(senderId) &&
        !inappropriate.test(text) &&
        (!slangPattern.test(text) || permitsSlang(senderId))
      return { allowSlang, permits, permitsSlang }
    }
    return { version: group.settingsVersion, excluded, forTarget }
  }

  private resolveCallBudgetLimit(
    request: GroupMemoryExtractRequest,
    effective: GroupMemoryEffectiveSettings,
    totalPlannedBatches: number
  ): number {
    const explicitRunMax = request.override?.maxAiCallsPerRun
    const explicitTaskMax =
      request.override?.taskBudget?.maxAiCalls ?? effective.taskBudget.maxAiCalls
    if (typeof explicitRunMax === 'number' && explicitRunMax > 0) {
      return Math.max(1, Math.floor(explicitRunMax) + (request.additionalAiCalls ?? 0))
    }
    if (typeof explicitTaskMax === 'number' && explicitTaskMax > 0) {
      return Math.max(1, Math.floor(explicitTaskMax) + (request.additionalAiCalls ?? 0))
    }
    // 若用户或测试在 group/member 层显式保存了自定义 maxAiCallsPerRun（sources !== 'builtin'）且未开启全计划直跑：
    if (
      effective.sources.maxAiCallsPerRun !== 'builtin' &&
      request.override?.taskBudget?.executeAllPlanned !== true
    ) {
      return Math.max(1, effective.maxAiCallsPerRun + (request.additionalAiCalls ?? 0))
    }
    if (effective.taskBudget.executeAllPlanned) {
      // 允许自动完成全部计划批次，并预留至多 25% 缩批/重试与归纳余量（不无限扩大范围）。
      return Math.max(2, totalPlannedBatches + Math.max(2, Math.ceil(totalPlannedBatches * 0.25)))
    }
    return Math.max(1, effective.maxAiCallsPerRun + (request.additionalAiCalls ?? 0))
  }

  /**
   * 完整编译本地预检与分批计划（支持 10 阶段真实进度推送、持久化缓存命中、增量补扫及全群单遍综合分组）。
   */
  async compilePlan(
    request: GroupMemoryExtractRequest,
    options?: {
      taskId?: string
      signal?: AbortSignal
      onPreflightProgress?: (progress: GroupMemoryPreflightProgress) => void
    }
  ): Promise<CompiledExtractionPlan> {
    const ctx = this.deps.identity.getCurrentContext()
    if (!ctx) throw new Error('尚未连接微信账号，无法预检群记忆')
    this.deps.identity.assertStandardGroupConversation(request.conversationKey)

    const preflightStartedAt = this.nowMs()
    const taskId = options?.taskId || `preflight-${randomUUID()}`
    const scopeMode: GroupMemoryRefineScopeMode =
      request.scopeMode ?? (request.subject.type === 'group' ? 'group' : 'member')
    const senderId =
      scopeMode === 'member' && request.subject.type === 'member'
        ? request.subject.senderId
        : undefined
    const subjectKeyId =
      scopeMode === 'comprehensive'
        ? '__comprehensive__'
        : senderId || GROUP_MEMORY_GROUP_SUBJECT_ID

    const effective = this.deps.store.getEffectiveSettings(
      ctx.accountKey,
      request.conversationKey,
      senderId,
      request.override
    )
    const { startMs, endMs } = resolveRangeWindowMs(
      effective.rangePreset,
      preflightStartedAt,
      effective.customStartMs,
      effective.customEndMs
    )

    let scannedMessages = 0
    let totalMessages: number | null = null
    let memberMessages = 0
    let filteredMessages = 0
    let validCandidates = 0

    const emitStage = (
      stage: GroupMemoryPreflightStage,
      stageIndex: number,
      stageLabel: string,
      percent: number | null,
      fromCache = false
    ): void => {
      const elapsedMs = Math.max(0, this.nowMs() - preflightStartedAt)
      const estimatedRemainingMs =
        percent !== null && percent > 5 && percent < 100 && elapsedMs > 300
          ? Math.round((elapsedMs / percent) * (100 - percent))
          : null
      const payload: GroupMemoryPreflightProgress = {
        taskId,
        conversationKey: request.conversationKey,
        scopeMode,
        subject: request.subject,
        stage,
        stageIndex,
        totalStages: 10,
        stageLabel,
        percent,
        scannedMessages,
        totalMessages,
        memberMessages,
        filteredMessages,
        validCandidates,
        elapsedMs,
        estimatedRemainingMs,
        fromCache
      }
      options?.onPreflightProgress?.(payload)
      this.deps.onPreflightProgress?.(payload)
    }

    emitStage('checking_db', 1, '正在检查数据库连接与群成员名册…', 5)
    const currentMembers = await this.deps.reader
      .getCurrentMembers(request.conversationKey)
      .catch(() => [] as GroupMemberDirectoryEntry[])
    const memberDirectory = new Map(currentMembers.map((m) => [m.senderId, m]))
    const access = this.messageAccess(ctx.accountKey, request.conversationKey)
    const excludedMemberIds = access.excluded
    const scanTarget = { accountKey: ctx.accountKey, targetSenderId: senderId }
    const selfScope = senderId === ctx.accountKey ? '|self' : ''
    const cacheKey = buildPreflightCacheKey({
      accountKey: ctx.accountKey,
      conversationKey: request.conversationKey,
      scopeMode,
      subjectId: subjectKeyId + '|atlas-' + Boolean(effective.atlas?.slang) + selfScope,
      rangePreset: effective.rangePreset,
      startMs,
      endMs
    })

    if (request.forceRefreshPreflight) {
      this.deps.store.invalidatePreflightCache(
        ctx.accountKey,
        request.conversationKey,
        scopeMode === 'member' ? senderId : undefined
      )
    }

    // 检查是否存在可直接复用的已完成预检缓存（并探测尾部是否有新消息）。
    let cachedPayload: CachedPreflightPayload | null = null
    let fromCache = false
    let cacheUpdatedAtMs: number | undefined

    if (!request.forceRefreshPreflight && !request.forceReanalyze) {
      const exactCache = this.deps.store.getPreflightCache(cacheKey)
      if (exactCache && exactCache.completedAtMs !== null) {
        try {
          const parsed = JSON.parse(exactCache.unitsJson) as CachedPreflightPayload
          const strategyNeedsFull =
            parsed.settingsVersion !== access.version ||
            parsed.alreadyAnalyzedCount > 0 ||
            effective.strategy === 'incremental' ||
            (effective.strategy === 'full' && !parsed.cacheCompleteForFull)
          if (!strategyNeedsFull) {
            // 探测缓存高水位附近（含 5 秒重叠窗以覆盖同秒新增与补录）是否出现未知新消息
            const tailProbeStartMs = Math.max(startMs, exactCache.sourceHighWaterMs - 5_000)
            const knownTailSet = new Set(parsed.tailFingerprints ?? [])
            let hasNewTail = false
            if (exactCache.sourceHighWaterMs === 0) {
              const probe = await scanAllMemberHistory(this.deps.reader, {
                conversationKey: request.conversationKey,
                startMs,
                endMs,
                ...scanTarget,
                excludedSenderIds: excludedMemberIds,
                signal: options?.signal
              })
              if (probe.messages.length > 0) hasNewTail = true
            } else if (tailProbeStartMs <= endMs) {
              const tailScan = await scanAllMemberHistory(this.deps.reader, {
                conversationKey: request.conversationKey,
                startMs: tailProbeStartMs,
                endMs,
                ...scanTarget,
                excludedSenderIds: excludedMemberIds,
                signal: options?.signal
              })
              for (const msg of tailScan.messages) {
                if (!knownTailSet.has(`${msg.anchorMessageId}:${msg.sourceFingerprint}`)) {
                  hasNewTail = true
                  break
                }
              }
            }
            if (!hasNewTail) {
              cachedPayload = parsed
              fromCache = true
              cacheUpdatedAtMs = exactCache.updatedAtMs
              scannedMessages = exactCache.scannedCount
              totalMessages = exactCache.groupTotalCount
              memberMessages = exactCache.memberTotalCount
              filteredMessages = exactCache.filteredCount
              validCandidates = exactCache.validCandidateCount
              emitStage('building_plan', 10, '已命中本地预检缓存，正在生成提炼计划…', 95, true)
            }
          }
        } catch {
          cachedPayload = null
        }
      }
    }

    const excludedUnitIds = new Set(request.excludedCandidateIds ?? [])
    let alreadyAnalyzedCount = 0
    let sourcePath: 'knowledge_index' | 'stream_fallback' | 'hybrid' = 'stream_fallback'
    let coverageGaps: string[] = []
    let participantCount = 0

    // 各目标的计划容器
    const targetBatches: PlannedTargetBatch[] = []
    const deferredUnitsByTarget: Array<{ targetSubject: string; units: CoalescedMessageUnit[] }> =
      []
    const filteredMessagesByTarget: Array<{
      targetSubject: string
      messages: GroupMemorySourceMessage[]
    }> = []
    let previewSelectedUnits: CoalescedMessageUnit[] = []
    let comprehensiveSummary: GroupMemoryExtractPreflight['comprehensiveSummary']

    const destination = this.deps.ai.describeDestination(effective.extractProvider)
    const dynamicBatchTokenBudget = this.resolveBatchTokenBudget(
      destination,
      effective.batchTokenBudget,
      effective.customPrompt
    )
    const groupName = this.deps.identity.getGroupDisplayName(request.conversationKey)

    if (cachedPayload && scopeMode !== 'comprehensive') {
      const targetSubject = senderId || GROUP_MEMORY_GROUP_SUBJECT_ID
      const existingStates = this.deps.store.listMessageProcessStates({
        accountKey: ctx.accountKey,
        conversationKey: request.conversationKey,
        senderId,
        targetSubject
      })
      // 过滤掉缓存之后可能刚在后台批次里新分析完的消息单元
      const unanalyzedCachedUnits = cachedPayload.dedupedUnits.filter((unit) =>
        unit.sourceMessages.some((msg) => {
          const st = existingStates.get(`${msg.senderId}::${msg.anchorMessageId}`)
          return (
            !st ||
            st.contentHash !== msg.sourceFingerprint ||
            (st.status !== 'analyzed' &&
              st.status !== 'candidate_created' &&
              st.status !== 'confirmed' &&
              st.status !== 'ignored_or_forgotten')
          )
        })
      )
      const newlyAnalyzed = cachedPayload.dedupedUnits.length - unanalyzedCachedUnits.length
      alreadyAnalyzedCount = cachedPayload.alreadyAnalyzedCount + Math.max(0, newlyAnalyzed)

      const selection = selectUnitsByStrategy({
        dedupedUnits: unanalyzedCachedUnits,
        strategy: effective.strategy,
        smartSelectBudget: effective.smartSelectBudget,
        excludedUnitIds,
        existingStates
      })
      validCandidates = selection.validCandidates.length
      previewSelectedUnits = selection.selectedUnits
      participantCount = cachedPayload.participantCount
      sourcePath = cachedPayload.sourcePath
      coverageGaps = [...cachedPayload.coverageGaps]

      const allowedKinds = this.resolveAllowedKinds(request.subject, effective)
      const rawBatches = buildDynamicTokenBatches(selection.selectedUnits, dynamicBatchTokenBudget)
      const targetMemberId =
        request.subject.type === 'member' ? request.subject.senderId : undefined
      let resolvedMemberName = targetMemberId
        ? memberDirectory.get(targetMemberId)?.displayName
        : undefined
      if (targetMemberId && !resolvedMemberName && this.deps.reader.resolveMemberProfiles) {
        const profiles = await this.deps.reader
          .resolveMemberProfiles(request.conversationKey, [targetMemberId])
          .catch(() => [])
        resolvedMemberName = profiles[0]?.displayName
      }
      const cachedSenderName = targetMemberId
        ? cachedPayload.dedupedUnits.find(
            (u) => u.senderId === targetMemberId && u.senderName && u.senderName !== targetMemberId
          )?.senderName
        : undefined
      const hintName =
        request.targetDisplayNameHint && request.targetDisplayNameHint !== '群成员'
          ? request.targetDisplayNameHint
          : undefined
      const targetName =
        request.subject.type === 'group'
          ? `${groupName}（本群公共记忆）`
          : resolvedMemberName ||
            cachedSenderName ||
            hintName ||
            `群成员 (${request.subject.senderId.slice(0, 8)})`

      for (let i = 0; i < rawBatches.length; i += 1) {
        targetBatches.push({
          batchId: `${targetSubject}-b${i + 1}`,
          subject: request.subject,
          targetDisplayName: targetName,
          allowedKinds,
          units: rawBatches[i]
        })
      }
      deferredUnitsByTarget.push({ targetSubject, units: selection.deferredUnits })
    } else {
      // 执行真实单遍流式扫描（不阻塞主进程，实时回报 10 阶段真实进度）
      emitStage('counting_messages', 2, '正在读取消息时间范围与总量…', 10)

      // 检查是否有可复用的子区间缓存（例如从最近 7 天扩大到最近 30 天时仅补扫更早区间 + 最新尾部）
      const reusable =
        !request.forceRefreshPreflight && !request.forceReanalyze && scopeMode !== 'comprehensive'
          ? this.deps.store
              .findReusablePreflightCaches({
                accountKey: ctx.accountKey,
                conversationKey: request.conversationKey,
                scopeMode,
                subjectId: subjectKeyId
              })
              .find((c) => c.startMs >= startMs && c.endMs <= endMs + 120_000)
          : undefined

      const compCfg = effective.comprehensiveConfig
      const whitelistSet =
        scopeMode === 'comprehensive' && compCfg.whitelistSenderIds.length > 0
          ? new Set(compCfg.whitelistSenderIds)
          : undefined
      const combinedExcluded = new Set(excludedMemberIds)
      if (scopeMode === 'comprehensive') {
        for (const blk of compCfg.blacklistSenderIds) combinedExcluded.add(blk)
      }

      emitStage('scanning_pages', 3, '正在流式分页扫描历史消息…', null)
      const scan = await scanAllMemberHistory(this.deps.reader, {
        conversationKey: request.conversationKey,
        startMs,
        endMs,
        ...scanTarget,
        allowedSenderIds: whitelistSet,
        excludedSenderIds: combinedExcluded,
        signal: options?.signal,
        onProgress: (p) => {
          scannedMessages = p.scannedMessages
          totalMessages = p.totalMessages
          memberMessages = p.matchedMessages
          const scanPct =
            p.totalMessages && p.totalMessages > 0
              ? Math.min(68, 12 + Math.round((p.scannedMessages / p.totalMessages) * 56))
              : null
          emitStage('scanning_pages', 3, '正在流式分页扫描历史消息…', scanPct)
        }
      })

      scannedMessages = scan.scannedMessages
      totalMessages = scan.groupTotalMessages
      participantCount = scan.participantIds.length
      sourcePath = scan.sourcePath
      coverageGaps = [...scan.coverageGaps]
      if (reusable) {
        coverageGaps = coverageGaps.filter(Boolean)
      }

      emitStage('filtering_target', 4, '正在按稳定身份标识归类目标消息…', 72)

      if (scopeMode === 'comprehensive') {
        // 全群综合提炼：一次扫描，按成员分组 + 可选群级公共记忆，绝不重复扫库！
        const bySender = new Map<string, GroupMemorySourceMessage[]>()
        for (const msg of scan.messages) {
          const list = bySender.get(msg.senderId) ?? []
          list.push(msg)
          bySender.set(msg.senderId, list)
        }

        const activeSenderIds = new Set(currentMembers.map((m) => m.senderId))
        const rankedSenders = Array.from(bySender.entries())
          .filter(([sid, msgs]) => {
            if (
              compCfg.onlyActiveMembers &&
              activeSenderIds.size > 0 &&
              !activeSenderIds.has(sid)
            ) {
              return false
            }
            if (whitelistSet && !whitelistSet.has(sid)) return false
            if (combinedExcluded.has(sid)) return false
            return msgs.length >= compCfg.minMessageCount
          })
          .sort((a, b) => b[1].length - a[1].length)
          .slice(0, compCfg.maxMembers)

        memberMessages = rankedSenders.reduce((sum, [, msgs]) => sum + msgs.length, 0)
        emitStage('cleaning_noise', 5, '正在批量清洗刷屏与无效消息…', 78)

        const eligibleMembersSummary: NonNullable<
          GroupMemoryExtractPreflight['comprehensiveSummary']
        >['eligibleMembers'] = []

        // 1) 若开启同时提炼本群公共记忆
        let groupCandidateCount = 0
        if (compCfg.includeGroupMemory) {
          const groupScope = {
            accountKey: ctx.accountKey,
            conversationKey: request.conversationKey,
            subject: { type: 'group' as const }
          }
          const groupEntries = this.deps.store.listEntries(groupScope, {
            nowMs: preflightStartedAt
          })
          const groupStates = this.deps.store.listMessageProcessStates({
            accountKey: ctx.accountKey,
            conversationKey: request.conversationKey,
            targetSubject: GROUP_MEMORY_GROUP_SUBJECT_ID
          })
          const groupPipeline = runLocalRefinementPipeline({
            messages: scan.messages.filter(access.forTarget().permits),
            existingEntries: groupEntries,
            existingStates: groupStates,
            strategy: effective.strategy,
            smartSelectBudget: Math.max(40, effective.smartSelectBudget),
            startMs,
            endMs,
            forceReanalyze: request.forceReanalyze,
            excludedUnitIds
          })
          groupCandidateCount = groupPipeline.selectedUnits.length
          alreadyAnalyzedCount += groupPipeline.alreadyAnalyzedMessages.length
          filteredMessages +=
            scan.messages.length -
            groupPipeline.memberTotalMessages +
            groupPipeline.filteredOutMessages.length
          validCandidates += groupPipeline.validCandidates.length
          previewSelectedUnits.push(...groupPipeline.selectedUnits)

          const groupAllowed = this.resolveAllowedKinds({ type: 'group' }, effective)
          const gBatches = buildDynamicTokenBatches(
            groupPipeline.selectedUnits,
            dynamicBatchTokenBudget
          )
          for (let i = 0; i < gBatches.length; i += 1) {
            targetBatches.push({
              batchId: `group-b${i + 1}`,
              subject: { type: 'group' },
              targetDisplayName: `${groupName}（本群公共记忆）`,
              allowedKinds: groupAllowed,
              units: gBatches[i]
            })
          }
          deferredUnitsByTarget.push({
            targetSubject: GROUP_MEMORY_GROUP_SUBJECT_ID,
            units: groupPipeline.deferredUnits
          })
          filteredMessagesByTarget.push({
            targetSubject: GROUP_MEMORY_GROUP_SUBJECT_ID,
            messages: groupPipeline.filteredOutMessages
          })
        }

        emitStage('scoring_value', 7, '正在按成员进行价值评分与时间分层…', 85)

        // 2) 逐个达标成员在内存中运行四层预处理并建立各自独立的批次
        for (const [sid, msgs] of rankedSenders) {
          const memberSubject: GroupMemorySubject = { type: 'member', senderId: sid }
          const memberScope = {
            accountKey: ctx.accountKey,
            conversationKey: request.conversationKey,
            subject: memberSubject
          }
          const memberEntries = this.deps.store.listEntries(memberScope, {
            nowMs: preflightStartedAt
          })
          const memberStates = this.deps.store.listMessageProcessStates({
            accountKey: ctx.accountKey,
            conversationKey: request.conversationKey,
            senderId: sid,
            targetSubject: sid
          })
          const memberPipeline = runLocalRefinementPipeline({
            messages: msgs.filter(access.forTarget(sid).permits),
            existingEntries: memberEntries,
            existingStates: memberStates,
            strategy: effective.strategy,
            smartSelectBudget: effective.smartSelectBudget,
            startMs,
            endMs,
            forceReanalyze: request.forceReanalyze,
            excludedUnitIds
          })

          alreadyAnalyzedCount += memberPipeline.alreadyAnalyzedMessages.length
          filteredMessages +=
            msgs.length -
            memberPipeline.memberTotalMessages +
            memberPipeline.filteredOutMessages.length
          validCandidates += memberPipeline.validCandidates.length
          previewSelectedUnits.push(...memberPipeline.selectedUnits)

          const displayName =
            memberDirectory.get(sid)?.displayName || msgs[0]?.senderName || sid.slice(0, 10)
          eligibleMembersSummary.push({
            senderId: sid,
            displayName,
            messageCount: msgs.length,
            validCandidateCount: memberPipeline.validCandidates.length,
            selectedCount: memberPipeline.selectedUnits.length
          })

          const memberAllowed = this.resolveAllowedKinds(memberSubject, effective)
          const mBatches = buildDynamicTokenBatches(
            memberPipeline.selectedUnits,
            dynamicBatchTokenBudget
          )
          for (let i = 0; i < mBatches.length; i += 1) {
            targetBatches.push({
              batchId: `${sid}-b${i + 1}`,
              subject: memberSubject,
              targetDisplayName: displayName,
              allowedKinds: memberAllowed,
              units: mBatches[i]
            })
          }
          deferredUnitsByTarget.push({
            targetSubject: sid,
            units: memberPipeline.deferredUnits
          })
          filteredMessagesByTarget.push({
            targetSubject: sid,
            messages: memberPipeline.filteredOutMessages
          })
        }

        comprehensiveSummary = {
          eligibleMembers: eligibleMembersSummary,
          includeGroupMemory: compCfg.includeGroupMemory,
          groupCandidateCount
        }
      } else {
        // 单成员提炼或本群公共记忆提炼
        memberMessages = scan.messages.length
        emitStage('cleaning_noise', 5, '正在清洗重复、刷屏与低价值应答…', 76)

        const targetSubject = senderId || GROUP_MEMORY_GROUP_SUBJECT_ID
        const scope = {
          accountKey: ctx.accountKey,
          conversationKey: request.conversationKey,
          subject: request.subject
        }
        const existingEntries = this.deps.store.listEntries(scope, { nowMs: preflightStartedAt })
        const existingStates = this.deps.store.listMessageProcessStates({
          accountKey: ctx.accountKey,
          conversationKey: request.conversationKey,
          senderId,
          targetSubject
        })

        emitStage('deduping_coalescing', 6, '正在合并连续碎片消息并去重…', 82)
        const localResult = runLocalRefinementPipeline({
          messages: scan.messages.filter(access.forTarget(senderId).permits),
          existingEntries,
          existingStates,
          strategy: effective.strategy,
          smartSelectBudget: effective.smartSelectBudget,
          startMs,
          endMs,
          forceReanalyze: request.forceReanalyze,
          excludedUnitIds
        })

        alreadyAnalyzedCount = localResult.alreadyAnalyzedMessages.length
        filteredMessages =
          scan.messages.length -
          localResult.memberTotalMessages +
          localResult.filteredOutMessages.length
        validCandidates = localResult.validCandidates.length
        previewSelectedUnits = localResult.selectedUnits

        emitStage('scoring_value', 7, '已完成信息价值评分…', 87)
        emitStage('stratifying_topics', 8, '已完成时间分层与主题代表选取…', 91)

        const allowedKinds = this.resolveAllowedKinds(request.subject, effective)
        const rawBatches = buildDynamicTokenBatches(
          localResult.selectedUnits,
          dynamicBatchTokenBudget
        )
        const targetMemberId =
          request.subject.type === 'member' ? request.subject.senderId : undefined
        let resolvedMemberName = targetMemberId
          ? memberDirectory.get(targetMemberId)?.displayName
          : undefined
        if (targetMemberId && !resolvedMemberName && this.deps.reader.resolveMemberProfiles) {
          const profiles = await this.deps.reader
            .resolveMemberProfiles(request.conversationKey, [targetMemberId])
            .catch(() => [])
          resolvedMemberName = profiles[0]?.displayName
        }
        const scannedSenderName = targetMemberId
          ? scan.messages.find(
              (m) =>
                m.senderId === targetMemberId && m.senderName && m.senderName !== targetMemberId
            )?.senderName
          : undefined
        const hintName =
          request.targetDisplayNameHint && request.targetDisplayNameHint !== '群成员'
            ? request.targetDisplayNameHint
            : undefined
        const targetName =
          request.subject.type === 'group'
            ? `${groupName}（本群公共记忆）`
            : resolvedMemberName ||
              scannedSenderName ||
              hintName ||
              `群成员 (${request.subject.senderId.slice(0, 8)})`

        for (let i = 0; i < rawBatches.length; i += 1) {
          targetBatches.push({
            batchId: `${targetSubject}-b${i + 1}`,
            subject: request.subject,
            targetDisplayName: targetName,
            allowedKinds,
            units: rawBatches[i]
          })
        }
        deferredUnitsByTarget.push({ targetSubject, units: localResult.deferredUnits })
        filteredMessagesByTarget.push({
          targetSubject,
          messages: localResult.filteredOutMessages
        })

        // 持久化有界轻量候选缓存（超过上限时仅存高分分层代表，杜绝 10 万条大群序列化撑大堆内存）
        if (!options?.signal?.aborted) {
          const cacheCompleteForFull =
            localResult.validCandidates.length <= MAX_CACHED_CANDIDATE_UNITS
          const boundedUnits = cacheCompleteForFull
            ? localResult.validCandidates
            : [...localResult.validCandidates]
                .sort((a, b) => b.score - a.score || b.sentAtMs - a.sentAtMs)
                .slice(0, MAX_CACHED_CANDIDATE_UNITS)
                .sort((a, b) => a.sentAtMs - b.sentAtMs)

          const tailFloorMs = Math.max(startMs, scan.highWaterMs - 5_000)
          const tailFingerprints: string[] = []
          for (let idx = scan.messages.length - 1; idx >= 0; idx -= 1) {
            const m = scan.messages[idx]
            if (m.sentAtMs < tailFloorMs) break
            tailFingerprints.push(`${m.anchorMessageId}:${m.sourceFingerprint}`)
          }

          const cachePayload: CachedPreflightPayload = {
            settingsVersion: access.version,
            dedupedUnits: boundedUnits,
            cacheCompleteForFull,
            tailFingerprints,
            alreadyAnalyzedCount,
            participantCount,
            sourcePath,
            coverageGaps
          }
          const cacheNow = this.nowMs()
          this.deps.store.savePreflightCache({
            cacheKey,
            accountKey: ctx.accountKey,
            conversationKey: request.conversationKey,
            scopeMode,
            subjectId: subjectKeyId,
            rangePreset: effective.rangePreset,
            startMs,
            endMs,
            sourceHighWaterMs: scan.highWaterMs,
            lastCursorJson: JSON.stringify({ highWaterMs: scan.highWaterMs }),
            scannedCount: scannedMessages,
            groupTotalCount: totalMessages ?? scannedMessages,
            memberTotalCount: memberMessages,
            filteredCount: filteredMessages,
            validCandidateCount: validCandidates,
            stage: 'ready',
            unitsJson: JSON.stringify(cachePayload),
            completedAtMs: cacheNow,
            updatedAtMs: cacheNow
          })
          cacheUpdatedAtMs = cacheNow
        }
      }
    }

    emitStage('estimating_tokens', 9, '正在估算模型上下文与 Token 消耗…', 96, fromCache)

    const resolvedMaxCalls = this.resolveCallBudgetLimit(
      request,
      effective,
      targetBatches.length +
        (request.summarize
          ? new Set(targetBatches.map((b) => buildSubjectKey(b.subject).subjectId)).size
          : 0)
    )
    const plannedBatches = targetBatches.slice(0, resolvedMaxCalls)
    const plannedUnits = plannedBatches.flatMap((b) => b.units)
    const totalDeferredCount = deferredUnitsByTarget.reduce((s, d) => s + d.units.length, 0)
    const remainingUnanalyzedCount =
      totalDeferredCount + Math.max(0, previewSelectedUnits.length - plannedUnits.length)

    const systemTokens =
      estimateTextTokens(GROUP_MEMORY_EXTRACT_SYSTEM_PROMPT) +
      estimateTextTokens(effective.customPrompt) +
      180
    const summaryCalls = request.summarize
      ? Math.min(
          Math.max(0, resolvedMaxCalls - targetBatches.length),
          new Set(targetBatches.map((b) => buildSubjectKey(b.subject).subjectId)).size
        )
      : 0
    const summaryBudget = profileBudget(
      scopeMode === 'comprehensive' ? { density: '深度' } : effective.atlas,
      scopeMode === 'group'
    )
    const estimatedInputTokens =
      summaryCalls * (summaryBudget.input + 600) +
      plannedBatches.reduce(
        (sum, batch) =>
          sum + systemTokens + batch.units.reduce((bSum, u) => bSum + u.estimatedTokens, 0),
        0
      )
    const estimatedCalls = plannedBatches.length + summaryCalls
    const estimatedOutputTokens = plannedBatches.length * 450 + summaryCalls * summaryBudget.output
    const estimatedCostLabel = formatEstimatedCostLabel({
      inputTokens: estimatedInputTokens,
      outputTokens: estimatedOutputTokens,
      destination
    })
    const estimatedDurationSec = Math.max(1, estimatedCalls * 12)

    const aliasMap = new Map<string, string>()
    let aliasIdx = 1
    const resolveAlias = (id: string): string => {
      const hit = aliasMap.get(id)
      if (hit) return hit
      const val = `p${aliasIdx}`
      aliasIdx += 1
      aliasMap.set(id, val)
      return val
    }
    if (senderId) resolveAlias(senderId)

    const previewCandidates = toPreflightCandidates(plannedUnits.slice(0, 200), resolveAlias)

    if (targetBatches.length > resolvedMaxCalls) {
      coverageGaps.push(
        `当前设定最多调用 ${resolvedMaxCalls} 次 AI，计划内剩余消息将在达到预算上限时自动暂停并支持追加预算继续`
      )
    }

    const primaryBatchMemberName =
      request.subject.type === 'member' ? targetBatches[0]?.targetDisplayName : undefined
    const fallbackHintName =
      request.targetDisplayNameHint && request.targetDisplayNameHint !== '群成员'
        ? request.targetDisplayNameHint
        : undefined
    const targetDisplayName =
      scopeMode === 'comprehensive'
        ? `${groupName} · 全群综合（${comprehensiveSummary?.eligibleMembers.length ?? 0} 位达标成员${comprehensiveSummary?.includeGroupMemory ? ' + 本群公共' : ''}）`
        : request.subject.type === 'group'
          ? `${groupName} · 本群公共记忆`
          : memberDirectory.get(request.subject.senderId)?.displayName ||
            primaryBatchMemberName ||
            fallbackHintName ||
            `群成员 (${request.subject.senderId.slice(0, 8)})`

    const allowedKinds = this.resolveAllowedKinds(request.subject, effective)
    const resumableScope = {
      accountKey: ctx.accountKey,
      conversationKey: request.conversationKey,
      subject: request.subject
    }

    if (access.version !== this.deps.store.getSettingsVersion(ctx.accountKey)) {
      throw new Error('提炼设置已更改，请重新预检')
    }
    emitStage('building_plan', 10, '本地预检完成', 100, fromCache)

    const preflight: GroupMemoryExtractPreflight = {
      accountKey: ctx.accountKey,
      conversationKey: request.conversationKey,
      groupName,
      targetDisplayName,
      subject: request.subject,
      scopeMode,
      strategy: effective.strategy,
      depth: effective.depth,
      rangePreset: effective.rangePreset,
      startMs,
      endMs,
      allowedKinds,
      refineTopics: effective.refineTopics,
      groupRefineTopics: effective.groupRefineTopics,
      customPrompt: effective.customPrompt,
      limit: GROUP_MEMORY_DEPTH_LIMITS[effective.depth],
      groupTotalMessages: Math.max(totalMessages ?? 0, scannedMessages, memberMessages),
      memberTotalMessages: memberMessages,
      alreadyAnalyzedCount,
      filteredOutCount: filteredMessages,
      validCandidateCount: validCandidates,
      selectedForAiCount: plannedUnits.length,
      remainingUnanalyzedCount,
      scannedMessages,
      eligibleTextCount: memberMessages,
      cappedAt: effective.strategy === 'smart' ? effective.smartSelectBudget : validCandidates,
      truncated: remainingUnanalyzedCount > 0,
      participantCount,
      estimatedBatches: plannedBatches.length,
      estimatedInputTokens,
      estimatedOutputTokens,
      estimatedCalls,
      maxAiCallsPerRun: resolvedMaxCalls,
      dynamicBatchTokenBudget,
      estimatedCostLabel,
      estimatedDurationSec,
      sourcePath,
      coverageGaps,
      statsFreshness: 'fresh',
      destination,
      fromCache,
      cacheUpdatedAtMs,
      ...(comprehensiveSummary ? { comprehensiveSummary } : {}),
      samplePayloads: previewCandidates.slice(0, 3).map((item) => ({
        authorAlias: item.authorAlias,
        at: item.atLabel,
        text: item.text
      })),
      previewCandidates,
      resumableTask: this.deps.store.getLatestResumableTask(resumableScope)
    }

    return {
      preflight,
      effective,
      scopeMode,
      targetBatches,
      deferredUnitsByTarget,
      filteredMessagesByTarget
    }
  }

  async preflight(
    request: GroupMemoryExtractRequest,
    options?: {
      taskId?: string
      signal?: AbortSignal
      onPreflightProgress?: (progress: GroupMemoryPreflightProgress) => void
    }
  ): Promise<GroupMemoryExtractPreflight> {
    const plan = await this.compilePlan(request, options)
    return plan.preflight
  }

  /** 同群串行提炼：支持自动连续多批执行、每批实时入库刷新、全群综合提炼、断点续跑与异常熔断保护。 */
  async run(
    request: GroupMemoryExtractRequest,
    externalTaskId?: string,
    options?: {
      precompiledPlan?: CompiledExtractionPlan
      prior?: GroupMemoryBackgroundTask
      onMeter?: (calls: number, tokens: number, diagnostics: GroupMemoryTaskDiagnostics) => void
      deferSummaries?: boolean
      initialPendingBatches?: PlannedTargetBatch[]
      onBatchCommitted?: (snapshot: {
        taskId: string
        processedBatches: number
        totalBatches: number
        analyzedMessages: number
        plannedMessages: number
        remainingMessages: number
        createdCount: number
        updatedCount: number
        evolvedCount: number
        duplicateCount: number
        conflictCount: number
        newTagCount: number
        callsUsed: number
        tokensUsed: number
        diagnostics: GroupMemoryTaskDiagnostics
        remainingBatches: PlannedTargetBatch[]
        failedBatches: PlannedTargetBatch[]
      }) => void
    }
  ): Promise<GroupMemoryExtractResult> {
    const previousLock = this.groupLocks.get(request.conversationKey) ?? Promise.resolve()
    let releaseLock!: () => void
    const currentLock = new Promise<void>((resolve) => {
      releaseLock = resolve
    })
    const chained = previousLock.then(() => currentLock)
    this.groupLocks.set(request.conversationKey, chained)

    await previousLock
    try {
      return await this.executeSerial(request, externalTaskId, options)
    } finally {
      releaseLock()
      if (this.groupLocks.get(request.conversationKey) === chained) {
        this.groupLocks.delete(request.conversationKey)
      }
    }
  }

  private async executeSerial(
    request: GroupMemoryExtractRequest,
    externalTaskId?: string,
    options?: {
      precompiledPlan?: CompiledExtractionPlan
      prior?: GroupMemoryBackgroundTask
      onMeter?: (calls: number, tokens: number, diagnostics: GroupMemoryTaskDiagnostics) => void
      deferSummaries?: boolean
      initialPendingBatches?: PlannedTargetBatch[]
      onBatchCommitted?: (snapshot: {
        taskId: string
        processedBatches: number
        totalBatches: number
        analyzedMessages: number
        plannedMessages: number
        remainingMessages: number
        createdCount: number
        updatedCount: number
        evolvedCount: number
        duplicateCount: number
        conflictCount: number
        newTagCount: number
        callsUsed: number
        tokensUsed: number
        diagnostics: GroupMemoryTaskDiagnostics
        remainingBatches: PlannedTargetBatch[]
        failedBatches: PlannedTargetBatch[]
      }) => void
    }
  ): Promise<GroupMemoryExtractResult> {
    const taskId = request.resumeTaskId || externalTaskId || randomUUID()
    const startedAt = this.nowMs()
    const scopeMode: GroupMemoryRefineScopeMode =
      request.scopeMode ?? (request.subject.type === 'group' ? 'group' : 'member')

    const ctx = this.deps.identity.getCurrentContext()
    if (!ctx) {
      return this.emptyResult(taskId, 'blocked', 'smart', startedAt, '尚未连接微信账号')
    }

    this.deps.identity.assertStandardGroupConversation(request.conversationKey)
    const senderId =
      scopeMode === 'member' && request.subject.type === 'member'
        ? request.subject.senderId
        : undefined
    const effective = this.deps.store.getEffectiveSettings(
      ctx.accountKey,
      request.conversationKey,
      senderId,
      request.override
    )

    if (!effective.canExtract) {
      return this.emptyResult(
        taskId,
        'blocked',
        effective.strategy,
        startedAt,
        effective.excludeFromAnalysis ? '该成员已设为不分析' : '当前群记忆未开启'
      )
    }

    const primaryAllowedKinds = this.resolveAllowedKinds(request.subject, effective)
    if (scopeMode !== 'comprehensive' && primaryAllowedKinds.length === 0) {
      return this.emptyResult(
        taskId,
        'blocked',
        effective.strategy,
        startedAt,
        '当前未勾选任何可提炼的记忆模块'
      )
    }

    const destination = this.deps.ai.describeDestination(effective.extractProvider)
    if (!destination.configured) {
      return this.emptyResult(
        taskId,
        'blocked',
        effective.strategy,
        startedAt,
        '尚未配置可用的 AI 模型'
      )
    }

    const controller = new AbortController()
    this.activeControllers.set(taskId, controller)
    this.pausedTasks.delete(taskId)
    const initialGeneration = ctx.generation
    const limit = GROUP_MEMORY_DEPTH_LIMITS[effective.depth]
    const modelKey = `${destination.providerId || 'default'}::${destination.modelId || 'default'}`
    const { subjectType, subjectId } = buildSubjectKey(request.subject)
    const prior = options?.prior
    const diagnostics = structuredClone(prior?.diagnostics ?? createEmptyTaskDiagnostics())
    delete diagnostics.autoPauseReason
    if (diagnostics.reservedTokens) {
      diagnostics.unknownCalls = (diagnostics.unknownCalls ?? 0) + 1
      diagnostics.estimatedTokens = (diagnostics.estimatedTokens ?? 0) + diagnostics.reservedTokens
      diagnostics.reservedTokens = 0
    }

    const isStaleOrAborted = (): boolean => {
      if (controller.signal.aborted) return true
      const latestCtx = this.deps.identity.getCurrentContext()
      if (
        !latestCtx ||
        latestCtx.accountKey !== ctx.accountKey ||
        latestCtx.generation !== initialGeneration
      ) {
        return true
      }
      // 仅当群开关被关闭或当前目标成员被禁用时才中止，不再因不相关的 settingsVersion 自增误杀后台任务。
      const latestSettings = this.deps.store.getEffectiveSettings(
        ctx.accountKey,
        request.conversationKey,
        senderId,
        request.override
      )
      return !latestSettings.canExtract
    }

    let callsUsed = 0
    let tokensUsed = 0
    let processedBatches = 0
    let totalBatches = 0
    let skippedBatches = 0
    let createdCount = 0
    let updatedCount = 0
    let evolvedCount = 0
    let duplicateCount = 0
    let conflictCount = 0
    let newTagCount = 0
    let droppedCount = 0
    let analyzedMessages = 0
    let plannedMessages = 0
    let maxCalls = effective.maxAiCallsPerRun
    const createdEntryIds: string[] = []

    const emit = (
      phase: GroupMemoryExtractProgress['phase'],
      phaseLabel: string,
      error?: string
    ): void => {
      const elapsedMs = Math.max(0, this.nowMs() - startedAt)
      const estimatedRemainingMs =
        analyzedMessages > 0 && plannedMessages > analyzedMessages && elapsedMs > 200
          ? Math.round((elapsedMs / analyzedMessages) * (plannedMessages - analyzedMessages))
          : null
      this.deps.onProgress?.({
        taskId,
        conversationKey: request.conversationKey,
        phase,
        phaseLabel,
        processedBatches,
        totalBatches,
        analyzedMessages,
        plannedMessages,
        remainingMessages: Math.max(0, plannedMessages - analyzedMessages),
        elapsedMs,
        estimatedRemainingMs,
        callsUsed,
        maxCalls,
        tokensUsed,
        skippedBatches,
        createdCount,
        updatedCount,
        evolvedCount,
        duplicateCount,
        conflictCount,
        droppedCount,
        diagnostics: { ...diagnostics, filterReasons: { ...diagnostics.filterReasons } },
        ...(error ? { error } : {})
      })
    }

    try {
      emit('reading_history', '正在准备待提炼候选队列…')
      const plan =
        options?.precompiledPlan ??
        (prior?.preflight && options?.initialPendingBatches
          ? {
              preflight: prior.preflight,
              targetBatches: options.initialPendingBatches,
              deferredUnitsByTarget: [],
              filteredMessagesByTarget: []
            }
          : await this.compilePlan(request, { taskId, signal: controller.signal }))

      if (isStaleOrAborted()) {
        return this.cancelledResult(
          taskId,
          effective.strategy,
          startedAt,
          plan.preflight.scannedMessages
        )
      }

      const preflight = plan.preflight
      diagnostics.rawScannedCount = preflight.scannedMessages
      diagnostics.preliminaryFilteredCount = preflight.memberTotalMessages

      // 落盘过滤态与暂留态（按各自的 targetSubject 严格隔离，绝不误标 analyzed）
      const markTime = this.nowMs()
      const preStateUpdates: MessageProcessStateRecord[] = []
      for (const grp of plan.filteredMessagesByTarget) {
        for (const msg of grp.messages) {
          preStateUpdates.push({
            accountKey: ctx.accountKey,
            conversationKey: request.conversationKey,
            targetSubject: grp.targetSubject,
            senderId: msg.senderId,
            messageId: msg.anchorMessageId,
            contentHash: msg.sourceFingerprint,
            sentAtMs: msg.sentAtMs,
            strategy: effective.strategy,
            promptVersion: GROUP_MEMORY_PROMPT_VERSION,
            modelKey,
            status: 'filtered',
            lastRunId: taskId,
            updatedAtMs: markTime
          })
        }
      }
      for (const grp of plan.deferredUnitsByTarget) {
        for (const unit of grp.units) {
          for (const msg of unit.sourceMessages) {
            preStateUpdates.push({
              accountKey: ctx.accountKey,
              conversationKey: request.conversationKey,
              targetSubject: grp.targetSubject,
              senderId: msg.senderId,
              messageId: msg.anchorMessageId,
              contentHash: msg.sourceFingerprint,
              sentAtMs: msg.sentAtMs,
              strategy: effective.strategy,
              promptVersion: GROUP_MEMORY_PROMPT_VERSION,
              modelKey,
              status: 'pending_ai',
              lastRunId: taskId,
              updatedAtMs: markTime
            })
          }
        }
      }
      this.deps.store.upsertMessageProcessStates(preStateUpdates)

      const queue: PlannedTargetBatch[] = options?.initialPendingBatches
        ? [...options.initialPendingBatches]
        : [...plan.targetBatches]

      const targets = new Map(
        queue.map((batch) => [buildSubjectKey(batch.subject).subjectId, batch.subject])
      )
      totalBatches = queue.length
      maxCalls =
        prior?.maxCalls ??
        this.resolveCallBudgetLimit(
          request,
          effective,
          totalBatches + (request.summarize ? targets.size : 0)
        )
      const maxTotalTokens = prior
        ? prior.maxTokens
        : (request.override?.taskBudget?.maxTotalTokens ??
            effective.taskBudget.maxTotalTokens ??
            null)
          ? Number(
              request.override?.taskBudget?.maxTotalTokens ?? effective.taskBudget.maxTotalTokens
            ) + (request.additionalTokens ?? 0)
          : null

      plannedMessages = queue.reduce((sum, b) => sum + b.units.length, 0)
      diagnostics.submittedToAiCount = Math.max(diagnostics.submittedToAiCount, plannedMessages)
      if (request.summarize && !diagnostics.summaries) {
        diagnostics.summaries = [...targets.values()]
        diagnostics.summaryTotal = targets.size
        diagnostics.summariesDone = 0
      }
      const checkpoint = () =>
        options?.onMeter?.(callsUsed, tokensUsed, structuredClone(diagnostics))
      const exhausted = () => callsUsed + (prior?.callsUsed ?? 0) >= maxCalls
      const budgetError = new Error('剩余预算不足')
      const metered: GroupMemoryAIAdapter = {
        describeDestination: (selection) => this.deps.ai.describeDestination(selection),
        chat: async (input) => {
          const reserve =
            input.messages.reduce((n, m) => n + estimateTextTokens(m.content) + 8, 0) +
            Math.max(
              input.outputReserve ?? 1200,
              this.deps.ai.describeDestination(input.selection).outputReserveTokens ?? 0
            )
          diagnostics.nextTokens = reserve
          if (
            exhausted() ||
            (maxTotalTokens != null &&
              tokensUsed + (prior?.tokensUsed ?? 0) + reserve > maxTotalTokens)
          ) {
            checkpoint()
            throw budgetError
          }
          if (isStaleOrAborted() || this.pausedTasks.has(taskId)) throw budgetError
          callsUsed++
          diagnostics.aiActualCalls = (prior?.callsUsed ?? 0) + callsUsed
          diagnostics.reservedTokens = reserve
          checkpoint()
          let response: Awaited<ReturnType<GroupMemoryAIAdapter['chat']>>
          try {
            response = await this.deps.ai.chat(input)
          } catch (err) {
            response = {
              success: false,
              error: err instanceof Error ? err.message : '模型调用失败'
            }
          }
          const u = response.usage
          const total =
            u?.total ?? (u?.input != null && u.output != null ? u.input + u.output : undefined)
          const valid = total != null && Number.isSafeInteger(total) && total > 0
          const used = valid
            ? total
            : Math.max(
                reserve,
                (Number.isSafeInteger(u?.input) ? u!.input! : 0) +
                  (Number.isSafeInteger(u?.output)
                    ? u!.output!
                    : estimateTextTokens(response.data ?? ''))
              )
          tokensUsed += used
          diagnostics.reservedTokens = 0
          if (valid && !u?.estimated)
            diagnostics.measuredTokens = (diagnostics.measuredTokens ?? 0) + used
          else {
            diagnostics.estimatedTokens = (diagnostics.estimatedTokens ?? 0) + used
            if (!valid) diagnostics.unknownCalls = (diagnostics.unknownCalls ?? 0) + 1
          }
          checkpoint()
          return response
        }
      }

      const deferredUnitCount = plan.deferredUnitsByTarget.reduce(
        (sum, g) => sum + g.units.length,
        0
      )

      if (queue.length === 0 && !diagnostics.summaries?.length) {
        diagnostics.frontendVisibleCount = this.deps.store.listEntries(
          {
            accountKey: ctx.accountKey,
            conversationKey: request.conversationKey,
            subject: request.subject
          },
          { nowMs: this.nowMs() }
        ).length
        emit('completed', '没有新增待分析消息，无需调用模型')
        return {
          taskId,
          status: 'completed',
          strategy: effective.strategy,
          scopeMode,
          createdCount: 0,
          updatedCount: 0,
          evolvedCount: 0,
          duplicateCount: 0,
          conflictCount: 0,
          newTagCount: 0,
          skippedBatches: preflight.alreadyAnalyzedCount > 0 ? 1 : 0,
          droppedCount: 0,
          scannedMessages: preflight.scannedMessages,
          memberTotalMessages: preflight.memberTotalMessages,
          filteredOutCount: preflight.filteredOutCount,
          validCandidateCount: preflight.validCandidateCount,
          eligibleTextCount: preflight.eligibleTextCount,
          selectedForAiCount: 0,
          remainingUnanalyzedCount: deferredUnitCount,
          aiCallsUsed: 0,
          tokensUsed: 0,
          durationMs: this.nowMs() - startedAt,
          truncated: deferredUnitCount > 0,
          canResume: deferredUnitCount > 0,
          createdEntryIds: [],
          diagnostics
        }
      }

      const persistLegacyTask = (
        status: 'running' | 'paused' | 'completed' | 'cancelled' | 'error',
        remaining: PlannedTargetBatch[],
        failed: PlannedTargetBatch[],
        errorMessage?: string
      ): void => {
        const pendingIds = remaining
          .flatMap((b) => b.units)
          .flatMap((u) => u.sourceMessages.map((m) => m.anchorMessageId))
        this.deps.store.saveExtractTask({
          taskId,
          accountKey: ctx.accountKey,
          conversationKey: request.conversationKey,
          subjectType,
          subjectId,
          strategy: effective.strategy,
          rangePreset: effective.rangePreset,
          startMs: preflight.startMs,
          endMs: preflight.endMs,
          modelKey,
          promptVersion: GROUP_MEMORY_PROMPT_VERSION,
          status,
          callsUsed,
          maxCalls,
          tokensUsed,
          processedBatches,
          totalBatches,
          pendingMessageIds: pendingIds,
          failedBatches: failed.map((b) =>
            b.units.flatMap((u) => u.sourceMessages.map((m) => m.anchorMessageId))
          ),
          summary: diagnostics as unknown as Record<string, unknown>,
          errorMessage,
          createdAtMs: startedAt,
          updatedAtMs: this.nowMs()
        })
      }

      persistLegacyTask('running', queue, [])

      const failedBatches: PlannedTargetBatch[] = []
      let pausedByUser = false
      let pausedByBudget = false
      let fatalError: string | undefined
      let autoProtectedPauseReason: string | undefined

      // 连续异常与连续零产出熔断计数器
      let consecutiveParseFailures = 0
      let consecutiveAllFilteredBatches = 0
      let consecutiveLegalEmptyBatches = 0
      const maxRetries = effective.taskBudget.maxRetriesPerBatch
      const intervalMs = effective.taskBudget.requestIntervalMs
      const isLongTask = totalBatches >= 5

      let access = this.messageAccess(ctx.accountKey, request.conversationKey)
      let retriesUsed = 0
      batches: while (queue.length > 0) {
        if (isStaleOrAborted()) {
          persistLegacyTask('cancelled', queue, failedBatches)
          emit('cancelled', '提炼已取消，已保留已完成批次的结果')
          return this.buildFinalResult({
            taskId,
            status: 'cancelled',
            strategy: effective.strategy,
            scopeMode,
            startedAt,
            preflight,
            createdCount,
            updatedCount,
            evolvedCount,
            duplicateCount,
            conflictCount,
            newTagCount,
            skippedBatches,
            droppedCount,
            analyzedMessages,
            remainingQueueUnitsCount:
              queue.reduce((s, b) => s + b.units.length, 0) +
              failedBatches.reduce((s, b) => s + b.units.length, 0),
            deferredUnitCount,
            callsUsed,
            tokensUsed,
            createdEntryIds,
            diagnostics
          })
        }

        if (this.pausedTasks.has(taskId)) {
          pausedByUser = true
          break
        }
        const pending = queue.shift()!
        let attempt = retriesUsed
        retriesUsed = 0
        const batchSubject = pending.subject
        const batchTargetSubjectKey =
          batchSubject.type === 'group' ? GROUP_MEMORY_GROUP_SUBJECT_ID : batchSubject.senderId
        const batchScope = {
          accountKey: ctx.accountKey,
          conversationKey: request.conversationKey,
          subject: batchSubject
        }

        const targetPrefix = scopeMode === 'comprehensive' ? `[${pending.targetDisplayName}] ` : ''
        emit(
          'extracting',
          `${targetPrefix}正在提炼第 ${(prior?.processedBatches ?? 0) + processedBatches + 1} / ${Math.max(prior?.totalBatches ?? 0, (prior?.processedBatches ?? 0) + totalBatches)} 批消息…`
        )

        const targetMember = batchSubject.type === 'member' ? batchSubject.senderId : undefined
        if (access.version !== this.deps.store.getSettingsVersion(ctx.accountKey)) {
          access = this.messageAccess(ctx.accountKey, request.conversationKey)
        }
        let policy = access.forTarget(targetMember)
        const { allowSlang, permits } = policy
        // 旧检查点可能把已撤回授权的消息和普通上下文合在一个单元，连同证据一起重建。
        const currentUnits = pending.units.flatMap((unit) => {
          const messages = unit.sourceMessages.filter(permits)
          if (!messages.length) return []
          if (messages.length === unit.sourceMessages.length) return permits(unit) ? [unit] : []
          return runLocalRefinementPipeline({
            messages,
            existingEntries: [],
            existingStates: new Map(),
            strategy: 'full',
            smartSelectBudget: messages.length,
            startMs: preflight.startMs,
            endMs: preflight.endMs
          }).selectedUnits.filter(permits)
        })
        const removed = pending.units.length - currentUnits.length
        plannedMessages -= removed
        diagnostics.submittedToAiCount -= removed
        if (!currentUnits.length) {
          totalBatches--
          continue
        }
        const currentTargetBatch = { ...pending, units: currentUnits }
        const batch = prepareExtractBatchFromUnits({
          subject: batchSubject,
          allowedKinds: currentTargetBatch.allowedKinds,
          refineTopics: effective.refineTopics,
          groupRefineTopics: effective.groupRefineTopics,
          customPrompt: effective.customPrompt,
          limit: effective.strategy === 'smart' ? limit : Math.max(limit, 10),
          startMs: preflight.startMs,
          endMs: preflight.endMs,
          units: currentUnits
        })

        const fingerprint = computeBatchFingerprint({
          accountKey: ctx.accountKey,
          conversationKey: request.conversationKey,
          subject: batchSubject,
          settingsVersion: 1,
          allowedKinds: currentTargetBatch.allowedKinds,
          limit: batch.limit,
          messageKeys: currentUnits.flatMap((unit) =>
            unit.sourceMessages.map((m) => `${m.anchorMessageId}:${m.sourceFingerprint}`)
          )
        })

        if (
          !request.forceReanalyze &&
          this.deps.store.hasCompletedBatch({
            accountKey: ctx.accountKey,
            conversationKey: request.conversationKey,
            subject: batchSubject,
            batchFingerprint: fingerprint
          })
        ) {
          skippedBatches += 1
          processedBatches += 1
          analyzedMessages += currentUnits.length
          continue
        }

        const systemPrompt =
          buildExtractSystemPrompt(batchSubject.type) +
          ' 保留有辨识度的追问、称呼、口头禅，原话用「」逐字引用，玩笑须注明群聊语境。' +
          (allowSlang
            ? '成年人群聊允许非露骨地概括黑话、BDSM 讨论与本人明确偏好，禁止据此推断性取向、性生活、关系或人格。'
            : '跳过成人话题。')
        const userPayload = buildExtractUserPayload(batch)
        let response: Awaited<ReturnType<GroupMemoryAIAdapter['chat']>> | null = null
        while (attempt <= maxRetries) {
          if (access.version !== this.deps.store.getSettingsVersion(ctx.accountKey)) {
            retriesUsed = attempt
            queue.unshift(currentTargetBatch)
            continue batches
          }
          try {
            response = await metered.chat({
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPayload }
              ],
              selection: effective.extractProvider,
              signal: controller.signal
            })
          } catch (err) {
            if (err !== budgetError) throw err
            queue.unshift(currentTargetBatch)
            pausedByUser = this.pausedTasks.has(taskId)
            pausedByBudget = !pausedByUser
            break batches
          }
          if (response.success || isStaleOrAborted()) break
          if (isContextLengthOverflowError(response) || isFatalProviderAuthOrQuotaError(response)) {
            break
          }
          if (isTransientProviderError(response) && attempt < maxRetries) {
            attempt += 1
            diagnostics.retryCount = (diagnostics.retryCount ?? 0) + 1
            await delayMs(400 * attempt, controller.signal)
            continue
          }
          break
        }

        if (isStaleOrAborted()) {
          persistLegacyTask('cancelled', [currentTargetBatch, ...queue], failedBatches)
          emit('cancelled', '提炼已取消，已保留已完成批次的结果')
          return this.buildFinalResult({
            taskId,
            status: 'cancelled',
            strategy: effective.strategy,
            scopeMode,
            startedAt,
            preflight,
            createdCount,
            updatedCount,
            evolvedCount,
            duplicateCount,
            conflictCount,
            newTagCount,
            skippedBatches,
            droppedCount,
            analyzedMessages,
            remainingQueueUnitsCount:
              currentUnits.length +
              queue.reduce((s, b) => s + b.units.length, 0) +
              failedBatches.reduce((s, b) => s + b.units.length, 0),
            deferredUnitCount,
            callsUsed,
            tokensUsed,
            createdEntryIds,
            diagnostics
          })
        }

        if (
          response?.success &&
          access.version !== this.deps.store.getSettingsVersion(ctx.accountKey)
        ) {
          access = this.messageAccess(ctx.accountKey, request.conversationKey)
          policy = access.forTarget(targetMember)
          if (
            currentUnits.some((u) => !policy.permits(u) || !u.sourceMessages.every(policy.permits))
          ) {
            // 已发出的请求保留实际费用，丢弃失去授权的返回，不自动重复扣费。
            queue.unshift(currentTargetBatch)
            pausedByUser = true
            autoProtectedPauseReason = '话题授权已更改，继续时将重新筛选本批消息'
            break
          }
        }

        // 1) 上下文超限：自动对半拆小批次重试
        if (response && !response.success && isContextLengthOverflowError(response)) {
          if (currentUnits.length > 1) {
            const mid = Math.ceil(currentUnits.length / 2)
            queue.unshift({
              ...currentTargetBatch,
              batchId: `${currentTargetBatch.batchId}-2`,
              units: currentUnits.slice(mid)
            })
            queue.unshift({
              ...currentTargetBatch,
              batchId: `${currentTargetBatch.batchId}-1`,
              units: currentUnits.slice(0, mid)
            })
            totalBatches += 1
            persistLegacyTask('running', queue, failedBatches)
            continue
          }
          failedBatches.push(currentTargetBatch)
          fatalError = response.error || '单条消息超出模型上下文上限'
          break
        }

        // 2) Provider 鉴权失败或额度耗尽：立即熔断暂停，保留全部未跑批次
        if (response && !response.success && isFatalProviderAuthOrQuotaError(response)) {
          failedBatches.push(currentTargetBatch)
          fatalError = response.error || 'AI 服务鉴权失败或额度不足，已自动暂停任务'
          diagnostics.autoPauseReason = fatalError
          break
        }

        // 3) 其他请求失败：计入 failedBatches 保留可重试状态，绝不把消息误标为 analyzed
        if (!response || !response.success || !response.data) {
          failedBatches.push(currentTargetBatch)
          fatalError = response?.error || 'AI 提炼请求超时或失败，可重试失败批次'
          if (failedBatches.length >= 2 || queue.length === 0) {
            diagnostics.autoPauseReason = fatalError
            break
          }
          continue
        }

        emit('validating', `${targetPrefix}正在校验原文证据与输出结构…`)
        const validated = validateExtractModelOutput({
          rawResponse: response.data,
          batch,
          subject: batchSubject
        })

        // 4) JSON / Schema 格式解析失败：保留在 failedBatches，连续失败熔断保护
        if (validated.parseError) {
          diagnostics.jsonParseFailCount += 1
          failedBatches.push(currentTargetBatch)
          consecutiveParseFailures += 1
          fatalError = 'AI 返回格式异常，已保留该批次供重试'
          if (consecutiveParseFailures >= 2 || totalBatches <= 2) {
            diagnostics.autoPauseReason = 'AI 连续返回无法解析的格式，已自动暂停以保护 Token'
            break
          }
          continue
        }

        consecutiveParseFailures = 0
        diagnostics.jsonParseSuccessCount += 1
        diagnostics.aiRawReturnCount += validated.rawItemCount
        diagnostics.schemaValidCount += validated.schemaValidCount
        diagnostics.evidenceValidCount += validated.evidenceValidCount
        diagnostics.filteredItemCount += validated.droppedCount
        droppedCount += validated.droppedCount
        for (const [reason, cnt] of Object.entries(validated.dropReasons)) {
          diagnostics.filterReasons[reason] = (diagnostics.filterReasons[reason] ?? 0) + cnt
        }

        // 5) 关键保护：AI 返回了候选条目（rawItemCount > 0），但全部被非安全规则过滤（如证据编号不匹配或分类全不符）！
        // 严禁将其静默吞掉标为正常完成，保留该批可重试状态并报告明确原因！
        if (validated.rawItemCount > 0 && validated.items.length === 0) {
          const onlySecurityDrops = Object.keys(validated.dropReasons).every(
            (r) =>
              r === 'privilege_injection' ||
              r === 'privacy_or_injection' ||
              r === 'prompt_injection_source'
          )
          if (!onlySecurityDrops) {
            consecutiveAllFilteredBatches += 1
            failedBatches.push(currentTargetBatch)
            autoProtectedPauseReason = `AI 返回了 ${validated.rawItemCount} 条候选，但均未通过校验：${formatFilterReasonsSummary(validated.dropReasons)}。已保留该批次并暂停，避免无效消耗 Token。`
            diagnostics.autoPauseReason = autoProtectedPauseReason
            fatalError = autoProtectedPauseReason
            if ((isLongTask && processedBatches === 0) || consecutiveAllFilteredBatches >= 1) {
              break
            }
            continue
          }
        } else {
          consecutiveAllFilteredBatches = 0
        }

        // 6) 连续合法空结果保护：长任务连续 5 批返回 {"items":[]} 时自动暂停提示检查分类配置
        if (validated.rawItemCount === 0) {
          consecutiveLegalEmptyBatches += 1
        } else {
          consecutiveLegalEmptyBatches = 0
        }

        // 7) 实时入库（每批校验通过后立即事务写入 SQLite 并通知前端刷新，不再等整个长任务结束！）
        emit('merging_memory', '正在归并本批候选和原文证据')
        const batchNow = this.nowMs()
        let batchCreated = 0
        let batchUpdated = 0
        try {
          const reducedInBatch = reduceExtractedCandidatesLocally(validated.items)
          duplicateCount += reducedInBatch.duplicateCount
          diagnostics.duplicateCount += reducedInBatch.duplicateCount

          for (const item of reducedInBatch.merged) {
            if (item.localOnly && !item.evidence.every((ev) => policy.permitsSlang(ev.senderId)))
              continue
            const outcome = this.deps.store.upsertExtractedEntry({
              localOnly: item.localOnly,
              scope: batchScope,
              kind: item.kind,
              summary: item.summary,
              references: item.references,
              evidence: item.evidence,
              suggestedTag: item.suggestedTag,
              expiresAtMs: item.expiresAtMs,
              isProposal: item.isProposal,
              needsExpiryDate: item.needsExpiryDate,
              nowMs: batchNow
            })
            if (outcome.action === 'created') {
              createdCount += 1
              batchCreated += 1
              diagnostics.dbWrittenCount += 1
              if (item.suggestedTag) newTagCount += 1
              if (outcome.entry) createdEntryIds.push(outcome.entry.id)
            } else if (outcome.action === 'evolved') {
              evolvedCount += 1
              batchCreated += 1
              diagnostics.dbWrittenCount += 1
              if (outcome.entry) createdEntryIds.push(outcome.entry.id)
            } else if (outcome.action === 'conflict') {
              conflictCount += 1
              batchCreated += 1
              diagnostics.dbWrittenCount += 1
              if (outcome.entry) createdEntryIds.push(outcome.entry.id)
            } else if (outcome.action === 'merged_evidence') {
              updatedCount += 1
              batchUpdated += 1
              diagnostics.dbWrittenCount += 1
            } else if (outcome.action === 'duplicate') {
              duplicateCount += 1
              diagnostics.duplicateCount += 1
            } else if (outcome.action === 'suppressed') {
              diagnostics.filteredItemCount += 1
              diagnostics.filterReasons.suppressed_forgotten =
                (diagnostics.filterReasons.suppressed_forgotten ?? 0) + 1
            }
          }
        } catch (dbErr) {
          failedBatches.push(currentTargetBatch)
          fatalError = `数据库写入失败：${dbErr instanceof Error ? dbErr.message : '未知存储异常'}`
          diagnostics.autoPauseReason = fatalError
          break
        }

        // 8) 仅在本批真正成功执行并完成入库后，才将该批消息在对应 targetSubject 下标为 analyzed / candidate_created！
        const candidateAnchors = new Set(
          validated.items.flatMap((it) => it.evidence.map((ev) => ev.anchorMessageId))
        )
        const analyzedUpdates: MessageProcessStateRecord[] = []
        for (const unit of currentUnits) {
          for (const msg of unit.sourceMessages) {
            analyzedUpdates.push({
              accountKey: ctx.accountKey,
              conversationKey: request.conversationKey,
              targetSubject: batchTargetSubjectKey,
              senderId: msg.senderId,
              messageId: msg.anchorMessageId,
              contentHash: msg.sourceFingerprint,
              sentAtMs: msg.sentAtMs,
              strategy: effective.strategy,
              promptVersion: GROUP_MEMORY_PROMPT_VERSION,
              modelKey,
              status: candidateAnchors.has(msg.anchorMessageId) ? 'candidate_created' : 'analyzed',
              lastRunId: taskId,
              updatedAtMs: batchNow
            })
          }
        }
        this.deps.store.upsertMessageProcessStates(analyzedUpdates)
        if (processedBatches === 0)
          this.deps.store.invalidatePreflightCache(
            ctx.accountKey,
            request.conversationKey,
            scopeMode === 'member' ? senderId : undefined
          )

        const lastSource = batch.messages[batch.messages.length - 1].source
        const batchSubjKey = buildSubjectKey(batchSubject)
        this.deps.store.recordCompletedBatch({
          accountKey: ctx.accountKey,
          conversationKey: request.conversationKey,
          subjectType: batchSubjKey.subjectType,
          subjectId: batchSubjKey.subjectId,
          settingsVersion: 1,
          batchFingerprint: fingerprint,
          lastAnchorMessageId: lastSource.anchorMessageId,
          lastSentAtMs: lastSource.sentAtMs,
          createdCount: batchCreated,
          updatedCount: batchUpdated,
          updatedAtMs: batchNow
        })

        processedBatches += 1
        analyzedMessages += currentUnits.length
        persistLegacyTask('running', queue, failedBatches)

        // 广播实时入库刷新事件，让打开中的抽屉立即显示刚生成的记忆
        if (batchCreated > 0 || batchUpdated > 0) {
          this.deps.onDataChanged?.({
            accountKey: ctx.accountKey,
            conversationKey: request.conversationKey,
            subjectType: batchSubjKey.subjectType,
            subjectId: batchSubjKey.subjectId,
            taskId,
            reason: 'batch_written'
          })
        }

        options?.onBatchCommitted?.({
          taskId,
          processedBatches,
          totalBatches,
          analyzedMessages,
          plannedMessages,
          remainingMessages:
            queue.reduce((s, b) => s + b.units.length, 0) +
            failedBatches.reduce((s, b) => s + b.units.length, 0),
          createdCount,
          updatedCount,
          evolvedCount,
          duplicateCount,
          conflictCount,
          newTagCount,
          callsUsed,
          tokensUsed,
          diagnostics: { ...diagnostics, filterReasons: { ...diagnostics.filterReasons } },
          remainingBatches: [...queue],
          failedBatches: [...failedBatches]
        })

        // 连续 5 批合法空结果且后面还有大量未跑批次时，自动暂停提醒检查配置
        if (
          consecutiveLegalEmptyBatches >= 5 &&
          queue.length > 0 &&
          diagnostics.dbWrittenCount === 0
        ) {
          pausedByUser = true
          autoProtectedPauseReason =
            '已连续分析 5 个批次均未发现符合当前分类要求的记忆，已自动暂停供你检查分类配置（也可直接点击继续运行剩余批次）。'
          diagnostics.autoPauseReason = autoProtectedPauseReason
          break
        }

        if (queue.length > 0 && intervalMs > 0) {
          await delayMs(intervalMs, controller.signal)
        }
      }

      options?.onBatchCommitted?.({
        taskId,
        processedBatches,
        totalBatches,
        analyzedMessages,
        plannedMessages,
        remainingMessages:
          queue.reduce((s, b) => s + b.units.length, 0) +
          failedBatches.reduce((s, b) => s + b.units.length, 0),
        createdCount,
        updatedCount,
        evolvedCount,
        duplicateCount,
        conflictCount,
        newTagCount,
        callsUsed,
        tokensUsed,
        diagnostics: { ...diagnostics, filterReasons: { ...diagnostics.filterReasons } },
        remainingBatches: [...queue],
        failedBatches: [...failedBatches]
      })

      // 将未轮到执行的队列单元与失败批次标记为 pending_ai，确保断点续跑绝不丢失
      const remainingQueueBatches = [...queue, ...failedBatches]
      if (remainingQueueBatches.length > 0) {
        const pendingNow = this.nowMs()
        const pendingRecords: MessageProcessStateRecord[] = []
        for (const tb of remainingQueueBatches) {
          const tKey =
            tb.subject.type === 'group' ? GROUP_MEMORY_GROUP_SUBJECT_ID : tb.subject.senderId
          for (const unit of tb.units) {
            for (const msg of unit.sourceMessages) {
              pendingRecords.push({
                accountKey: ctx.accountKey,
                conversationKey: request.conversationKey,
                targetSubject: tKey,
                senderId: msg.senderId,
                messageId: msg.anchorMessageId,
                contentHash: msg.sourceFingerprint,
                sentAtMs: msg.sentAtMs,
                strategy: effective.strategy,
                promptVersion: GROUP_MEMORY_PROMPT_VERSION,
                modelKey,
                status: 'pending_ai',
                lastRunId: taskId,
                updatedAtMs: pendingNow
              })
            }
          }
        }
        this.deps.store.upsertMessageProcessStates(pendingRecords)
      }

      const remainingQueueUnitsCount = remainingQueueBatches.reduce((s, b) => s + b.units.length, 0)
      diagnostics.frontendVisibleCount = this.deps.store.listEntries(
        {
          accountKey: ctx.accountKey,
          conversationKey: request.conversationKey,
          subject: request.subject
        },
        { nowMs: this.nowMs() }
      ).length

      let finalStatus: GroupMemoryExtractResult['status'] = 'completed'
      if (fatalError || failedBatches.length) {
        finalStatus = diagnostics.dbWrittenCount > 0 ? 'partial' : 'error'
      } else if (pausedByUser && remainingQueueUnitsCount > 0) {
        finalStatus = 'paused'
      } else if (pausedByBudget && remainingQueueUnitsCount > 0) {
        finalStatus = 'paused_budget'
      } else {
        finalStatus = 'completed'
      }

      const summaries = diagnostics.summaries
      while (!options?.deferSummaries && summaries?.length && finalStatus === 'completed') {
        if (isStaleOrAborted()) {
          finalStatus = 'cancelled'
          break
        }
        if (this.pausedTasks.has(taskId)) {
          finalStatus = 'paused'
          break
        }
        emit(
          'ai_reducing',
          '正在整理' +
            (summaries[0].type === 'group' ? '本群记忆' : '群友档案') +
            ' ' +
            ((diagnostics.summariesDone ?? 0) + 1) +
            ' / ' +
            diagnostics.summaryTotal
        )
        try {
          await organize(
            this.deps.store,
            metered,
            {
              accountKey: ctx.accountKey,
              conversationKey: request.conversationKey,
              subject: summaries[0]
            },
            this.nowMs(),
            () => !isStaleOrAborted(),
            undefined,
            controller.signal,
            this.quoteVerifier(ctx.accountKey, request.conversationKey)
          )
          summaries.shift()
          diagnostics.summariesDone = (diagnostics.summariesDone ?? 0) + 1
          checkpoint()
        } catch (err) {
          finalStatus = isStaleOrAborted()
            ? 'cancelled'
            : this.pausedTasks.has(taskId)
              ? 'paused'
              : err === budgetError
                ? 'paused_budget'
                : 'partial'
          if (finalStatus === 'partial') fatalError = '档案整理失败，已保存候选，可继续整理'
        }
      }
      persistLegacyTask(
        finalStatus === 'paused_budget' || finalStatus === 'paused'
          ? 'paused'
          : finalStatus === 'error' || finalStatus === 'partial'
            ? 'error'
            : 'completed',
        queue,
        failedBatches,
        fatalError || autoProtectedPauseReason
      )

      const finalPhaseLabel =
        finalStatus === 'paused_budget'
          ? '已达设定的任务预算上限，可追加预算继续'
          : finalStatus === 'paused'
            ? autoProtectedPauseReason || '任务已暂停，可随时从断点继续'
            : finalStatus === 'error' || finalStatus === 'partial'
              ? fatalError || '提炼遇到异常，已保留失败批次供重试'
              : diagnostics.dbWrittenCount === 0 && duplicateCount === 0
                ? `已分析 ${analyzedMessages} 条有效消息，未发现符合当前分类的长期记忆`
                : '提炼完成'

      emit(
        finalStatus === 'paused_budget' || finalStatus === 'paused'
          ? 'paused_budget'
          : finalStatus === 'error' || finalStatus === 'partial'
            ? 'error'
            : 'completed',
        finalPhaseLabel,
        fatalError || autoProtectedPauseReason
      )

      this.deps.onDataChanged?.({
        accountKey: ctx.accountKey,
        conversationKey: request.conversationKey,
        subjectType: scopeMode === 'comprehensive' ? 'all' : subjectType,
        subjectId,
        taskId,
        reason: 'task_finished'
      })

      const durationMs = this.nowMs() - startedAt
      logGroupMemoryEvent('extract_done', {
        taskId,
        strategy: effective.strategy,
        scopeMode,
        durationMs,
        scanned: preflight.scannedMessages,
        memberMsgs: preflight.memberTotalMessages,
        valid: preflight.validCandidateCount,
        calls: callsUsed,
        tokens: tokensUsed,
        rawAiItems: diagnostics.aiRawReturnCount,
        created: createdCount,
        updated: updatedCount,
        evolved: evolvedCount,
        conflicts: conflictCount,
        dropped: droppedCount,
        status: finalStatus
      })

      return this.buildFinalResult({
        taskId,
        status: finalStatus,
        strategy: effective.strategy,
        scopeMode,
        startedAt,
        preflight,
        createdCount,
        updatedCount,
        evolvedCount,
        duplicateCount,
        conflictCount,
        newTagCount,
        skippedBatches,
        droppedCount,
        analyzedMessages,
        remainingQueueUnitsCount,
        deferredUnitCount,
        callsUsed,
        tokensUsed,
        createdEntryIds,
        diagnostics,
        error: fatalError || autoProtectedPauseReason
      })
    } catch (error) {
      if (controller.signal.aborted || isStaleOrAborted()) {
        return this.cancelledResult(taskId, effective.strategy, startedAt, 0)
      }
      const message = error instanceof Error ? error.message : '提炼执行异常'
      return this.emptyResult(taskId, 'error', effective.strategy, startedAt, message)
    } finally {
      this.activeControllers.delete(taskId)
      this.pausedTasks.delete(taskId)
    }
  }

  private buildFinalResult(input: {
    taskId: string
    status: GroupMemoryExtractResult['status']
    strategy: GroupMemoryExtractResult['strategy']
    scopeMode: GroupMemoryRefineScopeMode
    startedAt: number
    preflight: GroupMemoryExtractPreflight
    createdCount: number
    updatedCount: number
    evolvedCount: number
    duplicateCount: number
    conflictCount: number
    newTagCount: number
    skippedBatches: number
    droppedCount: number
    analyzedMessages: number
    remainingQueueUnitsCount: number
    deferredUnitCount: number
    callsUsed: number
    tokensUsed: number
    createdEntryIds: string[]
    diagnostics: GroupMemoryTaskDiagnostics
    error?: string
  }): GroupMemoryExtractResult {
    const remainingUnanalyzedCount = input.deferredUnitCount + input.remainingQueueUnitsCount
    return {
      taskId: input.taskId,
      status: input.status,
      strategy: input.strategy,
      scopeMode: input.scopeMode,
      createdCount: input.createdCount,
      updatedCount: input.updatedCount,
      evolvedCount: input.evolvedCount,
      duplicateCount: input.duplicateCount,
      conflictCount: input.conflictCount,
      newTagCount: input.newTagCount,
      skippedBatches: input.skippedBatches,
      droppedCount: input.droppedCount,
      scannedMessages: input.preflight.scannedMessages,
      memberTotalMessages: input.preflight.memberTotalMessages,
      filteredOutCount: input.preflight.filteredOutCount,
      validCandidateCount: input.preflight.validCandidateCount,
      eligibleTextCount: input.preflight.eligibleTextCount,
      selectedForAiCount: input.analyzedMessages,
      remainingUnanalyzedCount,
      aiCallsUsed: input.callsUsed,
      tokensUsed: input.tokensUsed,
      durationMs: Math.max(0, this.nowMs() - input.startedAt),
      truncated: remainingUnanalyzedCount > 0,
      canResume: input.remainingQueueUnitsCount > 0 || input.deferredUnitCount > 0,
      createdEntryIds: input.createdEntryIds,
      diagnostics: input.diagnostics,
      ...(input.error ? { error: input.error } : {})
    }
  }

  // 保留精简候选归纳工具供多批合并调用（不含原始聊天正文）
  parseReduceOutput(raw: string, sourceItems: ValidatedExtractItem[]): ValidatedExtractItem[] {
    void GROUP_MEMORY_REDUCE_SYSTEM_PROMPT
    try {
      const fenced = raw.trim().match(/```(?:json)?\s*([\s\S]*?)```/i)
      const parsed = JSON.parse((fenced?.[1] ?? raw).trim()) as {
        items?: Array<{
          kind?: string
          summary?: string
          tag?: string
          candidateIds?: string[]
        }>
      }
      if (!Array.isArray(parsed?.items)) return []
      const result: ValidatedExtractItem[] = []
      for (const item of parsed.items) {
        const ids = Array.isArray(item.candidateIds) ? item.candidateIds : []
        const matchedSources = ids
          .map((id) => {
            const idx = Number(String(id).replace(/^c/, '')) - 1
            return Number.isInteger(idx) && idx >= 0 && idx < sourceItems.length
              ? sourceItems[idx]
              : null
          })
          .filter((x): x is ValidatedExtractItem => Boolean(x))
        if (matchedSources.length === 0) continue
        const summary = String(item.summary || '').trim()
        if (!summary || summary.length > 120) continue
        const evidenceMap = new Map<string, ValidatedExtractItem['evidence'][number]>()
        for (const src of matchedSources) {
          for (const ev of src.evidence) evidenceMap.set(ev.anchorMessageId, ev)
        }
        result.push({
          kind: matchedSources[0].kind,
          summary,
          suggestedTag: item.tag?.trim() || matchedSources[0].suggestedTag,
          evidence: Array.from(evidenceMap.values()),
          expiresAtMs: matchedSources[0].expiresAtMs,
          isProposal: matchedSources.every((s) => s.isProposal),
          needsExpiryDate: matchedSources.some((s) => s.needsExpiryDate)
        })
      }
      return result
    } catch {
      return []
    }
  }

  private emptyResult(
    taskId: string,
    status: GroupMemoryExtractResult['status'],
    strategy: GroupMemoryExtractResult['strategy'],
    startedAt: number,
    error?: string
  ): GroupMemoryExtractResult {
    return {
      taskId,
      status,
      strategy,
      createdCount: 0,
      updatedCount: 0,
      evolvedCount: 0,
      duplicateCount: 0,
      conflictCount: 0,
      newTagCount: 0,
      skippedBatches: 0,
      droppedCount: 0,
      scannedMessages: 0,
      memberTotalMessages: 0,
      filteredOutCount: 0,
      validCandidateCount: 0,
      eligibleTextCount: 0,
      selectedForAiCount: 0,
      remainingUnanalyzedCount: 0,
      aiCallsUsed: 0,
      tokensUsed: 0,
      durationMs: Math.max(0, this.nowMs() - startedAt),
      truncated: false,
      canResume: false,
      createdEntryIds: [],
      diagnostics: createEmptyTaskDiagnostics(),
      ...(error ? { error } : {})
    }
  }

  private cancelledResult(
    taskId: string,
    strategy: GroupMemoryExtractResult['strategy'],
    startedAt: number,
    scannedMessages: number
  ): GroupMemoryExtractResult {
    return {
      ...this.emptyResult(taskId, 'cancelled', strategy, startedAt),
      scannedMessages
    }
  }
}
