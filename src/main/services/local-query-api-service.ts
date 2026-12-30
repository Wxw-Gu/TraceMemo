import {
  isReady,
  iterateMessagesAsync,
  listContactsAsync,
  listMessagesAsync,
  locateMessageAsync,
  type FormattedContact,
  type FormattedMessage
} from './chat-service'
import { resolveContact } from './contact-resolution-service'
import { sourceMessageId } from '../knowledge/message-identity'
import type { KnowledgeSearchService } from '../knowledge/knowledge-search-service'
import { inferAiSearchTimeRange } from '../../shared/ai-search'
import { KNOWLEDGE_FRESHNESS_TOLERANCE_MS } from '../../shared/knowledge'
import type {
  QueryCapabilitiesResponse,
  QueryCorpusScope,
  QueryEvidenceItem,
  QueryMessage,
  QueryMessageType,
  QueryTimeRange,
  ResolvedCorpusScope,
  ResolvedTimeRange,
  QueryIndexCoverage,
  QueryImageTextCoverage,
  QuerySearchTimings,
  QueryMessagesRequest,
  SearchMessagesRequest,
  MessageContextRequest,
  ConversationOverviewRequest,
  VoiceTranscribeItem,
  VoiceTranscribeRequest,
  VoiceTranscribeResponse
} from '../../shared/local-query-api'
// messageRef 编解码是 main 与 renderer 共用的契约，只定义一次（`src/shared/local-query-api.ts`）：
// 两侧各写一份 base64url 实现会悄悄漂移，那会让「跳转到原聊天」偶发失效。
import {
  encodeMessageRef as toRef,
  decodeMessageRef as fromRef,
  normalizeMessageIdentity,
  VOICE_TRANSCRIBE_DEFAULT_WAIT_MS,
  VOICE_TRANSCRIBE_MAX_REFS,
  VOICE_TRANSCRIBE_MAX_WAIT_MS
} from '../../shared/local-query-api'
import type { VoiceMessageReference, VoiceTranscriptSnapshot } from '../../shared/voice-recognition'
import { voiceMessageReferenceOf } from '../voice-pipeline/voice-message-identity'
import type {
  VoiceTranscriptionGateway,
  VoiceTranscriptionOutcome
} from '../voice-pipeline/voice-transcription-gateway'
import {
  IMAGE_TEXT_BACKFILL_TIER_LABEL,
  describeImageTextCoverage,
  describeImageTextCoveredRanges,
  imageTextCoverageState,
  type ImageTextIndexCoverage
} from '../../shared/image-text-index'
import { toEvidenceDisplayText } from '../../shared/knowledge'

const LIMIT_MAX = 200
const CONTEXT_MAX = 50
/** 会话概览直读源数据时的上限（与派生索引的会话概览同量级）。 */
const OVERVIEW_SOURCE_CAP = 2000
/** 会话概览最多挑选多少条代表证据（与派生索引的候选上限一致）。 */
const OVERVIEW_EVIDENCE_TARGET = 60
const OVERVIEW_CHUNK_GAP_MS = 2 * 60 * 60 * 1000
const OVERVIEW_CHUNK_MAX_MESSAGES = 24
const kinds: QueryMessageType[] = ['text', 'image', 'voice', 'video', 'file', 'link', 'sticker', 'system', 'other']

/**
 * 查询触发追赶同步后最多等待多久（`QUERY_FRESHNESS_WAIT_BUDGET`）。
 *
 * 一次完整 pass 的耗时以分钟计，远超任何交互预算。所以这个预算只用来兜住「已经很接近追平」
 * 的情况：追不上就按当前覆盖如实回答并让后台继续追，而不是把查询卡在索引上。
 *
 * 2 秒连"索引已经快跑完"都等不到，就会出现**索引正在追、查询却拿旧覆盖下结论**的矛盾表现。
 * 15 秒仍远小于一次完整 pass，不会把查询卡住，但足以覆盖"追平在即"的绝大多数情况。
 */
const QUERY_FRESHNESS_WAIT_BUDGET_MS = 15000

/**
 * 两次由查询触发的追赶之间的最小间隔，避免每个 Query 都重跑一遍索引。
 */
const QUERY_CATCH_UP_MIN_INTERVAL_MS = 30 * 1000

/**
 * 值得为它跑一遍索引的最小落后量（下限）。
 *
 * 追赶一遍的成本以分钟计，因此几秒钟/一两分钟的落后并不值得触发。真正的门槛是
 * `max(这个下限, 上一遍实际耗时)` —— 见 `LocalQueryApiService.ensureFreshness`。
 * 这样在"源数据一直在长"的情况下会自然收敛：一遍跑完后剩下的落后量约等于这一遍的耗时，
 * 于是不会立刻再触发一遍（否则会变成永不停止的连续索引）。
 */
const QUERY_CATCH_UP_MIN_LAG_MS = 2 * 60 * 1000

/**
 * 请求的时间范围是否已经被派生索引覆盖。
 *
 * 需要覆盖的真实边界是 `min(requestedEnd, sourceLatestAt)`：
 * - 请求范围早于源数据最新时间 → 必须覆盖到 requestedEnd；
 * - 请求范围延伸到"现在" → 覆盖到源数据最新就已经完整（其后本来没有内容）。
 *
 * freshness 与 coverage 共用这**一处**判据，避免两套口径漂移。
 */
function indexCovers(indexLatestAt: number | null, requestedEnd: number, sourceLatestAt: number | null): boolean {
  if (indexLatestAt === null) return false
  const requiredEnd = sourceLatestAt === null ? requestedEnd : Math.min(requestedEnd, sourceLatestAt)
  return indexLatestAt + KNOWLEDGE_FRESHNESS_TOLERANCE_MS >= requiredEnd
}

/**
 * `ResolvedTimeRange` 用的是 **epoch 秒**（Local Query API contract），
 * 而 freshness 口径（indexLatestAt / sourceLatestAt）是 **epoch 毫秒**。
 * 这里统一到毫秒，避免混单位把"落后"误判成"已覆盖"。
 */
function rangeEndMs(range: ResolvedTimeRange, fallbackNowMs: number): number {
  return range.endTime === undefined ? fallbackNowMs : range.endTime * 1000
}

/** 本地时间（`MM-DD HH:mm`）；只用于给模型一句可引用的人话，不参与任何判断。 */
function formatLocalMinute(ms: number): string {
  const date = new Date(ms)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * 索引覆盖结论：模型直接引用，不要自己换算时间、也不要输出 epoch 数字。
 * 落后时必须把"这段时间暂时无法确认"写进结论句，避免被读成"整段时间都没有"。
 */
function buildIndexCoverage(
  indexLatestAt: number | null,
  sourceLatestAt: number | null,
  covered: boolean,
  directReadApplied = false
): QueryIndexCoverage | undefined {
  if (indexLatestAt === null) return undefined
  const indexLabel = formatLocalMinute(indexLatestAt)
  return {
    // 注意：直读补齐**不**把 covered 改成 true。
    //
    // 直读只扫了 `indexLatestAt` 之后那一段（权威源、全量），更早的部分仍然依赖索引；
    // 而 `indexLatestAt` 是**全局**水位，不代表"这个会话在更早区间被索引得多完整"。
    // 所以这里保持诚实：覆盖结论不变，只在 summary 里说明"这之后已用直读补齐"。
    // 一旦把 covered 改成 true，prompt 就会允许模型在 0 结果时下"没有"，那是错误的否定。
    covered,
    indexLatestAtLabel: indexLabel,
    ...(sourceLatestAt !== null ? { sourceLatestAtLabel: formatLocalMinute(sourceLatestAt) } : {}),
    summary: directReadApplied
      ? `关键词索引只更新到 ${indexLabel}；这之后的聊天已改用直读原始记录补齐，本会话该区间的结果来自直读。`
      : covered
        ? `可搜索索引已覆盖所问的时间范围（索引最新到 ${indexLabel}）。`
        : `可搜索索引只更新到 ${indexLabel}，这之后的聊天还没进索引，这段时间是否聊过暂时无法确认。`
  }
}

/**
 * 图片文字索引未完成时，必须附加的零结果诚实性约束。
 *
 * 图片 OCR 是**独立的**覆盖维度：它可能是"未建立"或"只做了 30%"。
 * 此时 0 条图片证据只是**索引缺口**，不是**事实空缺**。
 */
const IMAGE_OCR_ZERO_RESULT_CAUTION =
  '涉及图片、截图、海报里的文字的问题，当前不能因为没搜到就回答"没有"。'

/**
 * 图片文字索引覆盖度 → 可直接引用的结论句。
 *
 * 与 `buildIndexCoverage` 同思路：只给结构化数字，模型会自己换算、甚至反过来
 * 宣称"覆盖完整"。这里由 Engine 给出结论句，模型只需引用。
 */
export function buildImageOcrCoverage(
  coverage: ImageTextIndexCoverage | null
): QueryImageTextCoverage | undefined {
  if (!coverage) return undefined
  const state = imageTextCoverageState(coverage)
  const countedNote = coverage.countedAt
    ? `（图片数量统计于 ${formatLocalMinute(coverage.countedAt)}）`
    : ''
  const base = describeImageTextCoverage(coverage)
  /**
   * recent-first 之后必须把"哪段时间能下确定性结论"一起给出。
   *
   * 否则模型只看一个总百分比：30% 时它会以为连最近一周都不可信（过度保守没坏处），
   * 但 99% 时它会以为"去年也能放心下结论"（这就把索引缺口说成了事实空缺）。
   */
  const tiers = coverage.tiers ?? []
  const coveredRanges = tiers
    .filter((entry) => entry.state === 'complete')
    .map((entry) => IMAGE_TEXT_BACKFILL_TIER_LABEL[entry.tier])
  const rangeNote = tiers.length ? describeImageTextCoveredRanges(coverage) : ''
  return {
    state,
    totalImageMessages: coverage.totalImageMessages,
    processed: coverage.processed,
    indexed: coverage.indexed,
    empty: coverage.empty,
    missing: coverage.missing,
    failed: coverage.failed,
    pending: coverage.pending,
    ...(coverage.countedAt ? { countedAtLabel: formatLocalMinute(coverage.countedAt) } : {}),
    ...(coveredRanges.length ? { coveredRanges } : {}),
    summary:
      state === 'complete'
        ? `${base}${countedNote}`
        : `${base}${countedNote}${rangeNote}${IMAGE_OCR_ZERO_RESULT_CAUTION}`
  }
}

const KIND_LABELS: Record<QueryMessageType, string> = {
  text: '文本',
  image: '图片',
  voice: '语音',
  video: '视频',
  file: '文件',
  link: '链接',
  sticker: '表情',
  system: '系统消息',
  other: '消息'
}

function kindOf(message: FormattedMessage): QueryMessageType {
  if (message.contentData?.type === 'system') return 'system'
  if (message.exportMediaType) return message.exportMediaType
  if (message.type === '语音' || message.voiceTranscript) return 'voice'
  if (message.contentData?.type === 'image') return 'image'
  if (message.contentData?.type === 'video') return 'video'
  if (message.contentData?.type === 'sticker') return 'sticker'
  if (message.contentData?.type === 'share') return message.contentData.typeVal === '6' ? 'file' : 'link'
  if (message.contentData?.type === 'miniProgram') return 'link'
  if (message.type === '文件') return 'file'
  if (message.content?.trim()) return 'text'
  return 'other'
}
function contactView(contact: FormattedContact) { return { displayName: contact.m_nsNickName || contact.m_nsUsrName, type: contact.type } as const }
function resolvedTimeRange(input: QueryTimeRange, now = new Date()): ResolvedTimeRange {
  if (input.kind === 'absolute') {
    if ((input.startTime !== undefined && !Number.isFinite(input.startTime)) || (input.endTime !== undefined && !Number.isFinite(input.endTime))) throw new Error('时间范围无效')
    if (input.startTime !== undefined && input.endTime !== undefined && input.endTime < input.startTime) throw new Error('时间范围无效')
    return { ...input, label: '指定时间范围' }
  }
  const map: Record<string, Parameters<typeof inferAiSearchTimeRange>[1]> = { all: 'all', today: 'today', yesterday: 'all', this_week: 'all', last_7_days: '7d', this_month: 'all', previous_month: 'all', this_year: 'all', previous_year: 'all' }
  const phrase: Record<string, string> = { today: '今天', yesterday: '昨天', this_week: '本周', last_7_days: '近 7 天', this_month: '本月', previous_month: '上个月', this_year: '今年', previous_year: '去年', all: '' }
  const range = inferAiSearchTimeRange(phrase[input.kind], map[input.kind], now)
  return { kind: input.kind, startTime: range.startTime, endTime: range.endTime, label: range.label }
}
/**
 * 一条消息的展示形态。
 *
 * `imageOcr` 是可选的**派生文本**（来自本地图片文字索引，只读、不触发 OCR）。
 * 图片消息的正文永远是空的 —— 识别出的文字必须走独立字段，
 * 否则"图片里的文字"会被伪装成"群友发的文字消息"。
 */
function toQueryMessage(
  conversationId: string,
  message: FormattedMessage,
  target: FormattedContact,
  imageOcr?: { state: string; text: string },
  voice?: VoiceTranscriptSnapshot
): QueryMessage {
  const kind = kindOf(message)
  const content = message.contentData
  const attachment =
    kind === 'image' && content?.type === 'image'
      ? { kind: 'image' as const, ...(message.media?.url ? { url: message.media.url } : {}) }
      : kind === 'video' && content?.type === 'video'
        ? { kind: 'video' as const, sizeBytes: content.byteLength }
        : kind === 'sticker' && content?.type === 'sticker'
          ? { kind: 'sticker' as const, url: content.url || content.thumbUrl }
          : kind === 'file'
            ? {
                kind: 'file' as const,
                name: message.exportMediaName || (content?.type === 'share' ? content.title : undefined),
                url: message.media?.url || (content?.type === 'share' ? content.url : undefined),
                ...(content?.type === 'share' && content.fileSize ? { sizeBytes: content.fileSize } : {})
              }
            : undefined
  const text = message.content?.trim() || message.voiceTranscript?.trim() || undefined
  const derived = kind === 'image' ? imageOcr : undefined
  const ocrText = derived && derived.state === 'indexed' ? derived.text.trim() : ''
  const imageTextState: QueryMessage['imageTextState'] = !derived
    ? 'not_indexed'
    : ocrText
      ? 'indexed'
      : derived.state === 'empty'
        ? 'empty'
        : 'not_indexed'
  // 语音转写与图片 OCR 同为派生文本：走独立字段，不改写 `text`（语音正文是 `[语音消息]`）。
  const voiceText = kind === 'voice' && voice?.state === 'transcribed' ? voice.transcript?.trim() || '' : ''
  const voiceFields = kind === 'voice' && voice
    ? { voiceTranscriptState: voice.state, ...(voiceText ? { voiceTranscript: voiceText, derivedSource: 'voice_transcript' as const } : {}) }
    : {}
  return { messageRef: toRef(conversationId, message.id), timestamp: (message.createTime || 0) * 1000, datetime: message.datetime, sender: message.isSender ? '我' : (message.name || target.m_nsNickName), direction: message.isSender ? 'to_target' : 'from_target', messageType: kind, sourceKind: kind, ...(attachment ? { attachment } : {}), ...(text ? { text } : {}), ...(ocrText ? { imageOcrText: ocrText, derivedSource: 'image_ocr' as const } : {}), ...(kind === 'image' ? { imageTextState } : {}), ...voiceFields }
}

/**
 * 单条证据的展示形态：群消息必须带**群名 + 发送者**，否则模型无法回答"谁聊过"。
 * 不含 wxid / md5 / DB id；messageRef 保持 opaque。
 */
function toEvidenceItem(contact: FormattedContact, message: FormattedMessage): QueryEvidenceItem {
  const view = toQueryMessage(contact.md5, message, contact)
  const name = contactView(contact).displayName
  return {
    messageRef: view.messageRef,
    timestamp: view.timestamp,
    sender: view.sender,
    sourceKind: view.sourceKind,
    text: view.text || `[${KIND_LABELS[view.messageType]}]`,
    conversationName: name,
    conversationType: contact.type
  }
}

/** 语料边界的解析结果。 */
interface ResolvedCorpus {
  /** undefined = 不限会话（全部可读会话）。 */
  conversationIds?: string[]
  scope: ResolvedCorpusScope
  /** contact / current 命中的会话。 */
  contact?: FormattedContact
  error?: { status: string; [key: string]: unknown }
}

function describeScope(scope: ResolvedCorpusScope): string {
  if (scope.kind === 'all') return '所有聊天记录'
  if (scope.kind === 'groups') return '群聊专属'
  if (scope.kind === 'selected') {
    const names = scope.displayNames ?? []
    const preview = names.slice(0, 3).join('、')
    return `指定的 ${scope.conversationCount} 个会话${preview ? `（${preview}${names.length > 3 ? ' 等' : ''}）` : ''}`
  }
  return `${scope.kind === 'contact' ? '单聊专属' : '当前会话'}：${scope.displayName || '未知会话'}`
}

/**
 * 语料边界违规 → 返回**可修正**的 invalid_tool_arguments（Runtime 会重开该 Tool 让模型改）。
 * 这是结构性约束：模型无法用 prompt 绕过。
 */
function outsideScopeError(scope: ResolvedCorpusScope, actual: string): { status: string; [key: string]: unknown } {
  return {
    status: 'invalid_tool_arguments',
    field: 'target',
    constraint: 'target_outside_scope',
    expected: describeScope(scope),
    actual,
    hint: 'target 必须落在应用当前的搜索范围内。需要查其他会话时，请让用户切换搜索范围；不要自行扩大范围。'
  }
}

type VoiceTranscriptionPort = Pick<VoiceTranscriptionGateway, 'snapshot' | 'transcribe' | 'modelReady' | 'inFlightCount'>

const VOICE_MODEL_NOT_READY_HINT =
  '本机还没有可用的离线语音识别模型。请让用户在 TraceMemo 设置里下载语音识别模型后再试；在此之前不要重试。'

/**
 * 语音转写条目的原因码 → 给调用方（通常是 AI）的下一步建议。
 * 关键是把"还没转完 / 转不了 / 不该转"三类分开，避免模型把它们说成"语音里没内容"。
 */
const VOICE_ITEM_HINTS: Record<string, string> = {
  invalid_message_ref: 'messageRef 无法解析。请原样使用 query/messages、query/message-context 或 chatlog 返回的 messageRef，不要自行构造。',
  message_not_found: '找不到这条消息（可能已切换账号或消息已不存在）。请重新读取消息，用新的 messageRef 调用。',
  not_voice_message: '这不是语音消息，不需要转写。只对 messageType=voice（chatlog 中 type=语音）的消息调用。',
  still_processing: '已在本机后台排队转写。稍后用同样的 messageRef 再调用一次即可取回结果，不会重复排队；在此之前不能认定这条语音没有内容。',
  previously_failed: '这条语音之前识别失败，默认不会自动重跑。除非用户明确要求，不要反复重试；确需重试时传 force=true。',
  recognition_timeout: '本机识别超时。可以稍后传 force=true 重试一次；仍失败就如实告诉用户这条语音无法转写。',
  recognition_failed: '本机识别失败（音频可能损坏、过短或没有人声）。不要立即重复调用，如实告诉用户这条语音无法转写即可。',
  voice_model_not_ready: VOICE_MODEL_NOT_READY_HINT,
  not_connected: 'TraceMemo 当前没有连接微信数据库。请让用户在 TraceMemo 中重新连接后再试。',
  cancelled: '识别被取消（可能切换了账号或移除了模型）。确认环境正常后可再调用一次。'
}

function voiceFailureCode(outcome: Extract<VoiceTranscriptionOutcome, { state: 'failed' }>): string {
  if (outcome.code === 'PREVIOUSLY_FAILED') return 'previously_failed'
  if (outcome.code === 'TIMEOUT') return 'recognition_timeout'
  if (outcome.code === 'MODEL_NOT_READY') return 'voice_model_not_ready'
  if (outcome.code === 'NOT_CONNECTED') return 'not_connected'
  if (outcome.code === 'CANCELLED') return 'cancelled'
  return 'recognition_failed'
}

function voiceItemProblem(messageRef: string, state: 'pending' | 'failed', code: string, error?: string): VoiceTranscribeItem {
  return { messageRef, state, code, ...(error ? { error } : {}), hint: VOICE_ITEM_HINTS[code] }
}

function invalidVoiceTranscribeArguments(field: string, constraint: string, hint: string): VoiceTranscribeResponse & Record<string, unknown> {
  return { status: 'invalid_tool_arguments', field, constraint, hint }
}

export class LocalQueryApiService {
  /**
   * 图片文字索引覆盖度提供者（同步、只读）。
   *
   * 刻意不在 Knowledge worker 里算：OCR 派生库（`image-text-index.sqlite`）与
   * `knowledge.sqlite` 物理分离，worker 不该为了一个覆盖度数字去开它。
   */
  private imageTextCoverage: () => ImageTextIndexCoverage | null = () => null

  /**
   * 单条图片消息的 OCR 派生文本提供者（同步、只读）。
   *
   * L4（查询层）**只读** L1（OCR artifact）—— 这里绝不允许触发 OCR、解密或读原图。
   * 之前 `query_messages` 缺这一环，导致"图片已经识别出文字"这件事在精确读消息
   * 这条路径上完全不可见：模型只拿到一个空的 `attachment`，于是把"索引缺口"
   * 说成"图片里没有文字"，甚至反过来建议用户去建立已经建好的索引。
   */
  private imageOcrEntry:
    | ((conversationId: string, messageId: string) => { state: string; text: string } | undefined)
    | undefined

  constructor(
    private readonly knowledge?: KnowledgeSearchService,
    private readonly nowProvider: () => Date = () => new Date()
  ) {}

  /**
   * 注入图片文字索引覆盖度提供者。
   *
   * 用 setter 而不是构造参数：避免给第二个带默认值的参数写 `undefined` 占位，
   * 也让测试可以直接注入假的覆盖度。
   */
  setImageTextCoverageProvider(provider: () => ImageTextIndexCoverage | null): void {
    this.imageTextCoverage = provider
  }

  /** 注入单条图片消息的 OCR 派生文本解析器（只读；见 `imageOcrEntry` 的约束）。 */
  setImageOcrEntryProvider(
    provider:
      | ((conversationId: string, messageId: string) => { state: string; text: string } | undefined)
      | undefined
  ): void {
    this.imageOcrEntry = provider
  }

  /**
   * 语音转写入口。读消息时只读它的缓存快照（不触发识别）；
   * 只有 `transcribeVoice` 会真正排队识别。
   */
  private voiceTranscription: VoiceTranscriptionPort | undefined

  setVoiceTranscriptionGateway(gateway: VoiceTranscriptionPort | undefined): void {
    this.voiceTranscription = gateway
  }

  private voiceSnapshot(message: FormattedMessage): VoiceTranscriptSnapshot | undefined {
    const reference = voiceMessageReferenceOf(message)
    return reference ? this.voiceTranscription?.snapshot(reference) : undefined
  }

  capabilities(): QueryCapabilitiesResponse {
    return { version: 1, tools: { query_messages: { operation: '读取指定联系人的确定性消息', directions: ['any', 'from_target', 'to_target'], messageTypes: kinds, timeRanges: ['all', 'today', 'yesterday', 'this_week', 'last_7_days', 'this_month', 'previous_month', 'this_year', 'previous_year', 'absolute'], limitMax: LIMIT_MAX }, search_messages: { operation: '受限 Knowledge 关键词检索', timeRanges: ['all', 'today', 'yesterday', 'this_week', 'last_7_days', 'this_month', 'previous_month', 'this_year', 'previous_year', 'absolute'], limitMax: LIMIT_MAX }, message_context: { operation: '读取消息前后文', timeRanges: ['all'], limitMax: CONTEXT_MAX }, conversation_overview: { operation: '按会话时间片提取概览证据', timeRanges: ['all', 'today', 'yesterday', 'this_week', 'last_7_days', 'this_month', 'previous_month', 'this_year', 'previous_year', 'absolute'], limitMax: LIMIT_MAX }, voice_transcribe: { operation: '把指定语音消息转成文字（本机离线识别，结果缓存）', timeRanges: [], limitMax: VOICE_TRANSCRIBE_MAX_REFS } } }
  }

  /**
   * 解析语料边界。`scope` 由调用方（UI / Host）提供；省略 = 不限。
   * 这里只做**确定性**展开（群列表 / 会话身份校验），不做任何语义推断。
   */
  private async resolveCorpus(scope: QueryCorpusScope | undefined, contacts: FormattedContact[]): Promise<ResolvedCorpus> {
    if (!scope || scope.kind === 'all') {
      return { scope: { kind: 'all', conversationCount: contacts.length } }
    }
    if (scope.kind === 'groups') {
      const ids = contacts.filter((contact) => contact.type === 'group').map((contact) => contact.md5)
      return { conversationIds: ids, scope: { kind: 'groups', conversationCount: ids.length } }
    }
    if (scope.kind === 'selected') {
      const requested = Array.isArray(scope.conversationIds)
        ? Array.from(new Set(scope.conversationIds.map((id) => String(id ?? '').trim()).filter(Boolean)))
        : []
      // 空选择必须是错误：把它当成"全部"就是最典型的静默扩大范围。
      if (!requested.length) {
        return {
          scope: { kind: 'selected', conversationCount: 0 },
          error: { status: 'scope_selection_empty' }
        }
      }
      const resolved = requested
        .map((id) => contacts.find((contact) => contact.md5 === id))
        .filter((contact): contact is FormattedContact => Boolean(contact))
      // 任何一个 id 不属于当前账号都直接拒绝：静默丢弃会让用户以为搜过那个群。
      if (resolved.length !== requested.length) {
        return {
          scope: { kind: 'selected', conversationCount: resolved.length },
          error: { status: 'scope_conversation_not_found', kind: 'selected' }
        }
      }
      return {
        conversationIds: resolved.map((contact) => contact.md5),
        scope: {
          kind: 'selected',
          conversationCount: resolved.length,
          displayNames: resolved.map((contact) => contactView(contact).displayName)
        }
      }
    }
    const contact = contacts.find((item) => item.md5 === scope.conversationId)
    if (!contact) {
      return { scope: { kind: scope.kind, conversationCount: 0 }, error: { status: 'scope_conversation_not_found', kind: scope.kind } }
    }
    if (scope.kind === 'contact' && contact.type !== 'user') {
      return { scope: { kind: scope.kind, conversationCount: 0 }, error: { status: 'scope_contact_requires_direct', actual: contact.type } }
    }
    return {
      conversationIds: [contact.md5],
      contact,
      scope: { kind: scope.kind, conversationCount: 1, displayName: contactView(contact).displayName, conversationType: contact.type }
    }
  }

  async messages(request: QueryMessagesRequest) {
    if (!request?.timeRange || !['any', 'from_target', 'to_target'].includes(request.direction || 'any') || (request.messageTypes || []).some((type) => !kinds.includes(type))) return { status: 'invalid_request' as const }
    if (!isReady()) return { status: 'knowledge_unavailable' as const }
    const contacts = await listContactsAsync()
    const corpus = await this.resolveCorpus(request.scope, contacts)
    if (corpus.error) return corpus.error as { status: string }
    const targetQuery = request.target?.query?.trim()
    let contact: FormattedContact | undefined
    if (targetQuery) {
      const result = resolveContact(targetQuery, contacts)
      if (!result.matched || !result.conversationId) return { status: result.ambiguous ? 'ambiguous_contact' as const : 'contact_not_found' as const, candidates: result.candidates.map((candidate) => ({ displayName: candidate.displayName, type: contacts.find((c) => c.md5 === candidate.conversationId)?.type || 'user' })) }
      contact = contacts.find((c) => c.md5 === result.conversationId)!
      if (corpus.conversationIds && !corpus.conversationIds.includes(contact.md5)) {
        return outsideScopeError(corpus.scope, contactView(contact).displayName) as { status: string }
      }
    } else if (corpus.contact) {
      // 省略 target：范围恰好只有一个会话（单聊专属 / 当前会话）时直接查它，避免让模型重新拼会话名。
      contact = corpus.contact
    } else if (corpus.conversationIds && corpus.conversationIds.length === 1) {
      contact = contacts.find((c) => c.md5 === corpus.conversationIds![0])
    }
    if (!contact) {
      return {
        status: 'invalid_tool_arguments',
        field: 'target',
        constraint: 'target_required_for_scope',
        expected: describeScope(corpus.scope),
        actual: '省略 target',
        hint: '当前搜索范围包含多个会话。精确读取消息必须指定 target（必须在该范围内），或改用 search_messages 做跨会话检索。'
      }
    }
    if (contact.type === 'group' && request.direction && request.direction !== 'any') return { status: 'unsupported_query' as const }; const range = resolvedTimeRange(request.timeRange, this.nowProvider())
    const raw = await listMessagesAsync(contact.md5, range.startTime, range.endTime)
    const direction = request.direction || 'any'; const allowed = new Set(request.messageTypes || kinds)
    const filtered = raw.filter((message) => !(request.excludeSystem !== false && kindOf(message) === 'system')).filter((message) => allowed.has(kindOf(message))).filter((message) => direction === 'any' || (direction === 'to_target' ? message.isSender : !message.isSender)).sort((a, b) => ((a.createTime || 0) - (b.createTime || 0)) * ((request.order || 'asc') === 'asc' ? 1 : -1)).slice(0, Math.min(LIMIT_MAX, Math.max(1, request.limit || 20)))
    // 图片 OCR 派生文本：L4 只读 L1，**不触发 OCR / 解密 / 读原图**。
    // 键必须用 `sourceMessageId(message)`（binding 主键就是它），不能用裸 `message.id`，
    // 否则 `local:` 前缀会让查表静默失配 —— 与 Knowledge 用同一条身份规则。
    const messages = filtered.map((message) => {
      const ocr =
        kindOf(message) === 'image'
          ? this.imageOcrEntry?.(contact.md5, sourceMessageId(message))
          : undefined
      return toQueryMessage(contact.md5, message, contact, ocr, this.voiceSnapshot(message))
    })
    const imageOcrCoverage = buildImageOcrCoverage(this.imageTextCoverage())
    return { status: 'completed' as const, target: contactView(contact), query: { direction, messageTypes: request.messageTypes || [], order: request.order || 'asc', limit: Math.min(LIMIT_MAX, Math.max(1, request.limit || 20)), excludeSystem: request.excludeSystem !== false, resolvedTimeRange: range }, coverage: { state: 'complete' as const }, returnedCount: filtered.length, messages, scope: corpus.scope, ...(imageOcrCoverage ? { imageOcrCoverage } : {}) }
  }
  async search(request: SearchMessagesRequest) {
    const requestStartedAt = Date.now()
    if (!request?.timeRange || typeof request.query !== 'string' || !request.query.trim() || (request.variants || []).some((value) => typeof value !== 'string')) return { status: 'invalid_request' as const }
    // 真实耗时分解：每一段都用 Date.now() 实测，不做任何推断。
    const scopeStartedAt = Date.now()
    const contacts = await listContactsAsync()
    const corpus = await this.resolveCorpus(request.scope, contacts)
    if (corpus.error) return corpus.error as { status: string }
    let conversationIds = corpus.conversationIds
    let targetView: { displayName: string; type: 'user' | 'group' } | undefined
    const targetQuery = request.target?.query?.trim()
    if (targetQuery) {
      const resolved = resolveContact(targetQuery, contacts)
      if (!resolved.matched || !resolved.conversationId) {
        return { status: resolved.ambiguous ? 'ambiguous_contact' as const : 'contact_not_found' as const, candidates: resolved.candidates.map((candidate) => ({ displayName: candidate.displayName, type: contacts.find((c) => c.md5 === candidate.conversationId)?.type || 'user' })) }
      }
      const target = contacts.find((c) => c.md5 === resolved.conversationId)!
      if (corpus.conversationIds && !corpus.conversationIds.includes(target.md5)) {
        return outsideScopeError(corpus.scope, contactView(target).displayName) as { status: string }
      }
      conversationIds = [target.md5]
      targetView = contactView(target)
    } else if (corpus.conversationIds && corpus.conversationIds.length === 0) {
      // 范围内没有任何会话（例如没有任何群聊）：明确返回空，而不是悄悄退化成全局搜索。
      return { status: 'completed' as const, coverage: { state: 'unknown' as const }, probeCount: 0, evidenceCount: 0, evidence: [], scope: corpus.scope }
    }
    const scopeMs = Date.now() - scopeStartedAt
    if (!this.knowledge) return { status: 'knowledge_unavailable' as const }
    const range = resolvedTimeRange(request.timeRange, this.nowProvider()); const probes = [request.query, ...(request.variants || [])]
    if (probes.length > 5) return { status: 'invalid_request' as const }
    const contactByMd5 = new Map(contacts.map((contact) => [contact.md5, contact]))
    const limit = Math.min(LIMIT_MAX, Math.max(1, request.limit || 20))
    // 一次查询内多个 probe 共用同一个 retrieval session：Knowledge 会按它缓存
    // "群会话 → 成员昵称" 的解析结果，否则每个 probe 都要重读一遍群成员快照，
    // 跨会话检索会被放大成 N 倍。
    const retrievalSessionId = `query-${this.nowProvider().getTime()}-${Math.random().toString(36).slice(2, 8)}`

    // Freshness：请求的时间范围越过索引覆盖时，先请求既有增量通道去追一次；
    // 这属于 Engine/Host 的确定性处理，**不增加 LLM 往返**。
    //
    // 整段交互检索期间必须让后台索引让路：追赶同步会遍历上千个会话，
    // 否则本次查询会和它抢 Worker 与 WCDB，被拖成几十秒。
    this.knowledge.beginInteractiveQuery()
    const probeMs: number[] = []
    let mergeMs = 0
    let enrichmentMs = 0
    let knowledgeTiming: NonNullable<QuerySearchTimings['knowledge']> | undefined
    let found: Awaited<ReturnType<LocalQueryApiService['probe']>>
    let freshness: { resynced: boolean; catchUp: 'none' | 'reused' | 'skipped' | 'completed' | 'pending' }
    let freshnessMs = 0
    let directFallback: { evidence: Map<string, QueryEvidenceItem>; scanned: number } | undefined
    try {
      found = await this.probe(probes, conversationIds, range, limit, contactByMd5, retrievalSessionId)
      probeMs.push(...found.probeMs)
      mergeMs = found.mergeMs
      enrichmentMs = found.enrichmentMs
      knowledgeTiming = found.knowledge
      const requestedEnd = rangeEndMs(range, this.nowProvider().getTime())
      const freshnessStartedAt = Date.now()
      freshness = await this.ensureFreshness(found, requestedEnd)
      freshnessMs = Date.now() - freshnessStartedAt
      // 触发过追赶就必须用（可能已更新的）索引重新检索，不能拿同步前的结果回答。
      if (freshness.resynced) {
        const reProbe = await this.probe(probes, conversationIds, range, limit, contactByMd5, retrievalSessionId)
        probeMs.push(...reProbe.probeMs)
        mergeMs += reProbe.mergeMs
        enrichmentMs += reProbe.enrichmentMs
        found = reProbe
      }
      // 直读兜底必须在这个 `beginInteractiveQuery` 窗口内跑。
      //
      // 这个窗口的作用就是让后台索引让路；一旦 `endInteractiveQuery()` 放开，
      // 正在追赶的索引会立刻进来抢 WCDB，把直读拖成几十秒。
      const soleId = conversationIds && conversationIds.length === 1 ? conversationIds[0] : undefined
      const soleContact = soleId ? contactByMd5.get(soleId) : undefined
      if (!indexCovers(found.indexLatestAt, requestedEnd, found.sourceLatestAt) && soleContact) {
        // 索引不可信、而范围又恰好是一个会话 → 用 WCDB 直读把索引落后的那一段补上。
        // 微信机器人问"某个群最近聊了 X"时，这正是"索引没追完就拿不到东西"的解药。
        directFallback = await this.directReadKeywordFallback({
          conversationId: soleContact.md5,
          contact: soleContact,
          probes,
          fromMs: found.indexLatestAt,
          range,
          limit
        })
      }
    } finally {
      this.knowledge.endInteractiveQuery()
    }
    const requestedEnd = rangeEndMs(range, this.nowProvider().getTime())

    const covered = indexCovers(found.indexLatestAt, requestedEnd, found.sourceLatestAt)
    const evidence = new Map(found.evidence)
    if (directFallback) for (const [key, item] of directFallback.evidence) evidence.set(key, item)
    const indexCoverage = buildIndexCoverage(
      found.indexLatestAt,
      found.sourceLatestAt,
      covered,
      directFallback !== undefined
    )
    // 图片文字索引是**独立覆盖维度**：文字索引再完整也不代表图片里的文字搜得到。
    const imageOcrCoverage = buildImageOcrCoverage(this.imageTextCoverage())
    const timings: QuerySearchTimings = {
      totalMs: Date.now() - requestStartedAt,
      scopeMs,
      freshnessMs,
      probeMs,
      mergeMs,
      enrichmentMs,
      ...(knowledgeTiming ? { knowledge: knowledgeTiming } : {})
    }
    return {
      status: 'completed' as const,
      ...(targetView ? { target: targetView } : {}),
      resolvedTimeRange: range,
      coverage: { state: await this.searchCoverage(found, requestedEnd, conversationIds) },
      probeCount: probes.length,
      evidenceCount: evidence.size,
      evidence: Array.from(evidence.values()).slice(0, limit),
      scope: corpus.scope,
      indexLatestAt: found.indexLatestAt,
      sourceLatestAt: found.sourceLatestAt,
      freshness: { catchUp: freshness.catchUp },
      ...(indexCoverage ? { indexCoverage } : {}),
      ...(imageOcrCoverage ? { imageOcrCoverage } : {}),
      timings
    }
  }

  /**
   * 索引不可信时的**直读兜底** —— 只在"范围恰好是一个会话"时启用。
   *
   * `search_messages` 是四个 Query Tool 里唯一依赖派生索引的：索引在追赶期间它给不出新消息，
   * 而 WCDB 才是权威源、永远最新。跨会话直读不可行（要遍历上千个会话，实测大会话全量读一次
   * 15s 以上），但**单个会话**成本可控 —— 所以只在这一种形状下降级，其余情况仍如实标 partial。
   *
   * 只扫索引**没覆盖**的那一段（`fromMs` 之后）：已经进索引的部分仍以索引结果为准，不重复劳动。
   * 匹配口径与索引保持一致：正文 + 语音转写 + 图片 OCR 派生文本。
   */
  private async directReadKeywordFallback(input: {
    conversationId: string
    contact: FormattedContact
    probes: string[]
    /** 索引水位（epoch **毫秒**）；null 表示索引还没建立过，那就从头扫。 */
    fromMs: number | null
    range: ResolvedTimeRange
    limit: number
  }): Promise<{ evidence: Map<string, QueryEvidenceItem>; scanned: number }> {
    // freshness 是**毫秒**口径，而 WCDB 读消息的时间窗是**秒**口径。
    // 显式换算，不让两种单位在同一个表达式里静默错位（这个坑历史上踩过）。
    const coveredSeconds = input.fromMs === null ? undefined : Math.floor(input.fromMs / 1000)
    const startTime =
      coveredSeconds === undefined
        ? input.range.startTime
        : input.range.startTime === undefined
          ? coveredSeconds
          : Math.max(input.range.startTime, coveredSeconds)

    const raw = await listMessagesAsync(input.conversationId, startTime, input.range.endTime)
    const needles = input.probes
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean)
    const evidence = new Map<string, QueryEvidenceItem>()
    for (const message of raw) {
      if (evidence.size >= input.limit) break
      const kind = kindOf(message)
      const ocr =
        kind === 'image' ? this.imageOcrEntry?.(input.conversationId, sourceMessageId(message)) : undefined
      const haystack = [
        message.content,
        message.voiceTranscript,
        ocr && ocr.state === 'indexed' ? ocr.text : ''
      ]
        .filter(Boolean)
        .join('\n')
        .toLowerCase()
      if (!haystack || !needles.some((needle) => haystack.includes(needle))) continue
      const item = toQueryMessage(
        input.conversationId,
        message,
        input.contact,
        ocr,
        this.voiceSnapshot(message)
      )
      // key 必须与索引路径一致（`会话:归一化消息 id`）：两条路径可能命中同一条消息，
      // 合并时要能去重。`message.id` 可能带 `local:` 装饰，所以走归一化。
      const normalizedId = normalizeMessageIdentity(input.conversationId, message.id)?.messageId
      if (!normalizedId) continue
      evidence.set(`${input.conversationId}:${normalizedId}`, {
        messageRef: item.messageRef,
        timestamp: item.timestamp,
        sender: item.sender,
        sourceKind: item.sourceKind,
        text: toEvidenceDisplayText(item.text ?? ''),
        ...(item.derivedSource ? { derivedSource: item.derivedSource } : {}),
        ...(item.imageOcrText ? { imageOcrText: item.imageOcrText } : {}),
        conversationName: contactView(input.contact).displayName,
        conversationType: input.contact.type
      })
    }
    return { evidence, scanned: raw.length }
  }

  /** 逐 probe 检索并合并去重；同时记录派生索引的覆盖口径与真实耗时分解。 */
  private async probe(
    probes: string[],
    conversationIds: string[] | undefined,
    range: ResolvedTimeRange,
    limit: number,
    contactByMd5: Map<string, FormattedContact>,
    retrievalSessionId: string
  ): Promise<{
    evidence: Map<string, QueryEvidenceItem>
    indexLatestAt: number | null
    sourceLatestAt: number | null
    derivedReady: boolean
    probeMs: number[]
    mergeMs: number
    enrichmentMs: number
    knowledge?: NonNullable<QuerySearchTimings['knowledge']>
  }> {
    let indexLatestAt: number | null = null
    let sourceLatestAt: number | null = null
    let derivedReady = false
    let enrichmentMs = 0
    const probeMs: number[] = []
    const knowledge = {
      shortTermSearchMs: 0,
      ftsMs: 0,
      messageLoadMs: 0,
      statusMs: 0,
      voiceCoverageMs: 0,
      workerExecutionMs: 0
    }
    // 先逐 probe 收证据，再统一合并：这样「probe 检索」与「合并去重」的耗时是分开测量的，
    // 不会把合并成本摊到最后一个 probe 上（诊断时最容易被误读的地方）。
    const perProbe: Array<Array<[string, QueryEvidenceItem]>> = []
    for (const probe of probes) {
      const probeStartedAt = Date.now()
      const found = await this.knowledge!.search({
        text: probe,
        terms: [probe],
        conversationIds,
        startTime: range.startTime,
        endTime: range.endTime,
        limit,
        retrievalSessionId
      })
      probeMs.push(Date.now() - probeStartedAt)
      if (found.state === 'ready') derivedReady = true
      if (typeof found.indexLatestAt === 'number' && (indexLatestAt === null || found.indexLatestAt > indexLatestAt)) indexLatestAt = found.indexLatestAt
      if (typeof found.sourceLatestAt === 'number' && (sourceLatestAt === null || found.sourceLatestAt > sourceLatestAt)) sourceLatestAt = found.sourceLatestAt
      const measured = found.timings
      if (measured) {
        knowledge.shortTermSearchMs += measured.shortTermSearchMs || 0
        knowledge.ftsMs += measured.ftsMs || 0
        knowledge.messageLoadMs += measured.messageLoadMs || 0
        knowledge.statusMs += measured.statusMs || 0
        knowledge.voiceCoverageMs += measured.voiceCoverageMs || 0
        knowledge.workerExecutionMs += measured.workerExecutionMs || measured.totalMs || 0
        enrichmentMs += measured.senderEnrichmentMs || 0
      }
      perProbe.push(
        found.evidence.map((item) => {
          const owner = contactByMd5.get(item.conversationId)
          return [
            `${item.conversationId}:${item.messageId}`,
            {
              messageRef: toRef(item.conversationId, item.messageId),
              timestamp: item.timestamp,
              sender: item.sender,
              sourceKind: item.sourceKind,
              // 兜底再剥一次：不管 Knowledge 侧哪条检索路径产出的文本，
              // 面向用户与模型的都不允许出现 `图片文字：` 这类引擎内部标签。
              text: toEvidenceDisplayText(item.text),
              ...(item.derivedSource ? { derivedSource: item.derivedSource } : {}),
              ...(item.imageOcrText ? { imageOcrText: item.imageOcrText } : {}),
              conversationName: owner ? contactView(owner).displayName : undefined,
              conversationType: owner?.type
            } satisfies QueryEvidenceItem
          ] as [string, QueryEvidenceItem]
        })
      )
    }
    const mergeStartedAt = Date.now()
    const all = new Map<string, QueryEvidenceItem>()
    for (const entries of perProbe) for (const [key, item] of entries) all.set(key, item)
    const mergeMs = Date.now() - mergeStartedAt
    const hasKnowledgeTiming =
      knowledge.shortTermSearchMs > 0 ||
      knowledge.ftsMs > 0 ||
      knowledge.messageLoadMs > 0 ||
      knowledge.workerExecutionMs > 0
    return {
      evidence: all,
      indexLatestAt,
      sourceLatestAt,
      derivedReady,
      probeMs,
      mergeMs,
      enrichmentMs,
      ...(hasKnowledgeTiming ? { knowledge } : {})
    }
  }

  /**
   * 索引新鲜度处理。
   *
   * 派生索引是异步的，可能停在几天前。请求范围越过索引覆盖时，**不能**直接把 0 条 Evidence
   * 当成"没有"，而是请求既有增量通道去追一次，并在有界预算内等它。
   */
  private async ensureFreshness(
    found: { indexLatestAt: number | null; sourceLatestAt: number | null; derivedReady: boolean },
    requestedEnd: number
  ): Promise<{ resynced: boolean; catchUp: 'none' | 'reused' | 'skipped' | 'completed' | 'pending' }> {
    if (!this.knowledge || !found.derivedReady) return { resynced: false, catchUp: 'none' }
    if (indexCovers(found.indexLatestAt, requestedEnd, found.sourceLatestAt)) {
      return { resynced: false, catchUp: 'none' }
    }
    // 落后量是否值得再跑一遍索引：门槛同时受"上一遍实际耗时"约束，
    // 这样"源数据一直在长"时不会退化成永不停止的连续索引。
    const lag = found.sourceLatestAt !== null && found.indexLatestAt !== null ? found.sourceLatestAt - found.indexLatestAt : Number.POSITIVE_INFINITY
    const worthThreshold = Math.max(QUERY_CATCH_UP_MIN_LAG_MS, this.knowledge.lastPassDurationMs())
    if (lag <= worthThreshold) return { resynced: false, catchUp: 'skipped' }

    const request = this.knowledge.requestCatchUp(QUERY_CATCH_UP_MIN_INTERVAL_MS)
    // 只有在"刚刚触发过、节流窗口内"时才不等 —— 那种情况再等也没意义。
    if (!request.triggered && !request.inProgress) {
      return { resynced: false, catchUp: 'skipped' }
    }
    // 本次触发、以及**正在跑（复用）**两种都要等。
    //
    // 复用场景若直接返回旧快照，就会出现**索引明明在追、查询却拿旧覆盖下结论**的表现。
    // 等待后统一 `resynced: true`：即使没等到追平，索引也可能前进了一段，值得按新覆盖重查一次。
    const completed = await this.knowledge.waitForIndexingComplete(QUERY_FRESHNESS_WAIT_BUDGET_MS)
    return {
      resynced: true,
      catchUp: completed ? 'completed' : request.triggered ? 'pending' : 'reused'
    }
  }

  /** 按会话逐个判断：全局 indexLatestAt 不是证明，缺状态行的会话一律算 partial。 */
  private async searchCoverage(
    found: { indexLatestAt: number | null; sourceLatestAt: number | null; derivedReady: boolean; evidence: Map<string, QueryEvidenceItem> },
    requestedEnd: number,
    conversationIds?: string[]
  ): Promise<'complete' | 'partial' | 'unknown'> {
    if (!found.derivedReady) {
      // 派生索引不可用（未建立 / 直读源数据的 fallback）：有证据也只能算 partial。
      return found.evidence.size ? 'partial' : 'unknown'
    }
    // 索引可用但覆盖口径缺失时不能宣称完整；此时按 partial 处理（宁可保守）。
    if (found.indexLatestAt === null) return 'partial'
    if (!this.knowledge) return 'partial'

    const states = await this.knowledge.getConversationIndexStates().catch(() => ({}))
    const targets = conversationIds?.length ? conversationIds : Object.keys(states)
    const incomplete = targets.filter((id) => {
      const state = states[id]
      // 没有状态行 = 这个会话从来没被索引过，不能算覆盖。
      if (!state) return true
      // 回填到一半、失败、取消：都不能当作完整。
      if (!state.completeSnapshot) return true
      if (state.state !== 'ready') return true
      return false
    })
    if (incomplete.length) return 'partial'
    return indexCovers(found.indexLatestAt, requestedEnd, found.sourceLatestAt) ? 'complete' : 'partial'
  }
  async context(request: MessageContextRequest) {
    const ref = fromRef(request.messageRef); if (!ref) return { status: 'invalid_request' as const }
    if (request.scope && request.scope.kind !== 'all') {
      const contacts = await listContactsAsync()
      const corpus = await this.resolveCorpus(request.scope, contacts)
      if (corpus.error) return corpus.error as { status: string }
      if (corpus.conversationIds && !corpus.conversationIds.includes(ref.conversationId)) {
        return outsideScopeError(corpus.scope, '其他会话的消息') as { status: string }
      }
    }
    const beforeCount = Math.min(CONTEXT_MAX, Math.max(0, request.before ?? 10))
    const afterCount = Math.min(CONTEXT_MAX, Math.max(0, request.after ?? 10))
    // 先点定位，再读窗口：整会话读进来再 findIndex，正是超大群内存失控的那条路径。
    const located = await locateMessageAsync(ref.conversationId, ref.messageId)
    if (located.status !== 'found') {
      // 身份不唯一或找不到都必须明确失败 —— 随便挑一条会给模型错误的上下文。
      return {
        status:
          located.status === 'ambiguous'
            ? ('ambiguous_message' as const)
            : ('contact_not_found' as const)
      }
    }
    const anchorTime = located.location.createTime
    const isAnchor = (message: FormattedMessage): boolean =>
      message.createTime === anchorTime && message.localId === located.location.localId

    const leading = beforeCount
      ? await listMessagesAsync(ref.conversationId, undefined, anchorTime - 1, {
          limit: beforeCount
        })
      : []

    let anchor: FormattedMessage | undefined
    const trailing: FormattedMessage[] = []
    for await (const page of iterateMessagesAsync(ref.conversationId, {
      pageSize: 300,
      sinceMs: anchorTime * 1000
    })) {
      if (page.failedStores.length) break
      for (const message of page.messages) {
        if (!anchor) {
          if (isAnchor(message)) anchor = message
          continue
        }
        if (trailing.length >= afterCount) break
        trailing.push(message)
      }
      if (anchor && trailing.length >= afterCount) break
    }
    if (!anchor) return { status: 'contact_not_found' as const }

    const contact = (await listContactsAsync()).find((item) => item.md5 === ref.conversationId)
    if (!contact) return { status: 'contact_not_found' as const }
    const map = (message: FormattedMessage) =>
      toQueryMessage(ref.conversationId, message, contact, undefined, this.voiceSnapshot(message))
    return {
      status: 'completed' as const,
      anchor: map(anchor),
      before: leading.map(map),
      after: trailing.map(map)
    }
  }
  /**
   * 把指定语音消息转成文字。
   *
   * 这是 Query API 里**唯一会触发计算**的操作：识别在本机离线进行、结果写入语音缓存，
   * 之后 query/messages 等读路径就能直接读到。并发、去重与排队上限见 VoiceTranscriptionGateway。
   */
  async transcribeVoice(request: VoiceTranscribeRequest): Promise<VoiceTranscribeResponse> {
    const refs = request?.messageRefs
    if (!Array.isArray(refs) || refs.length === 0 || refs.some((ref) => typeof ref !== 'string' || !ref)) {
      return invalidVoiceTranscribeArguments('messageRefs', 'non_empty_string_array', 'messageRefs 必须是非空字符串数组，元素取自 query/messages 或 chatlog 返回的语音消息 messageRef。')
    }
    if (refs.length > VOICE_TRANSCRIBE_MAX_REFS) {
      return invalidVoiceTranscribeArguments('messageRefs', `max_items_${VOICE_TRANSCRIBE_MAX_REFS}`, `一次最多转写 ${VOICE_TRANSCRIBE_MAX_REFS} 条语音，请分批调用。`)
    }
    if (request.force !== undefined && typeof request.force !== 'boolean') {
      return invalidVoiceTranscribeArguments('force', 'boolean', 'force 只能是 true 或 false。')
    }
    const waitMs = request.waitMs ?? VOICE_TRANSCRIBE_DEFAULT_WAIT_MS
    if (typeof waitMs !== 'number' || !Number.isFinite(waitMs) || waitMs < 0 || waitMs > VOICE_TRANSCRIBE_MAX_WAIT_MS) {
      return invalidVoiceTranscribeArguments('waitMs', `0_to_${VOICE_TRANSCRIBE_MAX_WAIT_MS}`, `waitMs 必须是 0 到 ${VOICE_TRANSCRIBE_MAX_WAIT_MS} 之间的毫秒数；0 表示只排队、不等待。`)
    }
    const gateway = this.voiceTranscription
    if (!gateway) return { status: 'voice_transcription_unavailable', hint: '当前 TraceMemo 没有启用语音转写服务，无法转写语音。' }
    if (!isReady()) return { status: 'knowledge_unavailable', hint: VOICE_ITEM_HINTS.not_connected }
    if (!(await gateway.modelReady())) return { status: 'voice_model_not_ready', hint: VOICE_MODEL_NOT_READY_HINT }

    const uniqueRefs = Array.from(new Set(refs))
    const problems = new Map<string, VoiceTranscribeItem>()
    const references = new Map<string, VoiceMessageReference>()
    const refsByConversation = new Map<string, Array<{ messageRef: string; messageId: string }>>()
    for (const messageRef of uniqueRefs) {
      const identity = fromRef(messageRef)
      if (!identity) {
        problems.set(messageRef, voiceItemProblem(messageRef, 'failed', 'invalid_message_ref'))
        continue
      }
      const group = refsByConversation.get(identity.conversationId) || []
      group.push({ messageRef, messageId: identity.messageId })
      refsByConversation.set(identity.conversationId, group)
    }
    // 逐条点定位后只读它所在的那一秒：转写只需要这一条消息的引用，
    // 为了它把整个会话读进内存是 #75 那条路径的翻版。
    for (const [conversationId, wanted] of refsByConversation) {
      for (const { messageRef, messageId } of wanted) {
        const located = await locateMessageAsync(conversationId, messageId)
        if (located.status !== 'found') {
          problems.set(
            messageRef,
            voiceItemProblem(
              messageRef,
              'failed',
              located.status === 'ambiguous' ? 'ambiguous_message' : 'message_not_found'
            )
          )
          continue
        }
        const second = located.location.createTime
        const sameSecond = await listMessagesAsync(conversationId, second, second)
        const message = sameSecond.find(
          (item) => item.localId === located.location.localId
        )
        const reference = message ? voiceMessageReferenceOf(message) : undefined
        if (reference) references.set(messageRef, reference)
        else {
          problems.set(
            messageRef,
            voiceItemProblem(
              messageRef,
              'failed',
              message ? 'not_voice_message' : 'message_not_found'
            )
          )
        }
      }
    }

    const pendingRefs = Array.from(references.keys())
    const outcomes = pendingRefs.length
      ? await gateway.transcribe(pendingRefs.map((ref) => references.get(ref)!), { force: request.force, waitMs })
      : []
    if (!outcomes) {
      // 粗估：按每条语音约 1 秒的本机识别耗时。
      const retryAfterSeconds = Math.max(5, gateway.inFlightCount)
      return { status: 'busy', retryAfterSeconds, hint: `本机语音转写队列已满。请等待约 ${retryAfterSeconds} 秒后用同样的参数重试，或减少本次的 messageRefs 数量。` }
    }
    const resolved = new Map<string, VoiceTranscribeItem>()
    pendingRefs.forEach((messageRef, index) => {
      const outcome = outcomes[index]
      if (outcome.state === 'transcribed') {
        resolved.set(messageRef, { messageRef, state: 'transcribed', transcript: outcome.transcript, cached: outcome.cached, ...(outcome.durationMs !== undefined ? { durationMs: outcome.durationMs } : {}) })
      } else if (outcome.state === 'pending') {
        resolved.set(messageRef, voiceItemProblem(messageRef, 'pending', 'still_processing'))
      } else {
        resolved.set(messageRef, voiceItemProblem(messageRef, 'failed', voiceFailureCode(outcome), outcome.error))
      }
    })
    const items = uniqueRefs.map((ref) => resolved.get(ref) || problems.get(ref)!)
    const summary = { transcribed: 0, pending: 0, failed: 0 }
    for (const item of items) summary[item.state] += 1
    return {
      status: 'completed',
      items,
      summary,
      ...(summary.pending ? { hint: VOICE_ITEM_HINTS.still_processing } : {})
    }
  }

  /**
   * 会话概览。
   *
   * **事实来源是 WCDB（源数据），不是派生 Knowledge 索引**：索引是异步派生的、可能滞后，
   * 把"索引里 0 行"当成"完整范围内没有"会产生高置信度的错误否定。这里改为直读源数据
   * 并显式区分 complete / partial。
   */
  async overview(request: ConversationOverviewRequest) {
    if (!request?.timeRange) return { status: 'invalid_request' as const }
    if (!isReady()) return { status: 'knowledge_unavailable' as const }
    const contacts = await listContactsAsync()
    const corpus = await this.resolveCorpus(request.scope, contacts)
    if (corpus.error) return corpus.error as { status: string }
    const targetQuery = request.target?.query?.trim()
    let contact: FormattedContact | undefined
    if (targetQuery) {
      const resolved = resolveContact(targetQuery, contacts)
      if (!resolved.matched || !resolved.conversationId) {
        return { status: resolved.ambiguous ? 'ambiguous_contact' as const : 'contact_not_found' as const, candidates: resolved.candidates.map((candidate) => ({ displayName: candidate.displayName, type: contacts.find((c) => c.md5 === candidate.conversationId)?.type || 'user' })) }
      }
      contact = contacts.find((c) => c.md5 === resolved.conversationId)!
      if (corpus.conversationIds && !corpus.conversationIds.includes(contact.md5)) {
        return outsideScopeError(corpus.scope, contactView(contact).displayName) as { status: string }
      }
    } else if (corpus.contact) {
      contact = corpus.contact
    } else if (corpus.conversationIds && corpus.conversationIds.length === 1) {
      contact = contacts.find((c) => c.md5 === corpus.conversationIds![0])
    }
    if (!contact) {
      return {
        status: 'invalid_tool_arguments',
        field: 'target',
        constraint: 'target_required_for_scope',
        expected: describeScope(corpus.scope),
        actual: '省略 target',
        hint: '当前搜索范围包含多个会话，会话概览只能针对单个会话。请显式指定 target（必须在该范围内），或改用 search_messages。'
      }
    }
    const range = resolvedTimeRange(request.timeRange, this.nowProvider())
    // 注意：这里**不能**给 listMessagesAsync 传 limit —— 实测在有界时间范围下
    // `{ limit }` 会让 WCDB 读取返回 0 条（而同一范围不传 limit 能正常返回）。
    // 与 query_messages 保持一致：读完整区间，再在 JS 侧截断/采样。
    const raw = await listMessagesAsync(contact.md5, range.startTime, range.endTime)
    const messages = raw.length > OVERVIEW_SOURCE_CAP ? raw.slice(-OVERVIEW_SOURCE_CAP) : raw
    const truncated = raw.length > OVERVIEW_SOURCE_CAP
    const evidence = selectTemporalCoverageEvidence(contact, messages, OVERVIEW_EVIDENCE_TARGET)
    const state: 'complete' | 'partial' = truncated ? 'partial' : 'complete'
    const imageOcrCoverage = buildImageOcrCoverage(this.imageTextCoverage())
    return {
      status: 'completed' as const,
      target: contactView(contact),
      resolvedTimeRange: range,
      coverage: { state },
      sourceMessageCount: raw.length,
      evidenceCount: evidence.length,
      sourceCoverage: { state, sourceMessageCount: raw.length },
      selection: { mode: 'temporal_coverage' as const, selectedEvidenceCount: evidence.length, sampled: truncated || evidence.length < messages.length },
      evidence,
      scope: corpus.scope,
      ...(imageOcrCoverage ? { imageOcrCoverage } : {}),
      origin: 'wcdb' as const
    }
  }
}

/**
 * 时间片代表证据：按时间间隔切块，每块取"最长文本 / 首条 / 末条"，再轮转挑选，
 * 保证每个时间片都至少有一条代表，避免长会话里最近的时间片被整体丢弃。
 */
export function selectTemporalCoverageEvidence(
  contact: FormattedContact,
  messages: FormattedMessage[],
  target: number
): QueryEvidenceItem[] {
  if (!messages.length || target <= 0) return []
  const chunks: FormattedMessage[][] = []
  for (const message of messages) {
    const current = chunks.at(-1)
    const previous = current?.at(-1)
    const gapMs = ((message.createTime || 0) - (previous?.createTime || 0)) * 1000
    const isNewChunk = !current || gapMs > OVERVIEW_CHUNK_GAP_MS || current.length >= OVERVIEW_CHUNK_MAX_MESSAGES
    if (isNewChunk) chunks.push([])
    chunks.at(-1)!.push(message)
  }
  const representativesByChunk = chunks.map((chunk) => {
    const preferred = chunk.filter((message) => kindOf(message) !== 'system')
    const pool = preferred.length ? preferred : chunk
    const ranked = [...pool].sort(
      (left, right) =>
        String(right.content || '').length - String(left.content || '').length ||
        (right.createTime || 0) - (left.createTime || 0)
    )
    return [ranked[0], pool[0], pool.at(-1)].filter(
      (value, index, items): value is FormattedMessage => Boolean(value) && items.indexOf(value) === index
    )
  })
  const selected: FormattedMessage[] = []
  for (let representativeIndex = 0; selected.length < target; representativeIndex += 1) {
    let added = false
    for (const representatives of representativesByChunk) {
      const representative = representatives[representativeIndex]
      if (representative && selected.length < target) {
        selected.push(representative)
        added = true
      }
    }
    if (!added) break
  }
  return selected.map((message) => toEvidenceItem(contact, message))
}
