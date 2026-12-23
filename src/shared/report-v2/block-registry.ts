import { jsonrepair } from 'jsonrepair'
import type {
  ActionTodoItem,
  ActionUnresolvedItem,
  DataChartKind,
  EventTimelineItem,
  FunDialogueBadge,
  FunDialogueQuote,
  HeadlineNewsItem,
  ImportantMessageItem,
  KeywordCloudItem,
  PhotoStoryItem,
  QaPairItem,
  ReportBlock,
  ReportBlockType,
  ReportDigestCategoryStat,
  ReportDigestHeadline,
  ReportDigestMeta,
  ReportDigestPreviewImage,
  ReportDocumentFacts,
  ReportDocumentV2,
  ReportEvidenceImage,
  ReportGenerationConfig,
  ReportGenerationConfigSnapshot,
  ResourceLinkItem,
  SafeRichTextNode,
  TechIntelItem,
  TopicDiscussionItem,
  ViewpointComparisonItem
} from './document'
import { REPORT_DOCUMENT_SCHEMA_VERSION } from './document'
import {
  getReportDensitySpec,
  getReportStrategy,
  resolveEffectiveAllowedBlocks,
  type ReportDensitySpec
} from './strategies'

export interface BlockRegistryMetadata {
  type: ReportBlockType
  defaultTitle: string
  shortLabel: string
  description: string
  classic: boolean
  schemaSnippet: string
}

export const REPORT_BLOCK_REGISTRY: Readonly<Record<ReportBlockType, BlockRegistryMetadata>> = {
  headline_news: {
    type: 'headline_news',
    defaultTitle: '今日头条资讯',
    shortLabel: '头条资讯',
    description: '新闻早报式核心事件导语与影响要点',
    classic: false,
    schemaSnippet:
      '{"id":"blk_headline","type":"headline_news","title":"今日头条资讯","data":{"items":[{"id":"h1","title":"标题","lead":"导语","tag":"分类标签","timeLabel":"HH:mm","impact":"影响或结论","imageRef":"可选图片ref","sourceMessageIds":["消息ID"]}]}}'
  },
  event_timeline: {
    type: 'event_timeline',
    defaultTitle: '事件时间轴',
    shortLabel: '事件时间轴',
    description: '按时间顺序还原群聊内重要事件脉络',
    classic: false,
    schemaSnippet:
      '{"id":"blk_timeline","type":"event_timeline","title":"事件时间轴","data":{"events":[{"time":"HH:mm","title":"节点标题","detail":"经过与要点","participants":["昵称"],"outcome":"结果","sourceMessageIds":["消息ID"]}]}}'
  },
  topic_discussions: {
    type: 'topic_discussions',
    defaultTitle: '今日话题讨论',
    shortLabel: '话题讨论',
    description: '核心讨论汇总、热度、结论与参与人',
    classic: true,
    schemaSnippet:
      '{"id":"blk_topics","type":"topic_discussions","title":"今日话题讨论","data":{"topics":[{"title":"话题标题","timeRange":"HH:mm-HH:mm","heat":"高|中|低","summary":"摘要","conclusions":[{"text":"关键结论","sourceMessageIds":["消息ID"]}],"participants":["昵称"],"keywords":["词"],"imageRef":"可选图片ref","sourceMessageIds":["消息ID"]}]}}'
  },
  viewpoint_comparison: {
    type: 'viewpoint_comparison',
    defaultTitle: '观点与方案对比',
    shortLabel: '观点对比',
    description: '正反观点、方案选型交锋与反转结论',
    classic: false,
    schemaSnippet:
      '{"id":"blk_compare","type":"viewpoint_comparison","title":"观点与方案对比","data":{"comparisons":[{"topic":"争议或反转主题","kind":"debate|reversal|options","sides":[{"label":"立场或方案名","speakers":["昵称"],"points":["论据"]}],"verdict":"共识或结论","sourceMessageIds":["消息ID"]}]}}'
  },
  photo_stories: {
    type: 'photo_stories',
    defaultTitle: '图片与图文故事',
    shortLabel: '图片故事',
    description: 'AI 识别原图、OCR 摘录与群内互动故事',
    classic: false,
    schemaSnippet:
      '{"id":"blk_photos","type":"photo_stories","title":"图片与图文故事","data":{"items":[{"imageRef":"必须取自输入提供的图片ref","sender":"昵称","time":"HH:mm","caption":"结合识别结果与上下文的说明","ocrExcerpt":"可选OCR摘录","contextNote":"群友反应","tags":["标签"],"sourceMessageIds":["消息ID"]}]}}'
  },
  important_messages: {
    type: 'important_messages',
    defaultTitle: '重要消息',
    shortLabel: '重要消息',
    description: '明确公告、决策拍板与关键通知',
    classic: true,
    schemaSnippet:
      '{"id":"blk_important","type":"important_messages","title":"重要消息","data":{"items":[{"sender":"昵称","time":"HH:mm","content":"消息摘要","reason":"为什么重要","importance":0.9,"sourceMessageIds":["消息ID"]}]}}'
  },
  tech_intel: {
    type: 'tech_intel',
    defaultTitle: '技术情报',
    shortLabel: '技术情报',
    description: '压测数据、发布动态、踩坑复盘与工程实践',
    classic: false,
    schemaSnippet:
      '{"id":"blk_intel","type":"tech_intel","title":"技术情报","data":{"items":[{"category":"性能|发布|踩坑|工具|架构","title":"情报标题","summary":"核心内容","metricsOrParams":"可选实测指标或参数","sender":"昵称","url":"可选http链接","sourceMessageIds":["消息ID"]}]}}'
  },
  data_charts: {
    type: 'data_charts',
    defaultTitle: '活跃成员与时间分布',
    shortLabel: '数据图表',
    description: '由宿主确定性统计生成的发言榜与时段图',
    classic: true,
    schemaSnippet:
      '{"id":"blk_charts","type":"data_charts","title":"活跃成员与时间分布","data":{"charts":["top_speakers","hourly_activity"],"commentary":"一句简短节奏点评"}}'
  },
  resource_links: {
    type: 'resource_links',
    defaultTitle: '实用资源与链接',
    shortLabel: '资源链接',
    description: '群内分享的文章、工具、仓库与文档',
    classic: true,
    schemaSnippet:
      '{"id":"blk_resources","type":"resource_links","title":"实用资源与链接","data":{"items":[{"title":"资源名","description":"用途与亮点","category":"文档|工具|文章|仓库","url":"可选http链接","sender":"昵称","sourceMessageIds":["消息ID"]}]}}'
  },
  action_items: {
    type: 'action_items',
    defaultTitle: '待办与待跟进',
    shortLabel: '待办事项',
    description: '明确任务、负责人、截止时间与未决问题',
    classic: false,
    schemaSnippet:
      '{"id":"blk_actions","type":"action_items","title":"待办与待跟进","data":{"todos":[{"task":"待办任务","owner":"负责人或null","deadline":"截止时间或null","topic":"关联话题或null","note":"补充","sourceMessageIds":["消息ID"]}],"unresolved":[{"question":"未决问题","owner":"相关人或null","status":"待跟进|暂未回答|进行中","note":"阻塞说明","lastDiscussedAt":"HH:mm或null","sourceMessageIds":["消息ID"]}]}}'
  },
  qa_pairs: {
    type: 'qa_pairs',
    defaultTitle: '问题与解答',
    shortLabel: '问题与解答',
    description: '群内提问与已验证的有效回复',
    classic: true,
    schemaSnippet:
      '{"id":"blk_qa","type":"qa_pairs","title":"问题与解答","data":{"items":[{"question":"问题","answer":"解答与结论","answerer":"昵称","resolved":true,"sourceMessageIds":["消息ID"]}]}}'
  },
  fun_dialogues: {
    type: 'fun_dialogues',
    defaultTitle: '趣味对话与名场面',
    shortLabel: '趣味对话',
    description: '群聊神回复气泡对话与趣味人设徽章',
    classic: true,
    schemaSnippet:
      '{"id":"blk_fun","type":"fun_dialogues","title":"趣味对话与名场面","data":{"quotes":[{"messages":[{"sender":"昵称","content":"原话","sourceMessageId":"消息ID"}],"note":"笑点说明","sourceMessageIds":["消息ID"]}],"badges":[{"title":"趣味称号","owner":"昵称","note":"上榜理由"}]}}'
  },
  keywords_cloud: {
    type: 'keywords_cloud',
    defaultTitle: '今日关键词',
    shortLabel: '关键词',
    description: '高频核心词与热梗词云',
    classic: true,
    schemaSnippet:
      '{"id":"blk_keywords","type":"keywords_cloud","title":"今日关键词","data":{"keywords":[{"text":"关键词","weight":3}]}}'
  },
  custom_richtext: {
    type: 'custom_richtext',
    defaultTitle: '编辑洞察与提示',
    shortLabel: '自定义章节',
    description: '受控富文本章节（段落/要点/提醒框/引语），严禁原始 HTML',
    classic: false,
    schemaSnippet:
      '{"id":"blk_custom","type":"custom_richtext","title":"自定义章节标题","data":{"nodes":[{"kind":"callout","tone":"info|warning|highlight","title":"可选小标题","text":"提示内容"},{"kind":"paragraph","text":"正文段落"},{"kind":"bullets","items":["要点1","要点2"]}]}}'
  }
}

export const getBlockRegistryMetadata = (type: ReportBlockType): BlockRegistryMetadata =>
  REPORT_BLOCK_REGISTRY[type]

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

/** 剥离模型可能夹带的 HTML/脚本/样式标签，避免结构化文档中混入可执行标记。 */
export const stripUnsafeMarkup = (value: string): string =>
  value
    .replace(/<\s*(script|style|iframe|object|embed)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\/?[a-z][a-z0-9-]*(?:\s+[^>]*)?>/gi, '')
    .replace(/\b(?:javascript|vbscript)\s*:/gi, '')
    .replace(/\s+/g, ' ')
    .trim()

const asString = (value: unknown): string =>
  typeof value === 'string' ? stripUnsafeMarkup(value) : ''

const asNullableString = (value: unknown): string | null => {
  const s = asString(value)
  return s || null
}

const asNumber = (value: unknown, fallback = 0): number => {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

const asStrings = (value: unknown, limit = 12): string[] =>
  asArray(value).map(asString).filter(Boolean).slice(0, limit)

const truncate = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text

const isInternalId = (value: string): boolean =>
  /@chatroom$/i.test(value) || /^wxid_/i.test(value) || /^[a-z0-9_-]{18,}$/i.test(value)

const sanitizePerson = (value: unknown): string => {
  const name = asString(value)
  if (!name || isInternalId(name)) return '群成员'
  if (name === '微信系统消息') return ''
  return name
}

/** 仅放行 http/https 链接，阻断 javascript:/data:/file: 等危险协议。 */
export const sanitizeSafeHttpUrl = (value: unknown): string | undefined => {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return undefined
  if (!/^https?:\/\/[^\s<>"']+$/i.test(raw)) return undefined
  return raw.slice(0, 512)
}

const normalizeHeat = (value: unknown): '高' | '中' | '低' => {
  const s = asString(value)
  if (s.includes('高')) return '高'
  if (s.includes('低')) return '低'
  return '中'
}

export const extractJsonFromLlm = (raw: string): unknown => {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) {
    throw new Error('AI 未返回可解析的 JSON 对象')
  }
  const slice = cleaned.slice(start, end + 1)
  try {
    return JSON.parse(slice)
  } catch (strictError) {
    try {
      return JSON.parse(jsonrepair(slice))
    } catch (repairError) {
      throw new Error(
        `日报 JSON 修复失败：${repairError instanceof Error ? repairError.message : String(repairError)}`,
        { cause: strictError }
      )
    }
  }
}

function normalizeBlock(
  raw: unknown,
  index: number,
  density: ReportDensitySpec,
  validImageRefs: Set<string>,
  facts: ReportDocumentFacts
): ReportBlock | null {
  const obj = asObject(raw)
  const type = asString(obj.type) as ReportBlockType
  if (!(type in REPORT_BLOCK_REGISTRY)) return null
  const reg = REPORT_BLOCK_REGISTRY[type]
  const id = asString(obj.id) || `blk_${index + 1}_${type}`
  const title = truncate(asString(obj.title) || reg.defaultTitle, 40)
  const subtitle = asString(obj.subtitle) ? truncate(asString(obj.subtitle), 60) : undefined
  const priorityRaw = asString(obj.priority)
  const priority: 'high' | 'normal' | 'low' | undefined =
    priorityRaw === 'high' || priorityRaw === 'low' || priorityRaw === 'normal'
      ? priorityRaw
      : undefined
  const sourceMessageIds = asStrings(obj.sourceMessageIds, 16)
  const data = asObject(obj.data)
  const base = {
    id,
    title,
    ...(subtitle ? { subtitle } : {}),
    ...(priority ? { priority } : {}),
    ...(sourceMessageIds.length ? { sourceMessageIds } : {})
  }

  switch (type) {
    case 'headline_news': {
      const items: HeadlineNewsItem[] = asArray(data.items)
        .map((entry, idx) => {
          const item = asObject(entry)
          const itemTitle = truncate(asString(item.title), 60)
          const lead = truncate(asString(item.lead), density.maxSummaryChars)
          const imageRef = asString(item.imageRef)
          return {
            id: asString(item.id) || `${id}_h_${idx + 1}`,
            title: itemTitle,
            lead,
            ...(asString(item.tag) ? { tag: truncate(asString(item.tag), 16) } : {}),
            ...(asString(item.timeLabel)
              ? { timeLabel: truncate(asString(item.timeLabel), 20) }
              : {}),
            ...(asString(item.impact)
              ? { impact: truncate(asString(item.impact), density.maxDetailChars) }
              : {}),
            ...(imageRef && validImageRefs.has(imageRef) ? { imageRef } : {}),
            ...(asStrings(item.sourceMessageIds, 8).length
              ? { sourceMessageIds: asStrings(item.sourceMessageIds, 8) }
              : {})
          }
        })
        .filter((it) => it.title && it.lead)
        .slice(0, density.maxHeadlines)
      return items.length ? { ...base, type, data: { items } } : null
    }

    case 'event_timeline': {
      const events: EventTimelineItem[] = asArray(data.events)
        .map((entry) => {
          const item = asObject(entry)
          return {
            time: truncate(asString(item.time) || '--:--', 24),
            title: truncate(asString(item.title), 48),
            detail: truncate(asString(item.detail), density.maxDetailChars),
            participants: asArray(item.participants)
              .map(sanitizePerson)
              .filter(Boolean)
              .slice(0, 5),
            ...(asString(item.outcome) ? { outcome: truncate(asString(item.outcome), 100) } : {}),
            ...(asStrings(item.sourceMessageIds, 8).length
              ? { sourceMessageIds: asStrings(item.sourceMessageIds, 8) }
              : {})
          }
        })
        .filter((it) => it.title || it.detail)
        .slice(0, density.maxTimelineEvents)
      return events.length ? { ...base, type, data: { events } } : null
    }

    case 'topic_discussions': {
      const topics: TopicDiscussionItem[] = asArray(data.topics)
        .map((entry) => {
          const item = asObject(entry)
          const imageRef = asString(item.imageRef)
          const conclusions = asArray(item.conclusions)
            .map((c) => {
              const co = asObject(c)
              const text = truncate(asString(co.text || c), density.maxDetailChars)
              const src = asStrings(co.sourceMessageIds, 6)
              return text ? { text, ...(src.length ? { sourceMessageIds: src } : {}) } : null
            })
            .filter((c): c is NonNullable<typeof c> => Boolean(c))
            .slice(0, density.maxConclusionsPerTopic)
          return {
            title: truncate(asString(item.title), 60),
            ...(asString(item.timeRange)
              ? { timeRange: truncate(asString(item.timeRange), 28) }
              : {}),
            heat: normalizeHeat(item.heat),
            summary: truncate(asString(item.summary), density.maxSummaryChars),
            ...(conclusions.length ? { conclusions } : {}),
            participants: asArray(item.participants)
              .map(sanitizePerson)
              .filter(Boolean)
              .slice(0, 6),
            keywords: asStrings(item.keywords, 5),
            ...(imageRef && validImageRefs.has(imageRef) ? { imageRef } : {}),
            ...(asStrings(item.sourceMessageIds, 10).length
              ? { sourceMessageIds: asStrings(item.sourceMessageIds, 10) }
              : {})
          }
        })
        .filter((it) => it.title && it.summary)
        .slice(0, density.maxTopics)
      return topics.length ? { ...base, type, data: { topics } } : null
    }

    case 'viewpoint_comparison': {
      const comparisons: ViewpointComparisonItem[] = asArray(data.comparisons)
        .map((entry) => {
          const item = asObject(entry)
          const kindRaw = asString(item.kind)
          const kind: ViewpointComparisonItem['kind'] =
            kindRaw === 'reversal' || kindRaw === 'options' ? kindRaw : 'debate'
          const sides = asArray(item.sides)
            .map((s) => {
              const so = asObject(s)
              const label = truncate(asString(so.label), 40)
              const points = asStrings(so.points, 4).map((p) => truncate(p, density.maxDetailChars))
              return label && points.length
                ? {
                    label,
                    speakers: asArray(so.speakers).map(sanitizePerson).filter(Boolean).slice(0, 4),
                    points
                  }
                : null
            })
            .filter((s): s is NonNullable<typeof s> => Boolean(s))
            .slice(0, 3)
          return {
            topic: truncate(asString(item.topic), 64),
            kind,
            sides,
            ...(asString(item.verdict)
              ? { verdict: truncate(asString(item.verdict), density.maxDetailChars) }
              : {}),
            ...(asStrings(item.sourceMessageIds, 8).length
              ? { sourceMessageIds: asStrings(item.sourceMessageIds, 8) }
              : {})
          }
        })
        .filter((it) => it.topic && it.sides.length >= 2)
        .slice(0, density.maxComparisons)
      return comparisons.length ? { ...base, type, data: { comparisons } } : null
    }

    case 'photo_stories': {
      const items: PhotoStoryItem[] = asArray(data.items)
        .map((entry) => {
          const item = asObject(entry)
          const imageRef = asString(item.imageRef)
          if (!imageRef || !validImageRefs.has(imageRef)) return null
          return {
            imageRef,
            sender: sanitizePerson(item.sender) || '群成员',
            time: truncate(asString(item.time), 20),
            caption: truncate(asString(item.caption), density.maxSummaryChars),
            ...(density.includeOcrInPhotoStory && asString(item.ocrExcerpt)
              ? { ocrExcerpt: truncate(asString(item.ocrExcerpt), 120) }
              : {}),
            ...(asString(item.contextNote)
              ? { contextNote: truncate(asString(item.contextNote), 100) }
              : {}),
            tags: asStrings(item.tags, 5),
            ...(asStrings(item.sourceMessageIds, 6).length
              ? { sourceMessageIds: asStrings(item.sourceMessageIds, 6) }
              : {})
          }
        })
        .filter((it): it is NonNullable<typeof it> => Boolean(it && it.caption))
        .slice(0, density.maxImages)
      return items.length ? { ...base, type, data: { items } } : null
    }

    case 'important_messages': {
      const items: ImportantMessageItem[] = asArray(data.items)
        .map((entry) => {
          const item = asObject(entry)
          const importance = asNumber(item.importance, 0.8)
          if (importance > 0 && importance < density.minConfidence) return null
          const sender = sanitizePerson(item.sender)
          const content = truncate(asString(item.content), density.maxDetailChars)
          if (!sender || !content) return null
          return {
            sender,
            time: truncate(asString(item.time), 20),
            content,
            reason: truncate(asString(item.reason || item.note), density.maxDetailChars),
            importance,
            ...(asStrings(item.sourceMessageIds, 6).length
              ? { sourceMessageIds: asStrings(item.sourceMessageIds, 6) }
              : {})
          }
        })
        .filter((it): it is NonNullable<typeof it> => Boolean(it))
        .slice(0, density.maxImportantMessages)
      return items.length ? { ...base, type, data: { items } } : null
    }

    case 'tech_intel': {
      const items: TechIntelItem[] = asArray(data.items)
        .map((entry) => {
          const item = asObject(entry)
          const itemTitle = truncate(asString(item.title), 64)
          const summary = truncate(asString(item.summary), density.maxSummaryChars)
          if (!itemTitle || !summary) return null
          const url = sanitizeSafeHttpUrl(item.url)
          const sender = sanitizePerson(item.sender)
          return {
            category: truncate(asString(item.category) || '工程实践', 20),
            title: itemTitle,
            summary,
            ...(asString(item.metricsOrParams)
              ? { metricsOrParams: truncate(asString(item.metricsOrParams), 100) }
              : {}),
            ...(sender ? { sender } : {}),
            ...(url ? { url } : {}),
            ...(asStrings(item.sourceMessageIds, 8).length
              ? { sourceMessageIds: asStrings(item.sourceMessageIds, 8) }
              : {})
          }
        })
        .filter((it): it is NonNullable<typeof it> => Boolean(it))
        .slice(0, density.maxTechIntel)
      return items.length ? { ...base, type, data: { items } } : null
    }

    case 'data_charts': {
      const allowedKinds: DataChartKind[] = [
        'top_speakers',
        'hourly_activity',
        'topic_heat',
        'voice_leaderboard'
      ]
      const requested = asStrings(data.charts, 4).filter((c): c is DataChartKind =>
        allowedKinds.includes(c as DataChartKind)
      )
      const candidates: DataChartKind[] = requested.length
        ? requested
        : ['top_speakers', 'hourly_activity']
      const usable = candidates.filter((kind) => {
        if (kind === 'top_speakers') return facts.topSpeakers.length > 0
        if (kind === 'hourly_activity') return facts.hourlyActivity.length > 0
        if (kind === 'voice_leaderboard') return facts.voiceLeaderboard.length > 0
        if (kind === 'topic_heat') return (facts.topicHeat?.length || 0) > 0
        return false
      })
      if (!usable.length) return null
      const commentary = asString(data.commentary)
      return {
        ...base,
        type,
        data: {
          charts: usable,
          ...(commentary ? { commentary: truncate(commentary, 120) } : {})
        }
      }
    }

    case 'resource_links': {
      const items: ResourceLinkItem[] = asArray(data.items)
        .map((entry) => {
          const item = asObject(entry)
          const itemTitle = truncate(asString(item.title), 64)
          const description = truncate(asString(item.description), density.maxDetailChars)
          if (!itemTitle || !description) return null
          const url = sanitizeSafeHttpUrl(item.url)
          const sender = sanitizePerson(item.sender)
          return {
            title: itemTitle,
            description,
            ...(asString(item.category) ? { category: truncate(asString(item.category), 16) } : {}),
            ...(url ? { url } : {}),
            ...(sender ? { sender } : {}),
            ...(asStrings(item.sourceMessageIds, 6).length
              ? { sourceMessageIds: asStrings(item.sourceMessageIds, 6) }
              : {})
          }
        })
        .filter((it): it is NonNullable<typeof it> => Boolean(it))
        .slice(0, density.maxResources)
      return items.length ? { ...base, type, data: { items } } : null
    }

    case 'action_items': {
      const todos: ActionTodoItem[] = asArray(data.todos)
        .map((entry) => {
          const item = asObject(entry)
          const task = truncate(asString(item.task), density.maxDetailChars)
          if (!task) return null
          const ownerRaw = asNullableString(item.owner)
          const owner = ownerRaw ? sanitizePerson(ownerRaw) || null : null
          return {
            task,
            owner,
            deadline: asNullableString(item.deadline),
            topic: asNullableString(item.topic),
            ...(asString(item.note) ? { note: truncate(asString(item.note), 100) } : {}),
            ...(asStrings(item.sourceMessageIds, 6).length
              ? { sourceMessageIds: asStrings(item.sourceMessageIds, 6) }
              : {})
          }
        })
        .filter((it): it is NonNullable<typeof it> => Boolean(it))
        .slice(0, density.maxTodos)

      const unresolved: ActionUnresolvedItem[] = asArray(data.unresolved)
        .map((entry) => {
          const item = asObject(entry)
          const question = truncate(asString(item.question), density.maxDetailChars)
          const note = truncate(asString(item.note), density.maxDetailChars)
          if (!question || !note) return null
          const statusRaw = asString(item.status)
          const status: ActionUnresolvedItem['status'] =
            statusRaw === '暂未回答' || statusRaw === '进行中' ? statusRaw : '待跟进'
          const ownerRaw = asNullableString(item.owner)
          return {
            question,
            owner: ownerRaw ? sanitizePerson(ownerRaw) || null : null,
            status,
            note,
            lastDiscussedAt: asNullableString(item.lastDiscussedAt),
            ...(asStrings(item.sourceMessageIds, 6).length
              ? { sourceMessageIds: asStrings(item.sourceMessageIds, 6) }
              : {})
          }
        })
        .filter((it): it is NonNullable<typeof it> => Boolean(it))
        .slice(0, density.maxUnresolved)

      return todos.length || unresolved.length
        ? { ...base, type, data: { todos, unresolved } }
        : null
    }

    case 'qa_pairs': {
      const items: QaPairItem[] = asArray(data.items)
        .map((entry) => {
          const item = asObject(entry)
          const question = truncate(asString(item.question), density.maxDetailChars)
          const answer = truncate(asString(item.answer), density.maxSummaryChars)
          if (!question || !answer) return null
          const answerer = sanitizePerson(item.answerer)
          return {
            question,
            answer,
            ...(answerer ? { answerer } : {}),
            resolved: item.resolved !== false,
            ...(asStrings(item.sourceMessageIds, 6).length
              ? { sourceMessageIds: asStrings(item.sourceMessageIds, 6) }
              : {})
          }
        })
        .filter((it): it is NonNullable<typeof it> => Boolean(it))
        .slice(0, density.maxQa)
      return items.length ? { ...base, type, data: { items } } : null
    }

    case 'fun_dialogues': {
      const quotes: FunDialogueQuote[] = asArray(data.quotes)
        .map((entry) => {
          const item = asObject(entry)
          const messages = asArray(item.messages)
            .map((m) => {
              const mo = asObject(m)
              const sender = sanitizePerson(mo.sender)
              const content = truncate(asString(mo.content), 96)
              if (!sender || !content) return null
              const sourceMessageId = asString(mo.sourceMessageId)
              return { sender, content, ...(sourceMessageId ? { sourceMessageId } : {}) }
            })
            .filter((m): m is NonNullable<typeof m> => Boolean(m))
            .slice(0, density.maxQuoteMessages)
          if (!messages.length) return null
          return {
            messages,
            note: truncate(asString(item.note), 100),
            ...(asStrings(item.sourceMessageIds, 8).length
              ? { sourceMessageIds: asStrings(item.sourceMessageIds, 8) }
              : {})
          }
        })
        .filter((it): it is NonNullable<typeof it> => Boolean(it))
        .slice(0, density.maxQuotes)

      const badges: FunDialogueBadge[] = asArray(data.badges)
        .map((entry) => {
          const item = asObject(entry)
          const badgeTitle = truncate(asString(item.title), 24)
          const owner = sanitizePerson(item.owner)
          const note = truncate(asString(item.note), 64)
          return badgeTitle && owner ? { title: badgeTitle, owner, note } : null
        })
        .filter((b): b is NonNullable<typeof b> => Boolean(b))
        .slice(0, 3)

      return quotes.length || badges.length
        ? { ...base, type, data: { quotes, ...(badges.length ? { badges } : {}) } }
        : null
    }

    case 'keywords_cloud': {
      const keywords: KeywordCloudItem[] = asArray(data.keywords)
        .map((entry, idx) => {
          if (typeof entry === 'string') {
            const text = truncate(stripUnsafeMarkup(entry), 20)
            const weight: 1 | 2 | 3 = idx < 2 ? 3 : idx < 6 ? 2 : 1
            return text ? { text, weight } : null
          }
          const item = asObject(entry)
          const text = truncate(asString(item.text), 20)
          if (!text) return null
          const w = asNumber(item.weight, 1)
          const weight: 1 | 2 | 3 = w >= 3 ? 3 : w >= 2 ? 2 : 1
          return { text, weight }
        })
        .filter((k): k is NonNullable<typeof k> => Boolean(k))
        .slice(0, density.maxKeywords)
      return keywords.length ? { ...base, type, data: { keywords } } : null
    }

    case 'custom_richtext': {
      const nodes: SafeRichTextNode[] = asArray(data.nodes)
        .map((entry): SafeRichTextNode | null => {
          if (typeof entry === 'string') {
            const text = truncate(stripUnsafeMarkup(entry), density.maxSummaryChars)
            return text ? { kind: 'paragraph', text } : null
          }
          const item = asObject(entry)
          const kind = asString(item.kind)
          if (kind === 'bullets') {
            const items = asStrings(item.items, 8).map((s) => truncate(s, density.maxDetailChars))
            return items.length ? { kind: 'bullets', items } : null
          }
          if (kind === 'callout') {
            const text = truncate(asString(item.text), density.maxSummaryChars)
            if (!text) return null
            const toneRaw = asString(item.tone)
            const tone: 'info' | 'warning' | 'highlight' =
              toneRaw === 'warning' || toneRaw === 'highlight' ? toneRaw : 'info'
            const calloutTitle = asString(item.title)
            return {
              kind: 'callout',
              tone,
              ...(calloutTitle ? { title: truncate(calloutTitle, 32) } : {}),
              text
            }
          }
          if (kind === 'quote') {
            const text = truncate(asString(item.text), density.maxSummaryChars)
            if (!text) return null
            const attribution = sanitizePerson(item.attribution)
            return { kind: 'quote', text, ...(attribution ? { attribution } : {}) }
          }
          const text = truncate(asString(item.text), density.maxSummaryChars)
          return text ? { kind: 'paragraph', text } : null
        })
        .filter((n): n is SafeRichTextNode => Boolean(n))
        .slice(0, 8)
      return nodes.length ? { ...base, type, data: { nodes } } : null
    }
  }
}

export const countBlockItems = (block: ReportBlock): number => {
  switch (block.type) {
    case 'headline_news':
      return block.data.items.length
    case 'event_timeline':
      return block.data.events.length
    case 'topic_discussions':
      return block.data.topics.length
    case 'viewpoint_comparison':
      return block.data.comparisons.length
    case 'photo_stories':
      return block.data.items.length
    case 'important_messages':
      return block.data.items.length
    case 'tech_intel':
      return block.data.items.length
    case 'data_charts':
      return block.data.charts.length
    case 'resource_links':
      return block.data.items.length
    case 'action_items':
      return block.data.todos.length + block.data.unresolved.length
    case 'qa_pairs':
      return block.data.items.length
    case 'fun_dialogues':
      return block.data.quotes.length + (block.data.badges?.length || 0)
    case 'keywords_cloud':
      return block.data.keywords.length
    case 'custom_richtext':
      return block.data.nodes.length
  }
}

export const extractDigestMetaFromBlocks = (
  headerSummary: string,
  blocks: ReportBlock[],
  images: Record<string, ReportEvidenceImage>
): ReportDigestMeta => {
  const headlines: ReportDigestHeadline[] = []
  const categories: ReportDigestCategoryStat[] = []
  const previewImages: ReportDigestPreviewImage[] = []
  let totalItems = 0

  for (const block of blocks) {
    const count = countBlockItems(block)
    totalItems += count
    categories.push({
      type: block.type,
      label: REPORT_BLOCK_REGISTRY[block.type].shortLabel,
      count
    })

    if (block.type === 'headline_news') {
      for (const item of block.data.items.slice(0, 4)) {
        headlines.push({
          id: item.id,
          title: item.title,
          blockId: block.id,
          tag: item.tag,
          timeLabel: item.timeLabel
        })
      }
    } else if (block.type === 'tech_intel' && headlines.length < 4) {
      for (const item of block.data.items.slice(0, 4 - headlines.length)) {
        headlines.push({
          id: `${block.id}_${headlines.length + 1}`,
          title: item.title,
          blockId: block.id,
          tag: item.category
        })
      }
    } else if (block.type === 'topic_discussions' && headlines.length < 4) {
      for (const topic of block.data.topics.slice(0, 4 - headlines.length)) {
        headlines.push({
          id: `${block.id}_${headlines.length + 1}`,
          title: topic.title,
          blockId: block.id,
          tag: `${topic.heat}热`,
          timeLabel: topic.timeRange
        })
      }
    } else if (block.type === 'action_items' && headlines.length < 3) {
      for (const todo of block.data.todos.slice(0, 3 - headlines.length)) {
        headlines.push({
          id: `${block.id}_${headlines.length + 1}`,
          title: todo.task,
          blockId: block.id,
          tag: '待办'
        })
      }
    }

    if (block.type === 'photo_stories') {
      for (const item of block.data.items.slice(0, 3)) {
        if (previewImages.length >= 3) break
        const img = images[item.imageRef]
        previewImages.push({
          imageRef: item.imageRef,
          caption: item.caption,
          blockId: block.id,
          ...(img?.dataUrl ? { dataUrl: img.dataUrl } : {})
        })
      }
    }
  }

  return {
    leadSummary: truncate(headerSummary || '基于已读取聊天记录生成的 AI 群聊日报。', 140),
    headlines: headlines.slice(0, 4),
    categories: categories.slice(0, 6),
    previewImages,
    totalItems
  }
}

export interface ReportV2ValidationResult {
  valid: boolean
  errors: string[]
}

/** 校验产出的 ReportDocumentV2 是否符合版本契约、受控模块白名单与安全边界。 */
export const validateReportDocumentV2 = (doc: ReportDocumentV2): ReportV2ValidationResult => {
  const errors: string[] = []
  if (doc.schemaVersion !== REPORT_DOCUMENT_SCHEMA_VERSION) {
    errors.push(`schemaVersion 必须为 ${REPORT_DOCUMENT_SCHEMA_VERSION}`)
  }
  if (!doc.id?.trim()) errors.push('缺少文档 id')
  if (!doc.meta?.groupName?.trim()) errors.push('缺少群聊名称')
  if (!doc.header?.title?.trim()) errors.push('缺少日报标题')
  if (!doc.header?.summary?.trim()) errors.push('缺少日报导语摘要')
  if (!Array.isArray(doc.blocks) || doc.blocks.length === 0) {
    errors.push('blocks 至少包含 1 个有效受控模块')
  }

  const seenIds = new Set<string>()
  const allowedSet = new Set(doc.meta?.generationConfig?.effectiveAllowedBlocks || [])
  for (const block of doc.blocks || []) {
    if (!(block.type in REPORT_BLOCK_REGISTRY)) {
      errors.push(`未知模块类型: ${String(block.type)}`)
      continue
    }
    if (seenIds.has(block.id)) {
      errors.push(`重复模块 id: ${block.id}`)
    }
    seenIds.add(block.id)
    if (
      doc.meta?.generationConfig?.moduleMode === 'manual' &&
      allowedSet.size > 0 &&
      !allowedSet.has(block.type)
    ) {
      errors.push(`手动模式下出现未勾选模块: ${block.type}`)
    }
    if (countBlockItems(block) === 0) {
      errors.push(`模块 ${block.id} (${block.type}) 不得为空`)
    }
  }

  const serialized = JSON.stringify({ header: doc.header, blocks: doc.blocks })
  if (/<\s*script\b|javascript:/i.test(serialized)) {
    errors.push('文档正文中检测到被禁止的脚本或协议标记')
  }

  return { valid: errors.length === 0, errors }
}

export interface AssembleReportV2Input {
  id: string
  rawLlmOutput: string
  config: ReportGenerationConfig
  configSnapshot: ReportGenerationConfigSnapshot
  metaBase: Omit<ReportDocumentV2['meta'], 'generationConfig'>
  facts: ReportDocumentFacts
  evidenceIndex: ReportDocumentV2['evidenceIndex']
}

export const parseAndAssembleReportV2 = (input: AssembleReportV2Input): ReportDocumentV2 => {
  const density = getReportDensitySpec(input.config.density)
  const strategy = getReportStrategy(input.config.strategyId)
  const allowedList = resolveEffectiveAllowedBlocks(input.config)
  const allowedSet = new Set<ReportBlockType>(allowedList)
  const validImageRefs = new Set(Object.keys(input.evidenceIndex.images))
  const root = asObject(extractJsonFromLlm(input.rawLlmOutput))
  const headerRaw = asObject(root.header)

  let blocks: ReportBlock[] = asArray(root.blocks)
    .map((entry, idx) => normalizeBlock(entry, idx, density, validImageRefs, input.facts))
    .filter((b): b is ReportBlock => Boolean(b))
    .filter((b) => allowedSet.has(b.type))

  if (
    allowedSet.has('photo_stories') &&
    !blocks.some((b) => b.type === 'photo_stories') &&
    validImageRefs.size > 0 &&
    density.maxImages > 0
  ) {
    const autoItems: PhotoStoryItem[] = Object.entries(input.evidenceIndex.images)
      .slice(0, density.maxImages)
      .map(([imageRef, img]) => ({
        imageRef,
        sender: img.sender,
        time: img.time,
        caption: truncate(img.aiDescription, density.maxSummaryChars),
        ...(density.includeOcrInPhotoStory && img.ocrText
          ? { ocrExcerpt: truncate(img.ocrText, 120) }
          : {}),
        tags: img.tags.slice(0, 4)
      }))
    if (autoItems.length) {
      blocks.push({
        id: 'blk_auto_photo_stories',
        type: 'photo_stories',
        title: REPORT_BLOCK_REGISTRY.photo_stories.defaultTitle,
        data: { items: autoItems }
      })
    }
  }

  if (
    allowedSet.has('data_charts') &&
    !blocks.some((b) => b.type === 'data_charts') &&
    input.facts.topSpeakers.length > 0 &&
    input.config.moduleMode === 'manual'
  ) {
    const charts: DataChartKind[] = ['top_speakers']
    if (input.facts.hourlyActivity.length > 0) charts.push('hourly_activity')
    blocks.push({
      id: 'blk_auto_data_charts',
      type: 'data_charts',
      title: REPORT_BLOCK_REGISTRY.data_charts.defaultTitle,
      data: { charts }
    })
  }

  if (input.config.moduleMode === 'manual') {
    const orderMap = new Map<ReportBlockType, { order: number; customTitle?: string }>()
    for (const item of input.config.modules) {
      if (item.enabled)
        orderMap.set(item.type, { order: item.order, customTitle: item.customTitle })
    }
    blocks = blocks
      .map((block) => {
        const spec = orderMap.get(block.type)
        if (!spec?.customTitle) return block
        return { ...block, title: spec.customTitle }
      })
      .sort((a, b) => (orderMap.get(a.type)?.order ?? 999) - (orderMap.get(b.type)?.order ?? 999))
  }

  const summaryText = truncate(
    asString(headerRaw.summary) || asString(root.overview) || '今日群聊已按所选策略完成整理。',
    density.maxSummaryChars + 40
  )

  if (!blocks.length) {
    if (asString(headerRaw.summary) || asString(root.overview)) {
      blocks = [
        {
          id: 'blk_fallback_summary',
          type: 'custom_richtext',
          title: '今日要点汇总',
          data: { nodes: [{ kind: 'paragraph', text: summaryText }] }
        }
      ]
    } else {
      throw new Error('AI 日报未产出有效内容模块')
    }
  }

  const topicBlock = blocks.find(
    (b): b is Extract<ReportBlock, { type: 'topic_discussions' }> => b.type === 'topic_discussions'
  )
  const facts: ReportDocumentFacts = {
    ...input.facts,
    ...(topicBlock
      ? {
          topicHeat: topicBlock.data.topics.map((t) => ({
            topic: t.title,
            score: t.heat === '高' ? 100 : t.heat === '中' ? 65 : 35
          }))
        }
      : {})
  }

  const headerTitle = truncate(
    asString(headerRaw.title) || `${input.metaBase.groupName} · ${strategy.name}`,
    48
  )
  const header: ReportDocumentV2['header'] = {
    kicker: truncate(asString(headerRaw.kicker) || strategy.defaultKicker, 40),
    title: headerTitle,
    summary: summaryText,
    ...(asString(headerRaw.keyTakeaway)
      ? { keyTakeaway: truncate(asString(headerRaw.keyTakeaway), density.maxDetailChars) }
      : {}),
    ...(asString(headerRaw.pendingNote)
      ? { pendingNote: truncate(asString(headerRaw.pendingNote), density.maxDetailChars) }
      : {}),
    statusLine: truncate(
      asString(headerRaw.statusLine) ||
        `${strategy.name} · ${density.label}模式 · 共 ${blocks.length} 个模块`,
      80
    )
  }

  const digestMeta = extractDigestMetaFromBlocks(header.summary, blocks, input.evidenceIndex.images)

  return {
    schemaVersion: REPORT_DOCUMENT_SCHEMA_VERSION,
    id: input.id,
    meta: {
      ...input.metaBase,
      generationConfig: input.configSnapshot
    },
    header,
    digestMeta,
    blocks,
    facts,
    evidenceIndex: input.evidenceIndex
  }
}

export const buildFallbackReportV2FromText = (
  input: Omit<AssembleReportV2Input, 'rawLlmOutput'>,
  rawText: string
): ReportDocumentV2 => {
  const strategy = getReportStrategy(input.config.strategyId)
  const density = getReportDensitySpec(input.config.density)
  const cleanedLines = stripUnsafeMarkup(
    rawText.replace(/```[\s\S]*?```/g, (m) => m.replace(/```[a-z]*\n?/gi, '').replace(/```/g, ''))
  )
    .split(/[。\n]+/)
    .map((line) => line.trim())
    .filter((line) => line && !/^[{}[\],]+$/.test(line))
    .slice(0, 10)
  const lead = truncate(cleanedLines[0] || '已完成本次群聊内容整理。', density.maxSummaryChars)
  const nodes: SafeRichTextNode[] =
    cleanedLines.length > 1
      ? [
          {
            kind: 'callout',
            tone: 'info',
            title: '自动兼容排版',
            text: '模型返回了非标准 JSON 格式，已由宿主安全转换为结构化摘要。'
          },
          {
            kind: 'bullets',
            items: cleanedLines.slice(0, 8).map((l) => truncate(l, density.maxDetailChars))
          }
        ]
      : [{ kind: 'paragraph', text: lead }]

  const blocks: ReportBlock[] = [
    {
      id: 'blk_fallback_richtext',
      type: 'custom_richtext',
      title: `${strategy.name}摘要`,
      data: { nodes }
    }
  ]
  if (input.facts.topSpeakers.length > 0 && input.config.moduleMode !== 'manual') {
    blocks.push({
      id: 'blk_fallback_charts',
      type: 'data_charts',
      title: REPORT_BLOCK_REGISTRY.data_charts.defaultTitle,
      data: {
        charts: input.facts.hourlyActivity.length
          ? ['top_speakers', 'hourly_activity']
          : ['top_speakers']
      }
    })
  }
  const digestMeta = extractDigestMetaFromBlocks(lead, blocks, input.evidenceIndex.images)
  return {
    schemaVersion: REPORT_DOCUMENT_SCHEMA_VERSION,
    id: input.id,
    meta: {
      ...input.metaBase,
      warnings: [
        ...(input.metaBase.warnings || []),
        '模型输出未完全符合 JSON 协议，已安全降级排版'
      ],
      generationConfig: input.configSnapshot
    },
    header: {
      kicker: strategy.defaultKicker,
      title: `${input.metaBase.groupName} · ${strategy.name}`,
      summary: lead,
      statusLine: `${strategy.name} · ${density.label}模式`
    },
    digestMeta,
    blocks,
    facts: input.facts,
    evidenceIndex: input.evidenceIndex
  }
}
