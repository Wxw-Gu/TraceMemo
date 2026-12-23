import type {
  ReportBlockType,
  ReportDensity,
  ReportGenerationConfig,
  ReportMediaAnalysisConfig,
  ReportModuleSelectionItem,
  ReportStrategyId,
  ReportV2ThemeId
} from './document'

export interface ReportDensitySpec {
  id: ReportDensity
  label: string
  shortHint: string
  description: string
  /** 单轮输入估算 Token 上限；超出后自动触发分段分析。 */
  maxInputTokens: number
  targetOutputTokens: number
  maxBlocksSuggested: number
  maxTopics: number
  maxHeadlines: number
  maxTimelineEvents: number
  maxImportantMessages: number
  maxTodos: number
  maxUnresolved: number
  maxQuotes: number
  maxQuoteMessages: number
  maxQa: number
  maxResources: number
  maxTechIntel: number
  maxComparisons: number
  maxKeywords: number
  maxSummaryChars: number
  maxDetailChars: number
  maxConclusionsPerTopic: number
  maxImages: number
  maxVoices: number
  includeOcrInPhotoStory: boolean
  minConfidence: number
  promptInstruction: string
}

export const REPORT_DENSITY_SPECS: Readonly<Record<ReportDensity, ReportDensitySpec>> = {
  concise: {
    id: 'concise',
    label: '简洁',
    shortHint: '30 秒速览',
    description: '只保留核心结论、关键拍板和必要动作，压缩次要细节并降低图片分析开销。',
    maxInputTokens: 12_000,
    targetOutputTokens: 1_800,
    maxBlocksSuggested: 4,
    maxTopics: 3,
    maxHeadlines: 3,
    maxTimelineEvents: 4,
    maxImportantMessages: 3,
    maxTodos: 4,
    maxUnresolved: 2,
    maxQuotes: 1,
    maxQuoteMessages: 3,
    maxQa: 2,
    maxResources: 2,
    maxTechIntel: 3,
    maxComparisons: 1,
    maxKeywords: 8,
    maxSummaryChars: 65,
    maxDetailChars: 80,
    maxConclusionsPerTopic: 1,
    maxImages: 1,
    maxVoices: 10,
    includeOcrInPhotoStory: false,
    minConfidence: 0.65,
    promptInstruction:
      '密度模式为【简洁（30秒极速扫读）】：只提取最高价值结论、明确拍板和关键行动项；每个模块最多保留 2-3 条核心条目，单条摘要控制在 60 字以内，果断丢弃低置信度闲聊、重复寒暄和次要铺垫。'
  },
  standard: {
    id: 'standard',
    label: '标准',
    shortHint: '均衡完整',
    description: '平衡讨论背景、核心结论、关键引述与热点图片，适合日常群聊复盘。',
    maxInputTokens: 28_000,
    targetOutputTokens: 4_200,
    maxBlocksSuggested: 6,
    maxTopics: 5,
    maxHeadlines: 4,
    maxTimelineEvents: 6,
    maxImportantMessages: 5,
    maxTodos: 8,
    maxUnresolved: 4,
    maxQuotes: 2,
    maxQuoteMessages: 4,
    maxQa: 4,
    maxResources: 4,
    maxTechIntel: 5,
    maxComparisons: 2,
    maxKeywords: 12,
    maxSummaryChars: 140,
    maxDetailChars: 150,
    maxConclusionsPerTopic: 2,
    maxImages: 3,
    maxVoices: 30,
    includeOcrInPhotoStory: true,
    minConfidence: 0.45,
    promptInstruction:
      '密度模式为【标准（均衡完整）】：兼顾背景、过程与结论，每个模块保留 2-5 条有代表性的条目；单条摘要控制在 140 字以内，保留关键发言人、主要结论、待办与热点图片摘要。'
  },
  deep: {
    id: 'deep',
    label: '深度',
    shortHint: '完整复盘',
    description: '深入还原事件演进、多方观点交锋、更多图片与 OCR 细节，适合高价值群和周报。',
    maxInputTokens: 56_000,
    targetOutputTokens: 8_500,
    maxBlocksSuggested: 9,
    maxTopics: 8,
    maxHeadlines: 6,
    maxTimelineEvents: 10,
    maxImportantMessages: 8,
    maxTodos: 12,
    maxUnresolved: 6,
    maxQuotes: 4,
    maxQuoteMessages: 6,
    maxQa: 6,
    maxResources: 6,
    maxTechIntel: 8,
    maxComparisons: 4,
    maxKeywords: 16,
    maxSummaryChars: 320,
    maxDetailChars: 280,
    maxConclusionsPerTopic: 4,
    maxImages: 6,
    maxVoices: 60,
    includeOcrInPhotoStory: true,
    minConfidence: 0.25,
    promptInstruction:
      '密度模式为【深度（完整复盘）】：深入梳理讨论背景、因果演进、多方观点差异、具体数据指标与细节证据；摘要可展开至 200-300 字，尽量保留完整的问答、长尾资源链接、观点反转以及图片 OCR 与语音转写中的细节信息。'
  }
}

export interface ReportStrategyDefinition {
  id: ReportStrategyId
  name: string
  tagline: string
  defaultKicker: string
  recommendedThemeId: ReportV2ThemeId
  recommendedBlocks: ReportBlockType[]
  defaultContentPrompt: string
}

export const ALL_REPORT_BLOCK_ORDER: readonly ReportBlockType[] = [
  'headline_news',
  'event_timeline',
  'tech_intel',
  'topic_discussions',
  'viewpoint_comparison',
  'photo_stories',
  'important_messages',
  'action_items',
  'qa_pairs',
  'resource_links',
  'fun_dialogues',
  'data_charts',
  'keywords_cloud',
  'custom_richtext'
]

export const REPORT_STRATEGIES: readonly ReportStrategyDefinition[] = [
  {
    id: 'general',
    name: '通用日报',
    tagline: '均衡覆盖话题、公告、待办、问答与活跃统计',
    defaultKicker: 'DAILY DIGEST · 通用日报',
    recommendedThemeId: 'v2-clean',
    recommendedBlocks: [
      'topic_discussions',
      'important_messages',
      'action_items',
      'photo_stories',
      'qa_pairs',
      'resource_links',
      'fun_dialogues',
      'data_charts',
      'keywords_cloud'
    ],
    defaultContentPrompt:
      '请以清晰客观的群聊编辑视角整理今日内容：先合并同一事件的分散消息，优先提炼核心话题与结论、重要公告、明确待办及未决问题，再补充实用问答、资源分享、精彩配图与趣味对话，避免同一件事在多个章节大段重复。'
  },
  {
    id: 'morning_news',
    name: '新闻早报',
    tagline: '头条资讯领衔，搭配事件时间轴、图文故事与编辑快评',
    defaultKicker: 'MORNING BRIEFING · 新闻早报',
    recommendedThemeId: 'v2-editorial',
    recommendedBlocks: [
      'headline_news',
      'event_timeline',
      'important_messages',
      'photo_stories',
      'custom_richtext'
    ],
    defaultContentPrompt:
      '请以科技与资讯早报编辑口吻组织内容：开头用「头条资讯」提炼最具关注价值的 2-4 件大事并说明影响；用「事件时间轴」按时间顺序还原今天的关键进展与转折；保留重要群通知和高互动图文故事，最后用「自定义章节（编辑快评）」给出简明洞察。'
  },
  {
    id: 'tech_intel',
    name: '技术情报日报',
    tagline: '提炼基准数据、踩坑结论、架构方案对比、QA 与工具链接',
    defaultKicker: 'TECH INTELLIGENCE · 技术情报',
    recommendedThemeId: 'v2-dark',
    recommendedBlocks: [
      'tech_intel',
      'viewpoint_comparison',
      'photo_stories',
      'qa_pairs',
      'resource_links',
      'data_charts'
    ],
    defaultContentPrompt:
      '请以资深软件架构师与技术情报分析师视角筛选信息：重点保留性能压测数字、版本发布、故障排查与踩坑结论（归入「技术情报」），把方案选型争论或认知反转整理为「观点对比」，沉淀已验证的技术问答与开源/文档链接，果断过滤纯寒暄和无关水聊。'
  },
  {
    id: 'work_brief',
    name: '工作汇报',
    tagline: '待办与阻塞置顶，聚焦拍板结论、项目进展与风险提示',
    defaultKicker: 'WORK BRIEF · 工作汇报',
    recommendedThemeId: 'v2-clean',
    recommendedBlocks: [
      'action_items',
      'important_messages',
      'topic_discussions',
      'event_timeline',
      'custom_richtext'
    ],
    defaultContentPrompt:
      '请以项目经理工作汇报口径提炼可执行信息：将明确待办（严格核对负责人与截止时间，无证据留空）和尚未解决的阻塞项置顶；紧接着汇总群内关键拍板与里程碑同步；概括主要推进议题，并在结尾自定义章节中简明列出风险与下一步建议。'
  },
  {
    id: 'fun_chat',
    name: '趣味群聊日报',
    tagline: '突出名场面气泡对话、搞笑图文故事、趣味人设与热梗词云',
    defaultKicker: 'COMMUNITY FUN · 趣味群聊',
    recommendedThemeId: 'v2-clean',
    recommendedBlocks: [
      'fun_dialogues',
      'photo_stories',
      'topic_discussions',
      'keywords_cloud',
      'data_charts'
    ],
    defaultContentPrompt:
      '请以轻松幽默的社群观察员风格记录今日群聊氛围：重点还原最有趣的对话名场面、神回复、群友高互动配图故事与趣味临时人设徽章，提炼高频热梗关键词；正经讨论简要概括即可，保持可读性与趣味性，但不编造群友未说过的话。'
  },
  {
    id: 'custom',
    name: '完全自定义',
    tagline: '自由编写内容策略提示词，按需组合任意动态模块',
    defaultKicker: 'CUSTOM BRIEF · 自定义日报',
    recommendedThemeId: 'v2-wide-intel',
    recommendedBlocks: ['headline_news', 'topic_discussions', 'action_items', 'custom_richtext'],
    defaultContentPrompt:
      '请围绕用户重点关注的信息主题梳理今日聊天记录：优先提炼高信息密度内容与明确结论，按内容性质灵活选择合适的章节结构与自定义标题，没有实际内容的模块直接省略。'
  }
]

export const DEFAULT_MEDIA_ANALYSIS_CONFIG: Readonly<ReportMediaAnalysisConfig> = {
  enableVoiceTranscription: true,
  enableImageUnderstanding: true
}

export const getReportStrategy = (id?: string): ReportStrategyDefinition =>
  REPORT_STRATEGIES.find((item) => item.id === id) || REPORT_STRATEGIES[0]

export const getReportDensitySpec = (density?: string): ReportDensitySpec => {
  if (density === 'concise' || density === 'deep') return REPORT_DENSITY_SPECS[density]
  return REPORT_DENSITY_SPECS.standard
}

export const buildDefaultModulesForStrategy = (
  strategyId: ReportStrategyId
): ReportModuleSelectionItem[] => {
  const strategy = getReportStrategy(strategyId)
  const recommended = new Set(strategy.recommendedBlocks)
  const ordered: ReportBlockType[] = [
    ...strategy.recommendedBlocks,
    ...ALL_REPORT_BLOCK_ORDER.filter((type) => !recommended.has(type))
  ]
  return ordered.map((type, order) => ({
    type,
    enabled: recommended.has(type),
    order
  }))
}

export const createDefaultReportGenerationConfig = (
  strategyId: ReportStrategyId = 'general'
): ReportGenerationConfig => {
  const strategy = getReportStrategy(strategyId)
  return {
    strategyId: strategy.id,
    customContentPrompt: strategy.defaultContentPrompt,
    density: 'standard',
    moduleMode: 'auto',
    modules: buildDefaultModulesForStrategy(strategy.id),
    themeId: strategy.recommendedThemeId,
    showRepoUrlInFooter: true,
    mediaAnalysis: { ...DEFAULT_MEDIA_ANALYSIS_CONFIG }
  }
}

export const normalizeReportGenerationConfig = (
  raw?: Partial<ReportGenerationConfig> | null
): ReportGenerationConfig => {
  const strategy = getReportStrategy(raw?.strategyId)
  const defaults = createDefaultReportGenerationConfig(strategy.id)
  const density: ReportDensity =
    raw?.density === 'concise' || raw?.density === 'deep' || raw?.density === 'standard'
      ? raw.density
      : defaults.density
  const moduleMode = raw?.moduleMode === 'manual' ? 'manual' : 'auto'
  const themeId: ReportV2ThemeId =
    raw?.themeId === 'v2-clean' ||
    raw?.themeId === 'v2-editorial' ||
    raw?.themeId === 'v2-dark' ||
    raw?.themeId === 'v2-wide-intel'
      ? raw.themeId
      : defaults.themeId

  const rawModules = Array.isArray(raw?.modules) ? raw.modules : []
  const byType = new Map<ReportBlockType, ReportModuleSelectionItem>()
  for (const item of rawModules) {
    if (!item || !ALL_REPORT_BLOCK_ORDER.includes(item.type)) continue
    byType.set(item.type, {
      type: item.type,
      enabled: Boolean(item.enabled),
      order: Number.isFinite(item.order) ? Number(item.order) : 999,
      ...(item.customTitle?.trim() ? { customTitle: item.customTitle.trim().slice(0, 32) } : {})
    })
  }

  const manualSubsetSpecified = moduleMode === 'manual' && byType.size > 0
  const merged = ALL_REPORT_BLOCK_ORDER.map((type, fallbackIdx) => {
    const existing = byType.get(type)
    if (existing) return existing
    const def = defaults.modules.find((m) => m.type === type)
    return {
      type,
      enabled: manualSubsetSpecified ? false : def ? def.enabled : false,
      order: manualSubsetSpecified ? 100 + fallbackIdx : def ? def.order : 100 + fallbackIdx
    }
  })
    .sort((left, right) => left.order - right.order)
    .map((item, idx) => ({ ...item, order: idx }))

  const rawMedia = raw?.mediaAnalysis
  const mediaAnalysis: ReportMediaAnalysisConfig = {
    enableVoiceTranscription: rawMedia?.enableVoiceTranscription !== false,
    enableImageUnderstanding: rawMedia?.enableImageUnderstanding !== false,
    ...(typeof rawMedia?.maxVoiceCount === 'number' && Number.isFinite(rawMedia.maxVoiceCount)
      ? { maxVoiceCount: Math.max(0, Math.min(200, Math.round(rawMedia.maxVoiceCount))) }
      : {}),
    ...(typeof rawMedia?.maxImageCount === 'number' && Number.isFinite(rawMedia.maxImageCount)
      ? { maxImageCount: Math.max(0, Math.min(6, Math.round(rawMedia.maxImageCount))) }
      : {})
  }

  return {
    strategyId: strategy.id,
    customContentPrompt:
      typeof raw?.customContentPrompt === 'string' && raw.customContentPrompt.trim()
        ? raw.customContentPrompt.trim()
        : strategy.defaultContentPrompt,
    density,
    moduleMode,
    modules: merged,
    themeId,
    ...(raw?.presetId ? { presetId: String(raw.presetId) } : {}),
    ...(raw?.presetName ? { presetName: String(raw.presetName) } : {}),
    showRepoUrlInFooter: raw?.showRepoUrlInFooter !== false,
    mediaAnalysis
  }
}

/** 裁决最终允许送入 Prompt Schema 的模块清单：手动模式严格优先于策略推荐。 */
export const resolveEffectiveAllowedBlocks = (
  config: ReportGenerationConfig
): ReportBlockType[] => {
  if (config.moduleMode === 'manual') {
    const selected = [...config.modules]
      .sort((a, b) => a.order - b.order)
      .filter((item) => item.enabled)
      .map((item) => item.type)
    return selected.length ? selected : ['topic_discussions']
  }
  const strategy = getReportStrategy(config.strategyId)
  if (config.strategyId === 'custom') return [...ALL_REPORT_BLOCK_ORDER]
  return Array.from(new Set([...strategy.recommendedBlocks, 'custom_richtext']))
}
