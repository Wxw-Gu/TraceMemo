import type { Contact } from './types'
import { isEnterpriseSession } from './wechat-identities'

export const GROUP_MEMORY_GROUP_SUBJECT_ID = '__group__'
export const GROUP_MEMORY_MAX_EXTRACT_MESSAGES = 1000
export const GROUP_MEMORY_EXTRACT_BATCH_SIZE = 80
export const GROUP_MEMORY_DEFAULT_BATCH_TOKEN_BUDGET = 3072
export const GROUP_MEMORY_MIN_BATCH_TOKEN_BUDGET = 2048
export const GROUP_MEMORY_MAX_BATCH_TOKEN_BUDGET = 4096
export const GROUP_MEMORY_DEFAULT_MAX_AI_CALLS = 200
export const GROUP_MEMORY_PROMPT_VERSION = 'gm-refine-v3'
export const GROUP_MEMORY_REPLY_MAX_MEMBER_PREFS = 2
export const GROUP_MEMORY_REPLY_MAX_GROUP_FACTS = 3
export const GROUP_MEMORY_REPLY_MAX_CHARS = 600
export const GROUP_MEMORY_STALE_REVIEW_DAYS = 90
export const GROUP_MEMORY_STALE_REVIEW_MS = GROUP_MEMORY_STALE_REVIEW_DAYS * 86_400_000

export type GroupMemoryMemberKind = 'communication' | 'interest' | 'skill' | 'commitment'
export type GroupMemoryGroupKind = 'group_rule' | 'glossary' | 'collaboration'
export type GroupMemoryPrivateKind = 'private_note'
export type GroupMemoryKind =
  | GroupMemoryMemberKind
  | GroupMemoryGroupKind
  | GroupMemoryPrivateKind

export const GROUP_MEMORY_MEMBER_KINDS: readonly GroupMemoryMemberKind[] = [
  'communication',
  'interest',
  'skill',
  'commitment'
] as const

export const GROUP_MEMORY_GROUP_KINDS: readonly GroupMemoryGroupKind[] = [
  'group_rule',
  'glossary',
  'collaboration'
] as const

export const GROUP_MEMORY_ALL_KINDS: readonly GroupMemoryKind[] = [
  ...GROUP_MEMORY_MEMBER_KINDS,
  ...GROUP_MEMORY_GROUP_KINDS,
  'private_note'
] as const

export interface GroupMemoryKindMeta {
  kind: GroupMemoryKind
  defaultLabel: string
  subjectType: 'member' | 'group' | 'both'
  extractable: boolean
  replyEligible: boolean
}

export const GROUP_MEMORY_KIND_META: Record<GroupMemoryKind, GroupMemoryKindMeta> = {
  communication: {
    kind: 'communication',
    defaultLabel: '沟通偏好',
    subjectType: 'member',
    extractable: true,
    replyEligible: true
  },
  interest: {
    kind: 'interest',
    defaultLabel: '兴趣话题',
    subjectType: 'member',
    extractable: true,
    replyEligible: true
  },
  skill: {
    kind: 'skill',
    defaultLabel: '技能与设备',
    subjectType: 'member',
    extractable: true,
    replyEligible: true
  },
  commitment: {
    kind: 'commitment',
    defaultLabel: '近期约定',
    subjectType: 'member',
    extractable: true,
    replyEligible: true
  },
  group_rule: {
    kind: 'group_rule',
    defaultLabel: '群内约定',
    subjectType: 'group',
    extractable: true,
    replyEligible: true
  },
  glossary: {
    kind: 'glossary',
    defaultLabel: '群梗词典',
    subjectType: 'group',
    extractable: true,
    replyEligible: true
  },
  collaboration: {
    kind: 'collaboration',
    defaultLabel: '协作习惯',
    subjectType: 'group',
    extractable: true,
    replyEligible: true
  },
  private_note: {
    kind: 'private_note',
    defaultLabel: '私人备注',
    subjectType: 'both',
    extractable: false,
    replyEligible: false
  }
}

export type GroupMemorySubject =
  | { type: 'group' }
  | { type: 'member'; senderId: string }

export interface GroupMemoryScope {
  accountKey: string
  conversationKey: string
  subject: GroupMemorySubject
}

export interface GroupMemoryEvidence {
  anchorMessageId: string
  /** epoch 毫秒：与 WCDB 秒级 create_time 换算在主进程边界完成。 */
  sentAtMs: number
  senderId: string
  sourceFingerprint: string
}

export type GroupMemoryOrigin = 'manual' | 'extract'
export type GroupMemoryReviewState =
  | 'pending'
  | 'confirmed'
  | 'conflict'
  | 'expired'
  | 'unavailable'

export interface GroupMemoryEntry {
  references?: string[]
  edited?: boolean
  localOnly?: boolean
  id: string
  scope: GroupMemoryScope
  kind: GroupMemoryKind
  summary: string
  origin: GroupMemoryOrigin
  review: GroupMemoryReviewState
  allowReply: boolean
  locked: boolean
  pinned: boolean
  isProposal?: boolean
  needsExpiryDate?: boolean
  evidence: GroupMemoryEvidence[]
  lastEvidenceAtMs?: number
  expiresAtMs?: number
  conflictWithId?: string
  suggestedTag?: string
  reviewedAtMs?: number
  revision: number
  createdAtMs: number
  updatedAtMs: number
}

export interface GroupMemoryTag {
  id: string
  scope: GroupMemoryScope
  name: string
  source: 'manual' | 'auto'
  entryId?: string
  locked: boolean
  createdAtMs: number
  updatedAtMs: number
}

export interface GroupMemoryImpression {
  summary: string
  sourceEntryIds: string[]
  updatedAtMs: number
}

export type GroupMemoryRangePreset = 'today' | '7d' | '30d' | '90d' | 'all' | 'custom'
export type GroupMemoryDepth = 'concise' | 'standard' | 'deep'
export type GroupMemoryExtractStrategy = 'smart' | 'full' | 'incremental'
export type GroupMemoryRefineScopeMode = 'member' | 'group' | 'comprehensive'

export interface GroupMemoryComprehensiveConfig {
  minMessageCount: number
  maxMembers: number
  whitelistSenderIds: string[]
  blacklistSenderIds: string[]
  onlyActiveMembers: boolean
  includeGroupMemory: boolean
}

export const DEFAULT_COMPREHENSIVE_CONFIG: GroupMemoryComprehensiveConfig = {
  minMessageCount: 20,
  maxMembers: 20,
  whitelistSenderIds: [],
  blacklistSenderIds: [],
  onlyActiveMembers: true,
  includeGroupMemory: true
}

export interface GroupMemoryTaskBudgetConfig {
  /** 按当前预检计划自动连续执行到底（默认开启，无需人工逐轮点击）。 */
  executeAllPlanned: boolean
  maxAiCalls?: number | null
  maxTotalTokens?: number | null
  maxCostAmount?: number | null
  concurrency: number
  requestIntervalMs: number
  maxRetriesPerBatch: number
}

export const DEFAULT_TASK_BUDGET_CONFIG: GroupMemoryTaskBudgetConfig = {
  executeAllPlanned: true,
  maxAiCalls: null,
  maxTotalTokens: null,
  maxCostAmount: null,
  concurrency: 1,
  requestIntervalMs: 150,
  maxRetriesPerBatch: 2
}

export const GROUP_MEMORY_DEPTH_LIMITS: Record<GroupMemoryDepth, number> = {
  concise: 3,
  standard: 6,
  deep: 10
}

export const GROUP_MEMORY_SMART_SELECT_BUDGETS: Record<GroupMemoryDepth, number> = {
  concise: 24,
  standard: 60,
  deep: 120
}

export type GroupMemoryRefineTopicKey =
  | 'hobbies'
  | 'work_study'
  | 'skills'
  | 'communication'
  | 'catchphrases'
  | 'entertainment'
  | 'lifestyle'
  | 'recent_updates'
  | 'milestones'
  | 'commitments'
  | 'preferences_taboos'
  | 'group_role'
  | 'fun_persona'

export interface GroupMemoryRefineTopicMeta {
  key: GroupMemoryRefineTopicKey
  label: string
  mappedKind: GroupMemoryMemberKind
  defaultEnabled: boolean
}

export const GROUP_MEMORY_REFINE_TOPICS: readonly GroupMemoryRefineTopicMeta[] = [
  { key: 'hobbies', label: '兴趣爱好', mappedKind: 'interest', defaultEnabled: true },
  { key: 'work_study', label: '工作与学习', mappedKind: 'skill', defaultEnabled: true },
  { key: 'skills', label: '技能与专业领域', mappedKind: 'skill', defaultEnabled: true },
  { key: 'communication', label: '性格与沟通习惯', mappedKind: 'communication', defaultEnabled: true },
  { key: 'catchphrases', label: '常用表达与口头禅', mappedKind: 'communication', defaultEnabled: true },
  { key: 'entertainment', label: '游戏与娱乐偏好', mappedKind: 'interest', defaultEnabled: true },
  { key: 'lifestyle', label: '饮食与生活偏好', mappedKind: 'interest', defaultEnabled: true },
  { key: 'recent_updates', label: '近期动态', mappedKind: 'commitment', defaultEnabled: true },
  { key: 'milestones', label: '重要事件与时间节点', mappedKind: 'commitment', defaultEnabled: true },
  { key: 'commitments', label: '约定与待办', mappedKind: 'commitment', defaultEnabled: true },
  { key: 'preferences_taboos', label: '明确表达的偏好与禁忌', mappedKind: 'communication', defaultEnabled: true },
  { key: 'group_role', label: '群内角色与互动习惯', mappedKind: 'communication', defaultEnabled: true },
  { key: 'fun_persona', label: '趣味人设标签', mappedKind: 'interest', defaultEnabled: false }
] as const

export function buildDefaultRefineTopics(): GroupMemoryRefineTopicKey[] {
  return GROUP_MEMORY_REFINE_TOPICS.filter((t) => t.defaultEnabled).map((t) => t.key)
}

export type GroupMemoryGroupRefineTopicKey =
  | 'agreements'
  | 'rules'
  | 'memes'
  | 'conclusions'
  | 'events'
  | 'collaboration_habits'
  | 'glossary_terms'
  | 'project_progress'

export interface GroupMemoryGroupRefineTopicMeta {
  key: GroupMemoryGroupRefineTopicKey
  label: string
  mappedKind: GroupMemoryGroupKind
  defaultEnabled: boolean
}

export const GROUP_MEMORY_GROUP_REFINE_TOPICS: readonly GroupMemoryGroupRefineTopicMeta[] = [
  { key: 'agreements', label: '群内约定', mappedKind: 'group_rule', defaultEnabled: true },
  { key: 'rules', label: '群规', mappedKind: 'group_rule', defaultEnabled: true },
  { key: 'memes', label: '群内常用梗', mappedKind: 'glossary', defaultEnabled: true },
  { key: 'conclusions', label: '群体讨论结论', mappedKind: 'group_rule', defaultEnabled: true },
  { key: 'events', label: '重要事件', mappedKind: 'group_rule', defaultEnabled: true },
  { key: 'collaboration_habits', label: '协作习惯', mappedKind: 'collaboration', defaultEnabled: true },
  { key: 'glossary_terms', label: '群内术语', mappedKind: 'glossary', defaultEnabled: true },
  { key: 'project_progress', label: '项目进展', mappedKind: 'collaboration', defaultEnabled: true }
] as const

export function buildDefaultGroupRefineTopics(): GroupMemoryGroupRefineTopicKey[] {
  return GROUP_MEMORY_GROUP_REFINE_TOPICS.filter((t) => t.defaultEnabled).map((t) => t.key)
}

export type GroupMemoryMessageProcessStatus =
  | 'scanned'
  | 'filtered'
  | 'selected'
  | 'pending_ai'
  | 'analyzed'
  | 'candidate_created'
  | 'confirmed'
  | 'ignored_or_forgotten'

export interface GroupMemoryModuleConfig<K extends GroupMemoryKind = GroupMemoryKind> {
  kind: K
  enabled: boolean
  label: string
}

export interface GroupMemoryProviderSelection {
  providerId?: string
  modelId?: string
}

export interface GroupMemorySettingsPatch {
  atlas?: Partial<import('./memory-atlas').AtlasOptions>
  enabled?: boolean
  rangePreset?: GroupMemoryRangePreset
  customStartMs?: number | null
  customEndMs?: number | null
  depth?: GroupMemoryDepth
  strategy?: GroupMemoryExtractStrategy
  refineTopics?: GroupMemoryRefineTopicKey[]
  groupRefineTopics?: GroupMemoryGroupRefineTopicKey[]
  customPrompt?: string
  maxAiCallsPerRun?: number
  batchTokenBudget?: number
  smartSelectBudget?: number | null
  taskBudget?: Partial<GroupMemoryTaskBudgetConfig>
  comprehensiveConfig?: Partial<GroupMemoryComprehensiveConfig>
  memberModules?: GroupMemoryModuleConfig<GroupMemoryMemberKind>[]
  groupModules?: GroupMemoryModuleConfig<GroupMemoryGroupKind>[]
  extractProvider?: GroupMemoryProviderSelection | null
  previewProvider?: GroupMemoryProviderSelection | null
  staleReviewDays?: number
  excludeFromAnalysis?: boolean
  forbidReplyReference?: boolean
}

export type GroupMemorySettingSource = 'builtin' | 'account' | 'group' | 'member' | 'run'

export interface GroupMemoryEffectiveSettings {
  atlas?: Partial<import('./memory-atlas').AtlasOptions>
  settingsVersion: number
  enabled: boolean
  rangePreset: GroupMemoryRangePreset
  customStartMs: number | null
  customEndMs: number | null
  depth: GroupMemoryDepth
  strategy: GroupMemoryExtractStrategy
  refineTopics: GroupMemoryRefineTopicKey[]
  groupRefineTopics: GroupMemoryGroupRefineTopicKey[]
  customPrompt: string
  maxAiCallsPerRun: number
  batchTokenBudget: number
  smartSelectBudget: number
  taskBudget: GroupMemoryTaskBudgetConfig
  comprehensiveConfig: GroupMemoryComprehensiveConfig
  memberModules: GroupMemoryModuleConfig<GroupMemoryMemberKind>[]
  groupModules: GroupMemoryModuleConfig<GroupMemoryGroupKind>[]
  extractProvider: GroupMemoryProviderSelection | null
  previewProvider: GroupMemoryProviderSelection | null
  staleReviewDays: number
  excludeFromAnalysis: boolean
  forbidReplyReference: boolean
  /** 权限交集后的最终许可，显式关闭与成员禁用永远优先。 */
  canExtract: boolean
  canUseInReply: boolean
  sources: {
    enabled: GroupMemorySettingSource
    rangePreset: GroupMemorySettingSource
    depth: GroupMemorySettingSource
    strategy: GroupMemorySettingSource
    refineTopics: GroupMemorySettingSource
    customPrompt: GroupMemorySettingSource
    maxAiCallsPerRun: GroupMemorySettingSource
    batchTokenBudget: GroupMemorySettingSource
    memberModules: GroupMemorySettingSource
    groupModules: GroupMemorySettingSource
    extractProvider: GroupMemorySettingSource
    previewProvider: GroupMemorySettingSource
    staleReviewDays: GroupMemorySettingSource
    excludeFromAnalysis: GroupMemorySettingSource
    forbidReplyReference: GroupMemorySettingSource
  }
}

export interface GroupMemorySettingsSnapshot {
  accountKey: string
  conversationKey: string
  senderId?: string
  account: GroupMemorySettingsPatch
  group: GroupMemorySettingsPatch
  member?: GroupMemorySettingsPatch
  effective: GroupMemoryEffectiveSettings
}

export interface GroupMemoryMemberSummary {
  profile?: import('./memory-profile').MemoryProfile
  senderId: string
  displayName: string
  groupNickname: string
  avatar: string
  messageCount: number | null
  activeDays: number | null
  statsFreshness: 'fresh' | 'stale' | 'unknown'
  entryCount: number
  pendingCount: number
  tags: GroupMemoryTag[]
  isFormerMember: boolean
  excludeFromAnalysis: boolean
  forbidReplyReference: boolean
}

export interface GroupMemoryOverview {
  accountKey: string
  conversationKey: string
  groupName: string
  settings: GroupMemorySettingsSnapshot
  members: GroupMemoryMemberSummary[]
  lastViewedSenderId: string | null
  groupEntryCount: number
  groupPendingCount: number
  statsFreshness: 'fresh' | 'stale' | 'unknown'
}

export interface GroupMemorySubjectDetail {
  profile?: import('./memory-profile').MemoryProfile
  accountKey: string
  conversationKey: string
  subject: GroupMemorySubject
  member?: GroupMemoryMemberSummary
  impression: GroupMemoryImpression | null
  entries: GroupMemoryEntry[]
  tags: GroupMemoryTag[]
  settings: GroupMemorySettingsSnapshot
}

export interface GroupMemoryResolvedEvidenceItem {
  evidence: GroupMemoryEvidence
  status: 'verified' | 'unavailable'
  senderName?: string
  text?: string
  messageRef?: string
  reason?: string
}

export interface GroupMemoryDataDestination {
  configured: boolean
  isLocal: boolean
  providerId?: string
  providerName: string
  modelId?: string
  modelName: string
  recipient?: string
  willSendExternal: boolean
  /** 推导的模型上下文窗口（tokens），与 AIProvider.maxTokens（输出上限）严格区分。 */
  contextWindowTokens?: number
  outputReserveTokens?: number
  /** 每百万输入/输出 token 单价（人民币或美元），未配置时为 undefined，UI 显示费用未知。 */
  inputPricePerMillion?: number
  outputPricePerMillion?: number
  currencySymbol?: string
}

export interface GroupMemoryPreflightCandidate {
  unitId: string
  anchorMessageIds: string[]
  sentAtMs: number
  atLabel: string
  authorAlias: string
  text: string
  score: number
  bucketLabel: string
  topicHint?: string
  mentionCount: number
  hasSemanticShift: boolean
  estimatedTokens: number
}

export interface GroupMemoryExtractTaskSnapshot {
  taskId: string
  accountKey: string
  conversationKey: string
  subject: GroupMemorySubject
  strategy: GroupMemoryExtractStrategy
  rangePreset: GroupMemoryRangePreset
  startMs: number
  endMs: number
  status: 'running' | 'paused' | 'completed' | 'cancelled' | 'error'
  callsUsed: number
  maxCalls: number
  tokensUsed: number
  processedBatches: number
  totalBatches: number
  remainingCandidateCount: number
  failedBatchCount: number
  createdAtMs: number
  updatedAtMs: number
  error?: string
}

export interface GroupMemoryExtractPreflight {
  accountKey: string
  conversationKey: string
  groupName: string
  targetDisplayName: string
  subject: GroupMemorySubject
  strategy: GroupMemoryExtractStrategy
  depth: GroupMemoryDepth
  rangePreset: GroupMemoryRangePreset
  startMs: number
  endMs: number
  allowedKinds: GroupMemoryKind[]
  refineTopics: GroupMemoryRefineTopicKey[]
  customPrompt: string
  limit: number
  /** 群聊范围内总消息数（知识索引或扫描口径）。 */
  groupTotalMessages: number
  /** 该成员在时间范围内发言总数。 */
  memberTotalMessages: number
  /** 增量跳过：此前已完成 AI 分析且内容未变的消息数。 */
  alreadyAnalyzedCount: number
  /** 本地低成本过滤掉的低价值/重复/刷屏/无效消息数。 */
  filteredOutCount: number
  /** 本地筛选后的有效候选消息单元数（合并碎片后）。 */
  validCandidateCount: number
  /** 本次预计提交给 AI 的候选条数。 */
  selectedForAiCount: number
  /** 本次之外剩余未分析的有效候选条数。 */
  remainingUnanalyzedCount: number
  scannedMessages: number
  eligibleTextCount: number
  cappedAt: number
  truncated: boolean
  participantCount: number
  estimatedBatches: number
  estimatedInputTokens: number
  estimatedOutputTokens: number
  estimatedCalls: number
  maxAiCallsPerRun: number
  dynamicBatchTokenBudget: number
  /** 未配置价格时明确返回 "费用未知"，绝不误报免费或 0 元。 */
  estimatedCostLabel: string
  sourcePath: 'knowledge_index' | 'stream_fallback' | 'hybrid'
  coverageGaps: string[]
  statsFreshness: 'fresh' | 'stale' | 'unknown'
  destination: GroupMemoryDataDestination
  /** 预检范围模式（单成员 / 本群公共记忆 / 全群综合提炼）。 */
  scopeMode?: GroupMemoryRefineScopeMode
  groupRefineTopics?: GroupMemoryGroupRefineTopicKey[]
  comprehensiveSummary?: {
    eligibleMembers: Array<{
      senderId: string
      displayName: string
      messageCount: number
      validCandidateCount: number
      selectedCount: number
    }>
    includeGroupMemory: boolean
    groupCandidateCount: number
  }
  fromCache?: boolean
  cacheUpdatedAtMs?: number
  estimatedDurationSec?: number
  samplePayloads: Array<{ authorAlias: string; at: string; text: string }>
  previewCandidates: GroupMemoryPreflightCandidate[]
  resumableTask?: GroupMemoryExtractTaskSnapshot | null
}

export type GroupMemoryPreflightStage =
  | 'checking_db'
  | 'counting_messages'
  | 'scanning_pages'
  | 'filtering_target'
  | 'cleaning_noise'
  | 'deduping_coalescing'
  | 'scoring_value'
  | 'stratifying_topics'
  | 'estimating_tokens'
  | 'building_plan'

export interface GroupMemoryPreflightProgress {
  taskId: string
  conversationKey: string
  scopeMode: GroupMemoryRefineScopeMode
  subject: GroupMemorySubject
  stage: GroupMemoryPreflightStage
  stageIndex: number
  totalStages: number
  stageLabel: string
  /** 总量可测时为 0~100 真实百分比；总量未知时为 null（前端展示不确定进度条，绝不伪造）。 */
  percent: number | null
  scannedMessages: number
  totalMessages: number | null
  memberMessages: number
  filteredMessages: number
  validCandidates: number
  elapsedMs: number
  estimatedRemainingMs: number | null
  waitingReason?: string
  fromCache?: boolean
}

export type GroupMemoryBackgroundTaskStatus =
  | 'pending'
  | 'prechecking'
  | 'ready'
  | 'queued'
  | 'running'
  | 'merging'
  | 'paused'
  | 'budget_exhausted'
  | 'completed'
  | 'completed_empty'
  | 'partial'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

export interface GroupMemoryTaskDiagnostics {
  measuredTokens?: number
  estimatedTokens?: number
  unknownCalls?: number
  reservedTokens?: number
  nextTokens?: number
  summaries?: GroupMemorySubject[]
  summariesDone?: number
  summaryTotal?: number
  retryCount?: number
  rawScannedCount: number
  preliminaryFilteredCount: number
  submittedToAiCount: number
  aiActualCalls: number
  aiRawReturnCount: number
  jsonParseSuccessCount: number
  jsonParseFailCount: number
  schemaValidCount: number
  evidenceValidCount: number
  filteredItemCount: number
  filterReasons: Record<string, number>
  duplicateCount: number
  dbWrittenCount: number
  frontendVisibleCount: number
  autoPauseReason?: string
}

export function createEmptyTaskDiagnostics(): GroupMemoryTaskDiagnostics {
  return {
    rawScannedCount: 0,
    preliminaryFilteredCount: 0,
    submittedToAiCount: 0,
    aiActualCalls: 0,
    aiRawReturnCount: 0,
    jsonParseSuccessCount: 0,
    jsonParseFailCount: 0,
    schemaValidCount: 0,
    evidenceValidCount: 0,
    filteredItemCount: 0,
    filterReasons: {},
    duplicateCount: 0,
    dbWrittenCount: 0,
    frontendVisibleCount: 0
  }
}

export interface GroupMemoryBackgroundTask {
  taskId: string
  accountKey: string
  conversationKey: string
  groupName: string
  scopeMode: GroupMemoryRefineScopeMode
  subject: GroupMemorySubject
  targetDisplayName: string
  strategy: GroupMemoryExtractStrategy
  depth: GroupMemoryDepth
  rangePreset: GroupMemoryRangePreset
  startMs: number
  endMs: number
  status: GroupMemoryBackgroundTaskStatus
  currentPhaseLabel: string
  /** 基于真实已处理消息数 / 计划总消息数计算的百分比（0~100）。 */
  percent: number | null
  processedBatches: number
  totalBatches: number
  analyzedMessages: number
  plannedMessages: number
  remainingMessages: number
  unselectedHistoryMessages: number
  createdCount: number
  updatedCount: number
  evolvedCount: number
  duplicateCount: number
  conflictCount: number
  pendingReviewCount: number
  newTagCount: number
  callsUsed: number
  maxCalls: number | null
  tokensUsed: number
  maxTokens: number | null
  failedBatchCount: number
  startedAtMs: number
  updatedAtMs: number
  elapsedMs: number
  estimatedRemainingMs: number | null
  preflightProgress?: GroupMemoryPreflightProgress | null
  preflight?: GroupMemoryExtractPreflight | null
  diagnostics: GroupMemoryTaskDiagnostics
  error?: string
  canResume: boolean
  canRetryFailed: boolean
}

export interface GroupMemoryDataChangedEvent {
  accountKey: string
  conversationKey: string
  subjectType: 'group' | 'member' | 'all'
  subjectId: string
  taskId?: string
  reason: 'batch_written' | 'task_finished' | 'manual_mutation' | 'repaired'
}

export interface GroupMemoryTaskNotification {
  id: string
  taskId: string
  conversationKey: string
  groupName: string
  scopeMode: GroupMemoryRefineScopeMode
  subject: GroupMemorySubject
  targetDisplayName: string
  status: GroupMemoryBackgroundTaskStatus
  title: string
  message: string
  createdCount: number
  timestampMs: number
}

export interface GroupMemoryExtractRequest {
  summarize?: boolean
  conversationKey: string
  subject: GroupMemorySubject
  scopeMode?: GroupMemoryRefineScopeMode
  /** 调用侧已知的成员显示名提示，用于名录尚未追平时避免退化为笼统占位名。 */
  targetDisplayNameHint?: string
  override?: Pick<
    GroupMemorySettingsPatch,
    | 'rangePreset'
    | 'customStartMs'
    | 'customEndMs'
    | 'depth'
    | 'strategy'
    | 'refineTopics'
    | 'groupRefineTopics'
    | 'customPrompt'
    | 'maxAiCallsPerRun'
    | 'batchTokenBudget'
    | 'smartSelectBudget'
    | 'taskBudget'
    | 'comprehensiveConfig'
    | 'memberModules'
    | 'groupModules'
    | 'extractProvider'
  >
  /** 用户在预检弹窗手动取消排除的候选单元 ID。 */
  excludedCandidateIds?: string[]
  /** 继续上一次暂停或失败中断的任务 ID。 */
  resumeTaskId?: string
  forceReanalyze?: boolean
  /** 强制绕过预检缓存完整重扫。 */
  forceRefreshPreflight?: boolean
  /** 仅重试失败批次。 */
  retryFailedOnly?: boolean
  /** 追加的 AI 调用预算（用于 budget_exhausted 后继续）。 */
  additionalAiCalls?: number
  /** 追加的 Token 预算。 */
  additionalTokens?: number
}

export interface GroupMemoryExtractProgress {
  taskId: string
  conversationKey: string
  phase:
    | 'reading_history'
    | 'filtering_member'
    | 'local_preprocess'
    | 'scoring_stratifying'
    | 'scanning'
    | 'extracting'
    | 'ai_reducing'
    | 'validating'
    | 'merging_memory'
    | 'building_profile'
    | 'saving'
    | 'paused_budget'
    | 'completed'
    | 'cancelled'
    | 'error'
  phaseLabel: string
  processedBatches: number
  totalBatches: number
  analyzedMessages?: number
  plannedMessages?: number
  remainingMessages?: number
  elapsedMs?: number
  estimatedRemainingMs?: number | null
  callsUsed: number
  maxCalls: number
  tokensUsed: number
  skippedBatches: number
  createdCount: number
  updatedCount: number
  evolvedCount: number
  duplicateCount: number
  conflictCount: number
  droppedCount: number
  diagnostics?: GroupMemoryTaskDiagnostics
  error?: string
}

export interface GroupMemoryExtractResult {
  taskId: string
  status:
    | 'completed'
    | 'completed_empty'
    | 'paused_budget'
    | 'paused'
    | 'partial'
    | 'cancelled'
    | 'blocked'
    | 'error'
  strategy: GroupMemoryExtractStrategy
  scopeMode?: GroupMemoryRefineScopeMode
  createdCount: number
  updatedCount: number
  evolvedCount: number
  duplicateCount: number
  conflictCount: number
  newTagCount: number
  skippedBatches: number
  droppedCount: number
  scannedMessages: number
  memberTotalMessages: number
  filteredOutCount: number
  validCandidateCount: number
  eligibleTextCount: number
  selectedForAiCount: number
  remainingUnanalyzedCount: number
  aiCallsUsed: number
  tokensUsed: number
  durationMs: number
  truncated: boolean
  canResume: boolean
  createdEntryIds: string[]
  diagnostics?: GroupMemoryTaskDiagnostics
  error?: string
}

export type GroupMemoryReplyTone = 'concise' | 'friendly' | 'professional'

export interface GroupMemoryReplyContextRequest {
  accountKey: string
  conversationKey: string
  senderId?: string
  question: string
  ignoredEntryIds?: string[]
  nowMs?: number
  recentMessages?: Array<{ senderName: string; text: string; sentAtMs: number }>
}

export interface GroupMemoryReplyContextItem {
  refKey: string
  entryId: string
  subjectType: 'group' | 'member'
  kind: GroupMemoryKind
  summary: string
  anchorMessageId?: string
  sentAtMs?: number
  score: number
}

export interface GroupMemoryReplyContextResult {
  accountKey: string
  conversationKey: string
  senderId?: string
  settingsVersion: number
  facts: GroupMemoryReplyContextItem[]
  preferences: GroupMemoryReplyContextItem[]
  totalChars: number
  excludedReasons: Record<string, number>
}

export interface GroupMemoryPreviewRequest {
  conversationKey: string
  senderId?: string
  question: string
  tone: GroupMemoryReplyTone
  includeRecentContext?: boolean
  recentMessages?: Array<{ senderName: string; text: string; sentAtMs: number }>
  ignoredEntryIds?: string[]
  reuseBaselineDraft?: string
  providerOverride?: GroupMemoryProviderSelection | null
}

export interface GroupMemoryPreviewResult {
  status: 'completed' | 'no_provider' | 'blocked' | 'error'
  context: GroupMemoryReplyContextResult
  destination: GroupMemoryDataDestination
  identicalInput: boolean
  modelCallCount: number
  baselineDraft?: string
  memoryDraft?: string
  baselineReused?: boolean
  error?: string
}

/** 未来第三方扩展的极简只读响应，不含稳定 ID、原文、路径或私人备注。 */
export interface GroupMemoryConsumerReplyContext {
  facts: Array<{ key: string; text: string }>
  preferences: Array<{ key: string; text: string }>
}

export interface GroupMemoryConsumerPolicy {
  consumerId: string
  granted: boolean
  enabled: boolean
  /** 显式允许列表，空列表一律拒绝，不解释为全群允许。 */
  allowedConversationKeys: string[]
}

export interface GroupMemoryConflictResolution {
  entryId: string
  action: 'replace_old' | 'keep_old' | 'limit_time'
  expectedRevision: number
  expiresAtMs?: number
}

export interface GroupMemoryClearScope {
  conversationKey: string
  senderId?: string
}

/** 首版群记忆仅针对普通微信群（@chatroom），私聊与企业插件群（@qy_g）不显示入口。 */
export function isStandardWechatGroupSession(
  target: Pick<Contact, 'm_nsUsrName' | 'type'> | string | null | undefined
): boolean {
  if (!target) return false
  if (typeof target === 'string') {
    const value = target.trim()
    return value.endsWith('@chatroom') && !isEnterpriseSession(value)
  }
  const username = String(target.m_nsUsrName || '').trim()
  if (!username) return false
  return username.endsWith('@chatroom') && !isEnterpriseSession(username)
}

export function buildDefaultMemberModules(): GroupMemoryModuleConfig<GroupMemoryMemberKind>[] {
  return GROUP_MEMORY_MEMBER_KINDS.map((kind) => ({
    kind,
    enabled: true,
    label: GROUP_MEMORY_KIND_META[kind].defaultLabel
  }))
}

export function buildDefaultGroupModules(): GroupMemoryModuleConfig<GroupMemoryGroupKind>[] {
  return GROUP_MEMORY_GROUP_KINDS.map((kind) => ({
    kind,
    enabled: true,
    label: GROUP_MEMORY_KIND_META[kind].defaultLabel
  }))
}

export function normalizeMemoryText(value: string): string {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function buildSubjectKey(subject: GroupMemorySubject): {
  subjectType: 'group' | 'member'
  subjectId: string
} {
  if (subject.type === 'group') {
    return { subjectType: 'group', subjectId: GROUP_MEMORY_GROUP_SUBJECT_ID }
  }
  const senderId = String(subject.senderId || '').trim()
  if (!senderId) throw new Error('成员档案缺少稳定的 senderId')
  return { subjectType: 'member', subjectId: senderId }
}

export function isEntryExpired(entry: Pick<GroupMemoryEntry, 'expiresAtMs'>, nowMs: number): boolean {
  return typeof entry.expiresAtMs === 'number' && entry.expiresAtMs > 0 && entry.expiresAtMs <= nowMs
}

export function isEntryReviewStale(
  entry: Pick<GroupMemoryEntry, 'kind' | 'reviewedAtMs' | 'updatedAtMs' | 'origin'>,
  nowMs: number,
  staleReviewDays = GROUP_MEMORY_STALE_REVIEW_DAYS
): boolean {
  if (entry.kind !== 'interest' && entry.kind !== 'collaboration' && entry.kind !== 'communication') {
    return false
  }
  if (entry.origin === 'manual') return false
  const baseline = entry.reviewedAtMs ?? entry.updatedAtMs
  const thresholdMs = Math.max(1, staleReviewDays) * 86_400_000
  return nowMs - baseline > thresholdMs
}

/** 解析分层配置：首个明确定义的值生效（保留 false / 0 / []），访问权限取各层交集。 */
export function resolveEffectiveGroupMemorySettings(input: {
  settingsVersion?: number
  account?: GroupMemorySettingsPatch
  group?: GroupMemorySettingsPatch
  member?: GroupMemorySettingsPatch
  run?: GroupMemorySettingsPatch
}): GroupMemoryEffectiveSettings {
  const layers: Array<{ source: GroupMemorySettingSource; patch?: GroupMemorySettingsPatch }> = [
    { source: 'run', patch: input.run },
    { source: 'member', patch: input.member },
    { source: 'group', patch: input.group },
    { source: 'account', patch: input.account }
  ]

  function pick<K extends keyof GroupMemorySettingsPatch>(
    key: K,
    fallback: NonNullable<GroupMemorySettingsPatch[K]>
  ): { value: NonNullable<GroupMemorySettingsPatch[K]>; source: GroupMemorySettingSource } {
    for (const layer of layers) {
      if (layer.patch && layer.patch[key] !== undefined) {
        return {
          value: layer.patch[key] as NonNullable<GroupMemorySettingsPatch[K]>,
          source: layer.source
        }
      }
    }
    return { value: fallback, source: 'builtin' }
  }

  function pickNullable<K extends keyof GroupMemorySettingsPatch>(
    key: K,
    fallback: GroupMemorySettingsPatch[K]
  ): { value: GroupMemorySettingsPatch[K]; source: GroupMemorySettingSource } {
    for (const layer of layers) {
      if (layer.patch && layer.patch[key] !== undefined) {
        return { value: layer.patch[key], source: layer.source }
      }
    }
    return { value: fallback, source: 'builtin' }
  }

  const enabled = pick('enabled', false)
  const rangePreset = pick('rangePreset', '30d')
  const customStartMs = pickNullable('customStartMs', null)
  const customEndMs = pickNullable('customEndMs', null)
  const depth = pick('depth', 'standard')
  const strategy = pick('strategy', 'smart')
  const refineTopics = pick('refineTopics', buildDefaultRefineTopics())
  const groupRefineTopics = pick('groupRefineTopics', buildDefaultGroupRefineTopics())
  const customPrompt = pick('customPrompt', '')
  const maxAiCallsPerRun = pick('maxAiCallsPerRun', GROUP_MEMORY_DEFAULT_MAX_AI_CALLS)
  const batchTokenBudget = pick('batchTokenBudget', GROUP_MEMORY_DEFAULT_BATCH_TOKEN_BUDGET)
  const smartSelectBudgetOverride = pickNullable('smartSelectBudget', null)
  const taskBudgetPatch = pick('taskBudget', DEFAULT_TASK_BUDGET_CONFIG)
  const comprehensivePatch = pick('comprehensiveConfig', DEFAULT_COMPREHENSIVE_CONFIG)
  const memberModules = pick('memberModules', buildDefaultMemberModules())
  const groupModules = pick('groupModules', buildDefaultGroupModules())
  const extractProvider = pickNullable('extractProvider', null)
  const previewProvider = pickNullable('previewProvider', null)
  const staleReviewDays = pick('staleReviewDays', GROUP_MEMORY_STALE_REVIEW_DAYS)
  const excludeFromAnalysis = pick('excludeFromAnalysis', false)
  const forbidReplyReference = pick('forbidReplyReference', false)

  // 权限取各层交集：任意层显式关闭或成员禁用都会立即阻断。
  const anyExplicitlyDisabled = [input.account, input.group, input.member, input.run].some(
    (layer) => layer?.enabled === false
  )
  const effectiveEnabled = enabled.value && !anyExplicitlyDisabled
  const anyExcluded = [input.account, input.group, input.member, input.run].some(
    (layer) => layer?.excludeFromAnalysis === true
  )
  const anyForbidReply = [input.account, input.group, input.member, input.run].some(
    (layer) => layer?.forbidReplyReference === true
  )

  const resolvedSmartSelectBudget =
    typeof smartSelectBudgetOverride.value === 'number' && smartSelectBudgetOverride.value > 0
      ? Math.max(5, Math.min(500, Math.floor(smartSelectBudgetOverride.value)))
      : GROUP_MEMORY_SMART_SELECT_BUDGETS[depth.value]

  return {
    atlas: Object.assign({}, ...layers.slice().reverse().map((layer) => layer.patch?.atlas ?? {})),
    settingsVersion: input.settingsVersion ?? 1,
    enabled: effectiveEnabled,
    rangePreset: rangePreset.value,
    customStartMs: (customStartMs.value as number | null) ?? null,
    customEndMs: (customEndMs.value as number | null) ?? null,
    depth: depth.value,
    strategy: strategy.value,
    refineTopics: Array.isArray(refineTopics.value) ? refineTopics.value : buildDefaultRefineTopics(),
    groupRefineTopics: Array.isArray(groupRefineTopics.value)
      ? groupRefineTopics.value
      : buildDefaultGroupRefineTopics(),
    customPrompt: String(customPrompt.value || '').trim().slice(0, 500),
    maxAiCallsPerRun: Math.max(1, Math.min(5000, Math.floor(maxAiCallsPerRun.value))),
    batchTokenBudget: Math.max(
      1024,
      Math.min(16384, Math.floor(batchTokenBudget.value))
    ),
    smartSelectBudget: resolvedSmartSelectBudget,
    taskBudget: {
      ...DEFAULT_TASK_BUDGET_CONFIG,
      ...taskBudgetPatch.value,
      concurrency: Math.max(1, Math.min(3, Math.floor(taskBudgetPatch.value.concurrency ?? 1))),
      requestIntervalMs: Math.max(0, Math.min(5000, Math.floor(taskBudgetPatch.value.requestIntervalMs ?? 150))),
      maxRetriesPerBatch: Math.max(0, Math.min(5, Math.floor(taskBudgetPatch.value.maxRetriesPerBatch ?? 2)))
    },
    comprehensiveConfig: {
      ...DEFAULT_COMPREHENSIVE_CONFIG,
      ...comprehensivePatch.value,
      minMessageCount: Math.max(1, Math.min(5000, Math.floor(comprehensivePatch.value.minMessageCount ?? 20))),
      maxMembers: Math.max(1, Math.min(500, Math.floor(comprehensivePatch.value.maxMembers ?? 20))),
      whitelistSenderIds: Array.isArray(comprehensivePatch.value.whitelistSenderIds)
        ? comprehensivePatch.value.whitelistSenderIds
        : [],
      blacklistSenderIds: Array.isArray(comprehensivePatch.value.blacklistSenderIds)
        ? comprehensivePatch.value.blacklistSenderIds
        : []
    },
    memberModules: normalizeModuleConfigs(memberModules.value, buildDefaultMemberModules()),
    groupModules: normalizeModuleConfigs(groupModules.value, buildDefaultGroupModules()),
    extractProvider: (extractProvider.value as GroupMemoryProviderSelection | null) ?? null,
    previewProvider: (previewProvider.value as GroupMemoryProviderSelection | null) ?? null,
    staleReviewDays: Math.max(1, Math.min(365, Math.floor(staleReviewDays.value))),
    excludeFromAnalysis: anyExcluded,
    forbidReplyReference: anyForbidReply,
    canExtract: effectiveEnabled && !anyExcluded,
    canUseInReply: effectiveEnabled && !anyExcluded && !anyForbidReply,
    sources: {
      enabled: enabled.source,
      rangePreset: rangePreset.source,
      depth: depth.source,
      strategy: strategy.source,
      refineTopics: refineTopics.source,
      customPrompt: customPrompt.source,
      maxAiCallsPerRun: maxAiCallsPerRun.source,
      batchTokenBudget: batchTokenBudget.source,
      memberModules: memberModules.source,
      groupModules: groupModules.source,
      extractProvider: extractProvider.source,
      previewProvider: previewProvider.source,
      staleReviewDays: staleReviewDays.source,
      excludeFromAnalysis: excludeFromAnalysis.source,
      forbidReplyReference: forbidReplyReference.source
    }
  }
}

function normalizeModuleConfigs<K extends GroupMemoryKind>(
  configured: GroupMemoryModuleConfig<K>[],
  defaults: GroupMemoryModuleConfig<K>[]
): GroupMemoryModuleConfig<K>[] {
  const defaultMap = new Map(defaults.map((item) => [item.kind, item]))
  const result: GroupMemoryModuleConfig<K>[] = []
  const seen = new Set<K>()
  for (const item of configured) {
    const base = defaultMap.get(item.kind)
    if (!base || seen.has(item.kind)) continue
    seen.add(item.kind)
    result.push({
      kind: item.kind,
      enabled: Boolean(item.enabled),
      label: String(item.label || base.label).trim().slice(0, 16) || base.label
    })
  }
  for (const base of defaults) {
    if (!seen.has(base.kind)) result.push({ ...base })
  }
  return result
}

export function resolveRangeWindowMs(
  preset: GroupMemoryRangePreset,
  nowMs: number,
  customStartMs?: number | null,
  customEndMs?: number | null
): { startMs: number; endMs: number } {
  if (preset === 'custom' && customStartMs && customEndMs && customEndMs >= customStartMs) {
    return { startMs: customStartMs, endMs: customEndMs }
  }
  const endMs = nowMs
  if (preset === 'all') {
    return { startMs: 0, endMs }
  }
  if (preset === 'today') {
    const start = new Date(nowMs)
    start.setHours(0, 0, 0, 0)
    return { startMs: start.getTime(), endMs }
  }
  if (preset === '7d') {
    return { startMs: nowMs - 7 * 86_400_000, endMs }
  }
  if (preset === '90d') {
    return { startMs: nowMs - 90 * 86_400_000, endMs }
  }
  return { startMs: nowMs - 30 * 86_400_000, endMs }
}

/** 轻量中英文混合 Token 估算，不依赖外部 tokenizer。 */
export function estimateTextTokens(text: string): number {
  const s = String(text ?? '')
  if (!s) return 0
  let cjk = 0
  let other = 0
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i)
    if (code >= 0x4e00 && code <= 0x9fff) cjk += 1
    else other += 1
  }
  return Math.max(1, Math.ceil(cjk * 1.5 + other * 0.35))
}

/**
 * 推导模型上下文窗口（tokens）。
 * 严禁把 AIProvider.maxTokens（输出限制）直接当作上下文窗口。
 */
export function inferModelContextWindow(input: {
  modelId?: string
  longContext?: boolean
  explicitContextWindow?: number
}): number {
  if (input.explicitContextWindow && input.explicitContextWindow >= 2048) {
    return input.explicitContextWindow
  }
  const id = String(input.modelId || '').toLowerCase()
  if (/(gemini|claude-3|claude-4|gpt-4o|gpt-4\.1|gpt-5|gpt-6|qwen2\.5|qwen3|deepseek-v3|deepseek-chat|deepseek-r1|kimi|moonshot)/.test(id)) {
    return 65536
  }
  if (/(32k|mixtral|llama-3\.1|llama-3\.2|llama-3\.3)/.test(id)) return 32768
  if (/(16k)/.test(id)) return 16384
  if (input.longContext) return 32768
  return 8192
}

/** 根据上下文窗口、Prompt/Schema/输出预留与安全余量动态计算单批原文 Token 预算。 */
export function computeDynamicBatchTokenBudget(input: {
  contextWindowTokens: number
  systemPromptTokens: number
  schemaReserveTokens?: number
  outputReserveTokens?: number
  configuredBudget?: number
}): number {
  const schemaReserve = input.schemaReserveTokens ?? 450
  const outputReserve = Math.min(input.outputReserveTokens ?? 1200, Math.floor(input.contextWindowTokens * 0.25))
  const safetyMargin = Math.floor(input.contextWindowTokens * 0.2)
  const available = Math.max(
    512,
    input.contextWindowTokens - input.systemPromptTokens - schemaReserve - outputReserve - safetyMargin
  )
  const minBudget =
    input.configuredBudget !== undefined ? 512 : GROUP_MEMORY_MIN_BATCH_TOKEN_BUDGET
  const target = input.configuredBudget ?? GROUP_MEMORY_DEFAULT_BATCH_TOKEN_BUDGET
  return Math.max(
    512,
    Math.min(available, Math.max(minBudget, Math.min(GROUP_MEMORY_MAX_BATCH_TOKEN_BUDGET, target)))
  )
}

export function formatEstimatedCostLabel(input: {
  inputTokens: number
  outputTokens: number
  destination: GroupMemoryDataDestination
}): string {
  if (!input.destination.configured) return '费用未知'
  if (
    typeof input.destination.inputPricePerMillion !== 'number' ||
    typeof input.destination.outputPricePerMillion !== 'number'
  ) {
    return '费用未知'
  }
  const cost =
    (input.inputTokens / 1_000_000) * input.destination.inputPricePerMillion +
    (input.outputTokens / 1_000_000) * input.destination.outputPricePerMillion
  const symbol = input.destination.currencySymbol || '¥'
  return `约 ${symbol}${cost.toFixed(4)}`
}

export function estimateExtractBatchCount(eligibleTextCount: number): number {
  if (eligibleTextCount <= 0) return 0
  return Math.ceil(
    Math.min(eligibleTextCount, GROUP_MEMORY_MAX_EXTRACT_MESSAGES) / GROUP_MEMORY_EXTRACT_BATCH_SIZE
  )
}

export function buildModuleLabelMap(
  memberModules: GroupMemoryModuleConfig[],
  groupModules: GroupMemoryModuleConfig[]
): Map<string, string> {
  const map = new Map<string, string>()
  for (const mod of [...memberModules, ...groupModules]) {
    map.set(mod.kind, mod.label)
  }
  return map
}
