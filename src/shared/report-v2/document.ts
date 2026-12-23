import type { GroupDailyReport, GroupReportMetadata } from '../group-report'
import type { SelectableReportTemplateId } from '../report-templates'
import type { ReportTemplateRef } from '../report-template-package'
import type {
  ScheduledReportExecutionStage,
  ScheduledReportMemberNameMode,
  ScheduledReportMessageType,
  ScheduledReportRange
} from '../scheduled-report'

export const REPORT_DOCUMENT_SCHEMA_VERSION = 2 as const

export type ReportProtocolVersion = 1 | 2
export type ReportDensity = 'concise' | 'standard' | 'deep'
export type ReportModuleArrangementMode = 'auto' | 'manual'
export type ReportEngineTriggerSource = 'manual' | 'scheduled' | 'automation' | 'agent'

export type ReportStrategyId =
  | 'general'
  | 'morning_news'
  | 'tech_intel'
  | 'work_brief'
  | 'fun_chat'
  | 'custom'

export type ReportV2ThemeId = 'v2-clean' | 'v2-editorial' | 'v2-dark' | 'v2-wide-intel'

export type ReportBlockType =
  | 'headline_news'
  | 'event_timeline'
  | 'topic_discussions'
  | 'viewpoint_comparison'
  | 'photo_stories'
  | 'important_messages'
  | 'tech_intel'
  | 'data_charts'
  | 'resource_links'
  | 'action_items'
  | 'qa_pairs'
  | 'fun_dialogues'
  | 'keywords_cloud'
  | 'custom_richtext'

export interface ReportModuleSelectionItem {
  type: ReportBlockType
  enabled: boolean
  order: number
  /** 留空时沿用策略或注册表默认章节标题。 */
  customTitle?: string
}

export interface ReportMediaAnalysisConfig {
  enableVoiceTranscription: boolean
  enableImageUnderstanding: boolean
  /** 单次日报最多执行离线语音转写的条数上限，防长群耗尽耗时预算。 */
  maxVoiceCount?: number
  /** 为空时跟随内容密度规格（concise=1 / standard=3 / deep=6）。 */
  maxImageCount?: number
}

export interface ReportGenerationConfig {
  strategyId: ReportStrategyId
  /** 为空时回退至对应官方策略提示词。 */
  customContentPrompt?: string
  density: ReportDensity
  moduleMode: ReportModuleArrangementMode
  modules: ReportModuleSelectionItem[]
  themeId: ReportV2ThemeId
  presetId?: string
  presetName?: string
  /** 默认展示底部开源仓库地址，允许用户在设置中关闭。 */
  showRepoUrlInFooter?: boolean
  mediaAnalysis?: ReportMediaAnalysisConfig
}

export interface ReportGenerationConfigSnapshot {
  strategyId: ReportStrategyId
  strategyName: string
  presetId?: string
  presetName?: string
  density: ReportDensity
  moduleMode: ReportModuleArrangementMode
  selectedModules: ReportModuleSelectionItem[]
  /** 实际送入 AI Prompt Schema 白名单的模块列表。 */
  effectiveAllowedBlocks: ReportBlockType[]
  contentPromptSnapshot: string
  contentPromptHash: string
  themeId: ReportV2ThemeId
  textModelName?: string
  visionModelName?: string
  segmentedAnalysis?: boolean
  segmentCount?: number
  showRepoUrlInFooter?: boolean
}

export interface ReportPreset {
  id: string
  name: string
  description?: string
  config: ReportGenerationConfig
  createdAt: string
  updatedAt: string
}

export interface GroupReportBinding {
  groupId: string
  groupName?: string
  presetId?: string
  config?: ReportGenerationConfig
  updatedAt: string
}

export interface ReportUserConfigStoreData {
  version: 1
  lastUsed: ReportGenerationConfig
  presets: ReportPreset[]
  groupBindings: Record<string, GroupReportBinding>
}

export interface ReportBlockBase<T extends ReportBlockType, D> {
  id: string
  type: T
  title: string
  subtitle?: string
  priority?: 'high' | 'normal' | 'low'
  sourceMessageIds?: string[]
  data: D
}

/** 受控富文本 AST：绝不允许原始 HTML、CSS 或脚本。 */
export type SafeRichTextNode =
  | { kind: 'paragraph'; text: string }
  | { kind: 'bullets'; items: string[] }
  | { kind: 'callout'; tone: 'info' | 'warning' | 'highlight'; title?: string; text: string }
  | { kind: 'quote'; text: string; attribution?: string }

export interface HeadlineNewsItem {
  id: string
  title: string
  lead: string
  tag?: string
  timeLabel?: string
  impact?: string
  imageRef?: string
  sourceMessageIds?: string[]
}

export interface EventTimelineItem {
  time: string
  title: string
  detail: string
  participants?: string[]
  outcome?: string
  sourceMessageIds?: string[]
}

export interface TopicDiscussionItem {
  title: string
  timeRange?: string
  heat: '高' | '中' | '低'
  summary: string
  conclusions?: Array<{ text: string; sourceMessageIds?: string[] }>
  participants: string[]
  keywords?: string[]
  imageRef?: string
  sourceMessageIds?: string[]
}

export interface ViewpointComparisonItem {
  topic: string
  kind: 'debate' | 'reversal' | 'options'
  sides: Array<{ label: string; speakers: string[]; points: string[] }>
  verdict?: string
  sourceMessageIds?: string[]
}

export interface PhotoStoryItem {
  imageRef: string
  sender: string
  time: string
  caption: string
  ocrExcerpt?: string
  contextNote?: string
  tags?: string[]
  sourceMessageIds?: string[]
}

export interface ImportantMessageItem {
  sender: string
  time: string
  content: string
  reason: string
  importance?: number
  sourceMessageIds?: string[]
}

export interface TechIntelItem {
  category: string
  title: string
  summary: string
  metricsOrParams?: string
  sender?: string
  url?: string
  sourceMessageIds?: string[]
}

export type DataChartKind = 'top_speakers' | 'hourly_activity' | 'topic_heat' | 'voice_leaderboard'

export interface ResourceLinkItem {
  title: string
  description: string
  category?: string
  url?: string
  sender?: string
  sourceMessageIds?: string[]
}

export interface ActionTodoItem {
  task: string
  owner?: string | null
  deadline?: string | null
  topic?: string | null
  note?: string
  sourceMessageIds?: string[]
}

export interface ActionUnresolvedItem {
  question: string
  owner?: string | null
  status: '待跟进' | '暂未回答' | '进行中'
  note: string
  lastDiscussedAt?: string | null
  sourceMessageIds?: string[]
}

export interface QaPairItem {
  question: string
  answer: string
  answerer?: string
  resolved?: boolean
  sourceMessageIds?: string[]
}

export interface FunDialogueQuote {
  messages: Array<{ sender: string; content: string; sourceMessageId?: string }>
  note: string
  sourceMessageIds?: string[]
}

export interface FunDialogueBadge {
  title: string
  owner: string
  note: string
}

export interface KeywordCloudItem {
  text: string
  weight: 1 | 2 | 3
}

export type ReportBlock =
  | ReportBlockBase<'headline_news', { items: HeadlineNewsItem[] }>
  | ReportBlockBase<'event_timeline', { events: EventTimelineItem[] }>
  | ReportBlockBase<'topic_discussions', { topics: TopicDiscussionItem[] }>
  | ReportBlockBase<'viewpoint_comparison', { comparisons: ViewpointComparisonItem[] }>
  | ReportBlockBase<'photo_stories', { items: PhotoStoryItem[] }>
  | ReportBlockBase<'important_messages', { items: ImportantMessageItem[] }>
  | ReportBlockBase<'tech_intel', { items: TechIntelItem[] }>
  | ReportBlockBase<'data_charts', { charts: DataChartKind[]; commentary?: string }>
  | ReportBlockBase<'resource_links', { items: ResourceLinkItem[] }>
  | ReportBlockBase<'action_items', { todos: ActionTodoItem[]; unresolved: ActionUnresolvedItem[] }>
  | ReportBlockBase<'qa_pairs', { items: QaPairItem[] }>
  | ReportBlockBase<'fun_dialogues', { quotes: FunDialogueQuote[]; badges?: FunDialogueBadge[] }>
  | ReportBlockBase<'keywords_cloud', { keywords: KeywordCloudItem[] }>
  | ReportBlockBase<'custom_richtext', { nodes: SafeRichTextNode[] }>

export interface ReportDigestHeadline {
  id: string
  title: string
  blockId: string
  tag?: string
  timeLabel?: string
}

export interface ReportDigestCategoryStat {
  type: ReportBlockType
  label: string
  count: number
}

export interface ReportDigestPreviewImage {
  imageRef: string
  caption: string
  blockId: string
  dataUrl?: string
}

export interface ReportDigestMeta {
  leadSummary: string
  headlines: ReportDigestHeadline[]
  categories: ReportDigestCategoryStat[]
  previewImages: ReportDigestPreviewImage[]
  totalItems: number
}

export interface ReportDocumentFacts {
  topSpeakers: Array<{ name: string; count: number }>
  hourlyActivity: Array<{ hour: number; count: number }>
  activeTimeline: string
  voiceLeaderboard: Array<{ sender: string; count: number; durationSec: number }>
  topicHeat?: Array<{ topic: string; score: number }>
}

export interface ReportEvidenceImage {
  imageHash: string
  md5?: string
  datName?: string
  sender: string
  time: string
  aiDescription: string
  ocrText?: string
  tags: string[]
  category: 'screenshot' | 'photo' | 'meme' | 'document' | 'chart' | 'other'
  importance: 'low' | 'medium' | 'high'
  dataUrl?: string
}

export interface ReportEvidenceMessage {
  sender: string
  time: string
  excerpt: string
  messageType: string
}

export interface ReportDocumentV2 {
  schemaVersion: 2
  id: string
  meta: {
    groupName: string
    talker?: string
    reportDate: string
    dateRange: string
    timeSpan: string
    generatedAt: string
    messageCount: number
    activeUsers: number
    imageCount: number
    voiceCount: number
    stickerCount: number
    recordNote: string
    footerNote: string
    heroParticipants: string[]
    warnings?: string[]
    generationConfig: ReportGenerationConfigSnapshot
  }
  header: {
    kicker?: string
    title: string
    summary: string
    keyTakeaway?: string
    pendingNote?: string
    statusLine?: string
  }
  digestMeta: ReportDigestMeta
  blocks: ReportBlock[]
  facts: ReportDocumentFacts
  evidenceIndex: {
    avatars: Record<string, string | undefined>
    images: Record<string, ReportEvidenceImage>
    messages?: Record<string, ReportEvidenceMessage>
  }
}

export interface ReportV2ThemeDefinition {
  id: ReportV2ThemeId
  name: string
  label: string
  tagline: string
  platform: 'mobile' | 'desktop'
  captureWidth: number
  maxCaptureWidth: number
}

export const REPORT_V2_THEMES: readonly ReportV2ThemeDefinition[] = [
  {
    id: 'v2-clean',
    name: '清翠信息流',
    label: '默认手机长图',
    tagline: '适合微信群长图分享的清爽卡片流与品牌顶栏',
    platform: 'mobile',
    captureWidth: 460,
    maxCaptureWidth: 460
  },
  {
    id: 'v2-editorial',
    name: '纸墨编辑',
    label: '杂志深度阅读',
    tagline: '衬线大标题与报刊分栏质感，适合新闻早报与深度复盘',
    platform: 'mobile',
    captureWidth: 460,
    maxCaptureWidth: 460
  },
  {
    id: 'v2-dark',
    name: '极客深色',
    label: '技术社区',
    tagline: '深墨暗色与高对比数据卡，适合研发与技术情报群',
    platform: 'mobile',
    captureWidth: 460,
    maxCaptureWidth: 460
  },
  {
    id: 'v2-wide-intel',
    name: '宽屏情报',
    label: '桌面多栏阅读',
    tagline: '适合电脑宽屏阅读与归档的多栏情报版面',
    platform: 'desktop',
    captureWidth: 1200,
    maxCaptureWidth: 1440
  }
]

export const isReportV2ThemeId = (value: unknown): value is ReportV2ThemeId =>
  REPORT_V2_THEMES.some((theme) => theme.id === value)

export const getReportV2Theme = (value?: string): ReportV2ThemeDefinition =>
  REPORT_V2_THEMES.find((theme) => theme.id === value) || REPORT_V2_THEMES[0]

export type ReportEngineErrorCode =
  | 'CHAT_NOT_FOUND'
  | 'NO_MESSAGES'
  | 'AI_NOT_CONFIGURED'
  | 'AI_FAILED'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'CONCURRENCY_LIMITED'
  | 'REPORT_GENERATION_FAILED'

export type ReportEngineProgressStage =
  | 'loadingMessages'
  | 'transcribingVoice'
  | 'selectingImages'
  | 'recognizingImages'
  | 'analyzingSegments'
  | 'requestingModel'
  | 'repairingJson'
  | 'exportingReport'
  | 'completed'

export interface ReportEngineProgressEvent {
  runId: string
  stage: ReportEngineProgressStage
  label: string
  completed?: number
  total?: number
}

export interface ReportEngineStageLog {
  label: string
  startedAt: string
  endedAt: string
  duration: number
}

export interface ReportEngineMediaStats {
  voiceTotal: number
  voiceCacheHits: number
  voiceTranscribed: number
  voiceFailed: number
  voiceSkipped: number
  imageCandidates: number
  imageCacheHits: number
  imageAnalyzed: number
  imageFailed: number
}

export interface ReportEngineTelemetry {
  runId: string
  triggerSource: ReportEngineTriggerSource
  protocolVersion: ReportProtocolVersion
  durationMs: number
  modelCallCount: number
  segmentedAnalysis: boolean
  segmentCount: number
  estimatedInputTokens: number
  tokenUsage?: {
    input?: number
    output?: number
    total?: number
    estimated?: boolean
  }
  media: ReportEngineMediaStats
  stageLogs: ReportEngineStageLog[]
}

export interface ReportEngineGenerateRequest {
  runId?: string
  triggerSource: ReportEngineTriggerSource
  /** 群名称、roomId 或 contact md5。 */
  group: string
  range?: ScheduledReportRange
  messageTypes?: ScheduledReportMessageType[]
  memberNameMode?: ScheduledReportMemberNameMode
  timeoutSeconds?: number
  /** 1 保留现有 V1 输出与默认渲染；2 生成结构化 ReportDocumentV2。 */
  protocolVersion?: ReportProtocolVersion
  presetId?: string
  config?: Partial<ReportGenerationConfig>
  /** 显式覆盖媒体分析独立开关与预算，未传时取配置默认值。 */
  mediaAnalysis?: Partial<ReportMediaAnalysisConfig>
  textModel?: { providerId?: string; modelId?: string }
  visionModel?: { providerId?: string; modelId?: string }
  templateId?: SelectableReportTemplateId
  templateRef?: ReportTemplateRef
  /** 设为 true 时仅生成结构化文档不执行 BrowserWindow 截图导出。 */
  skipExport?: boolean
}

export interface ReportEngineGenerateResult {
  success: boolean
  runId: string
  protocolVersion: ReportProtocolVersion
  groupName?: string
  contactId?: string
  htmlPath?: string
  pngPath?: string
  imageDataUrl?: string
  messageCount?: number
  reportSnapshot?: GroupDailyReport
  reportMetadata?: GroupReportMetadata
  documentV2?: ReportDocumentV2
  digestMeta?: ReportDigestMeta
  modelName?: string
  imageModelName?: string
  tokenUsage?: {
    input?: number
    output?: number
    total?: number
    estimated?: boolean
  }
  duration?: number
  warnings?: string[]
  telemetry: ReportEngineTelemetry
  error?: string
  errorCode?: ReportEngineErrorCode | string
  errorStage?: ScheduledReportExecutionStage
  errorStatus?: number
  errorType?: string
}
