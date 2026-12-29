import { createHash } from 'node:crypto'
import {
  estimateTextTokens,
  normalizeMemoryText,
  type GroupMemoryEntry,
  type GroupMemoryEvidence,
  type GroupMemoryExtractStrategy,
  type GroupMemoryPreflightCandidate
} from '../../shared/group-memory'
import type { GroupMemorySourceMessage } from './message-source'
import {
  containsSensitiveContent,
  formatIsoWithLocalOffset,
  isPromptInjectionText
} from './prompt-and-validation'
import type { MessageProcessStateRecord } from './store'

/** 碎片化连续发言合并窗口（90 秒）。 */
const BURST_COALESCE_WINDOW_MS = 90_000
const BURST_MAX_MESSAGES = 6
const BURST_MAX_CHARS = 360

/** 严禁单纯按字数过滤：这些短表达包含明确偏好/禁忌/设备，即使仅 3-5 字也必须保留。 */
const SHORT_HIGH_VALUE_PATTERN =
  /(?:常住|常驻|定居|我在[\u4e00-\u9fa5]{2}|创业|离职|维权|打官司|买房|不吃|忌口|过敏|戒[烟酒茶糖辣]|戒咖啡|别打|勿扰|用\s*mac|用\s*win|用\s*linux|用\s*iphone|用安卓|住[在]?[\u4e00-\u9fa5]{2}|怕冷|怕热|早睡|夜猫子|素食|乳糖|喝美式|喝拿铁|不喝|先看|发我)/i

const MEDIA_PLACEHOLDER_PATTERN =
  /^(?:\[(?:图片|语音|视频|表情|动画表情|文件|链接|位置|名片|转账|红包|通话|聊天记录|小程序|拍一拍)\]\s*)+$/

const EMOJI_OR_PUNCT_ONLY_PATTERN =
  /^[\s\p{P}\p{S}\p{Emoji_Presentation}\p{Extended_Pictographic}]+$/u

const LOW_VALUE_ACK_PATTERN =
  /^(?:[哈嘿呵嘻嗯哦啊呀呢吧嘛好行中对嗯嗯好的收到明白了解可以没问题okOKyesYes+1111666牛牛牛赞谢谢感谢辛苦了早安晚安拜拜886哈哈哈哈笑死牛逼稳了冲冲冲来了来了在的在的\s,.!！?？~～-]+)$/i

const FIRST_PERSON_SELF_PATTERNS: readonly RegExp[] = [
  /我(?:平时|一般|通常|习惯|比较|不太|最|挺|很|超级|特别|一直|最近|现在|之前|以前|以后|下个?月|下周|明天|今年|打算|准备|喜欢|爱|讨厌|烦|受不了|不吃|不喝|不用|换了|换成|改用|戒了|在用|用的是|负责|在做|主要做)/,
  /(?:有事情?最好|联系我(?:最好|直接|别)|找我(?:先|最好|直接)|别给我打|不要给我打|发我(?:先|测|看))/,
  /(?:我用|我是做|我从事|我学的是|我擅长|我玩|我住|我家|我这边)/
]

const SHIFT_OR_CORRECTION_PATTERN =
  /(?:换成了?|换了台|改用|戒了|戒掉|戒[\u4e00-\u9fa5]{1,4}|不再|不用.*了|以前.*现在|之前.*现在|原来.*现在|其实我(?:不|已经|现在)|已经不|改成|转向|放弃了)/

const PREFERENCE_OR_TABOO_PATTERN =
  /(?:喜欢|偏好|习惯|最爱|讨厌|不喜欢|受不了|忌口|过敏|不吃|不喝|别打|不要|最好先|尽量别|千万别|介意)/

const SKILL_WORK_DEVICE_PATTERN =
  /(?:mac|macbook|m[1-4]\s*(?:pro|air|max)?|windows|linux|ubuntu|iphone|ipad|安卓|android|前端|后端|全栈|测试|设计|产品|算法|运维|摄影|剪辑|python|typescript|react|rust|go|java|docker|k8s|sql|键盘|相机|耳机|显示器)/i

const TIME_PLAN_EVENT_PATTERN =
  /(?:周[一二三四五六日天]|星期[一二三四五六日天]|明天|后天|下周|下个月|月底|年底|\d{1,2}月\d{1,2}[日号]?|\d{1,2}:\d{2}|封版|发包|开测|集合|出发|出差|搬家|入职|考试|上线|截止|计划|准备|约定|提醒)/

const TOPIC_RULES: ReadonlyArray<{ key: string; label: string; pattern: RegExp }> = [
  {
    key: 'device',
    label: '设备环境',
    pattern: /(?:mac|macbook|windows|linux|iphone|ipad|安卓|电脑|笔记本|手机|键盘|显示器|m[1-4])/i
  },
  {
    key: 'drink',
    label: '饮品习惯',
    pattern: /(?:咖啡|美式|拿铁|奶茶|绿茶|红茶|喝茶|啤酒|红酒|喝酒|可乐|苏打水)/
  },
  {
    key: 'food',
    label: '饮食偏好',
    pattern: /(?:辣|甜|酸|火锅|日料|烧烤|咖啡|奶茶|忌口|过敏|素食|早餐|宵夜|吃)/
  },
  {
    key: 'work_skill',
    label: '工作与技能',
    pattern:
      /(?:前端|后端|测试|设计|产品|开发|架构|运维|算法|代码|bug|复现|日志|接口|数据库|脚本|python|react|ts|java|go|rust)/i
  },
  {
    key: 'communication',
    label: '沟通习惯',
    pattern: /(?:复现步骤|日志|录屏|语音|电话|微信|邮件|文档|直接说|先看|别打|留言)/
  },
  {
    key: 'gaming',
    label: '游戏娱乐',
    pattern:
      /(?:游戏|开黑|王者|英雄联盟|lol|steam|switch|ps5|原神|黑神话|电影|番剧|动漫|音乐|听歌)/i
  },
  {
    key: 'outdoor',
    label: '运动户外',
    pattern: /(?:爬山|徒步|冲山|露营|跑步|健身|游泳|骑行|摄影|相机|日出|路线|头灯)/
  },
  {
    key: 'schedule',
    label: '日程约定',
    pattern: /(?:封版|发包|开测|集合|出发|会议|出差|截止|周五|周六|周日|下周|下个月|明天|提醒|待办)/
  }
]

const NEGATIVE_POLARITY_PATTERN =
  /(?:不喜欢|讨厌|不吃|不喝|不用|戒了|戒掉|不再|放弃|受不了|别|不要|不玩|不看)/

export interface CoalescedMessageUnit {
  unitId: string
  senderId: string
  senderName: string
  /** 合并后完整语义文本 */
  text: string
  sentAtMs: number
  evidence: GroupMemoryEvidence[]
  sourceMessages: GroupMemorySourceMessage[]
  score: number
  topicKey: string
  topicLabel: string
  bucketKey: string
  bucketLabel: string
  mentionCount: number
  distinctDays: number
  hasSemanticShift: boolean
  isSupplementSample: boolean
  estimatedTokens: number
}

export interface LocalPipelineResult {
  /** 输入成员原始合规消息数 */
  memberTotalMessages: number
  /** 增量跳过：此前已完成 AI 分析且 contentHash 未变 */
  alreadyAnalyzedMessages: GroupMemorySourceMessage[]
  /** 本地低成本过滤掉的消息（噪声/刷屏/媒体占位/重复等） */
  filteredOutMessages: GroupMemorySourceMessage[]
  /** 过滤与碎片合并后的全部有效候选单元（未分析部分） */
  validCandidates: CoalescedMessageUnit[]
  /** 本次计划送入 AI 的单元（策略 A 按档位精选；策略 B 全部未分析有效候选） */
  selectedUnits: CoalescedMessageUnit[]
  /** 策略 A 下被暂留、尚未参与 AI 分析的有效候选单元 */
  deferredUnits: CoalescedMessageUnit[]
}

function detectTopic(text: string): { key: string; label: string } {
  for (const rule of TOPIC_RULES) {
    if (rule.pattern.test(text)) return { key: rule.key, label: rule.label }
  }
  return { key: 'general', label: '日常话题' }
}

function detectPolarity(text: string): 'negative' | 'shift' | 'positive' {
  if (SHIFT_OR_CORRECTION_PATTERN.test(text)) return 'shift'
  if (NEGATIVE_POLARITY_PATTERN.test(text)) return 'negative'
  return 'positive'
}

function isLowValueMessage(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return true
  if (containsSensitiveContent(trimmed)) return true
  if (isPromptInjectionText(trimmed)) return true
  if (MEDIA_PLACEHOLDER_PATTERN.test(trimmed)) return true
  if (EMOJI_OR_PUNCT_ONLY_PATTERN.test(trimmed)) return true
  if (/^(细嗦|调狗)$/.test(trimmed)) return false
  if (SHORT_HIGH_VALUE_PATTERN.test(trimmed)) return false
  if (LOW_VALUE_ACK_PATTERN.test(trimmed)) return true
  // 不单纯靠字数丢弃：只有既极短（<=2字）又无明确信息词时才过滤。
  if (trimmed.length <= 2) return true
  return false
}

/** 将同一成员短时间（90 秒内）连续发送的碎片化消息合并为完整语义单元，同时保留全部原始证据。 */
function coalesceFragmentedMessages(
  messages: GroupMemorySourceMessage[]
): GroupMemorySourceMessage[][] {
  if (messages.length === 0) return []
  const sorted = [...messages].sort(
    (a, b) => a.sentAtMs - b.sentAtMs || a.anchorMessageId.localeCompare(b.anchorMessageId)
  )
  const groups: GroupMemorySourceMessage[][] = []
  let current: GroupMemorySourceMessage[] = [sorted[0]]
  let currentChars = sorted[0].text.length

  for (let i = 1; i < sorted.length; i += 1) {
    const prev = current[current.length - 1]
    const next = sorted[i]
    const withinWindow = next.sentAtMs - prev.sentAtMs <= BURST_COALESCE_WINDOW_MS
    const sameSender = next.senderId === prev.senderId
    const looksFragmented = prev.text.length <= 42 || next.text.length <= 42
    const underLimits =
      current.length < BURST_MAX_MESSAGES && currentChars + next.text.length <= BURST_MAX_CHARS

    if (sameSender && withinWindow && looksFragmented && underLimits) {
      current.push(next)
      currentChars += next.text.length
    } else {
      groups.push(current)
      current = [next]
      currentChars = next.text.length
    }
  }
  groups.push(current)
  return groups
}

function computeTimeBucket(
  sentAtMs: number,
  spanDays: number
): { bucketKey: string; bucketLabel: string } {
  const date = new Date(sentAtMs)
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')

  if (spanDays <= 14) {
    return { bucketKey: `${y}-${m}-${d}`, bucketLabel: `${m}/${d}` }
  }
  if (spanDays <= 90) {
    const startOfYear = new Date(y, 0, 1)
    const dayOfYear = Math.floor((sentAtMs - startOfYear.getTime()) / 86_400_000)
    const weekNo = Math.floor(dayOfYear / 7) + 1
    return {
      bucketKey: `${y}-W${String(weekNo).padStart(2, '0')}`,
      bucketLabel: `${m}月第${Math.ceil(date.getDate() / 7)}周`
    }
  }
  return { bucketKey: `${y}-${m}`, bucketLabel: `${y}年${m}月` }
}

function scoreUnit(
  text: string,
  sourceCount: number,
  topicDistinctDays: number,
  existingEntries: GroupMemoryEntry[]
): number {
  let score = 10
  if (/细嗦|黑话|口头禅|调狗|BDSM/i.test(text)) score += 20

  if (FIRST_PERSON_SELF_PATTERNS.some((p) => p.test(text))) score += 26
  if (PREFERENCE_OR_TABOO_PATTERN.test(text)) score += 20
  if (SKILL_WORK_DEVICE_PATTERN.test(text)) score += 16
  if (TIME_PLAN_EVENT_PATTERN.test(text)) score += 15
  if (SHORT_HIGH_VALUE_PATTERN.test(text)) score += 18

  // 变化、否定与纠错优先
  if (SHIFT_OR_CORRECTION_PATTERN.test(text)) score += 28

  // 跨日期多次出现的主题提升权重
  if (topicDistinctDays >= 3) score += 16
  else if (topicDistinctDays === 2) score += 10

  // 碎片合并形成完整语义段落加分
  if (sourceCount >= 2) score += 8

  // 信息密度：合理长度（12~160 字）含汉字/字母比例高
  if (text.length >= 12 && text.length <= 180) score += 8

  // 与已有记忆同主题且可能构成补充/更新时提升优先级
  const normText = normalizeMemoryText(text)
  for (const entry of existingEntries) {
    const entryTopic = detectTopic(entry.summary).key
    const currentTopic = detectTopic(text).key
    if (entryTopic !== 'general' && entryTopic === currentTopic) {
      if (
        SHIFT_OR_CORRECTION_PATTERN.test(text) ||
        detectPolarity(text) !== detectPolarity(entry.summary)
      ) {
        score += 24
        break
      }
      if (normText !== normalizeMemoryText(entry.summary)) {
        score += 8
        break
      }
    }
  }

  return Math.min(100, score)
}

/**
 * 执行第二层（本地预处理+碎片合并+增量跳重）、第三层（轻量中文信息价值评分）
 * 与第四层（时间分层+主题去重+保留语义变化），全程本机零 AI 调用。
 */
export function runLocalRefinementPipeline(input: {
  messages: GroupMemorySourceMessage[]
  existingEntries: GroupMemoryEntry[]
  existingStates: Map<string, MessageProcessStateRecord>
  strategy: GroupMemoryExtractStrategy
  smartSelectBudget: number
  startMs: number
  endMs: number
  forceReanalyze?: boolean
  excludedUnitIds?: Set<string>
}): LocalPipelineResult {
  const alreadyAnalyzedMessages: GroupMemorySourceMessage[] = []
  const filteredOutMessages: GroupMemorySourceMessage[] = []
  const freshMessages: GroupMemorySourceMessage[] = []

  // 短时间刷屏与完全重复检测窗口
  const recentTextWindow = new Map<string, number>()

  const sortedRaw = [...input.messages].sort(
    (a, b) => a.sentAtMs - b.sentAtMs || a.anchorMessageId.localeCompare(b.anchorMessageId)
  )

  for (const msg of sortedRaw) {
    const stateKey = `${msg.senderId}::${msg.anchorMessageId}`
    const prevState = input.existingStates.get(stateKey)

    // 增量跳重：仅当消息确实已完成 AI 分析或已被确认/忽略且内容哈希未变化时跳过；
    // 仅扫描/待分析（pending_ai）的消息不能跳过！
    if (
      !input.forceReanalyze &&
      prevState &&
      prevState.contentHash === msg.sourceFingerprint &&
      (prevState.status === 'analyzed' ||
        prevState.status === 'candidate_created' ||
        prevState.status === 'confirmed' ||
        prevState.status === 'ignored_or_forgotten')
    ) {
      alreadyAnalyzedMessages.push(msg)
      continue
    }

    // 1) 过滤低价值噪声、媒体占位、纯表情、敏感信息
    if (isLowValueMessage(msg.text)) {
      filteredOutMessages.push(msg)
      continue
    }

    // 2) 短时间刷屏/重复检测（10 分钟内完全相同归一化文本视为重复刷屏）
    const normKey = `${msg.senderId}|${normalizeMemoryText(msg.text)}`
    const lastSeenMs = recentTextWindow.get(normKey)
    if (lastSeenMs !== undefined && msg.sentAtMs - lastSeenMs <= 600_000) {
      filteredOutMessages.push(msg)
      continue
    }
    recentTextWindow.set(normKey, msg.sentAtMs)
    freshMessages.push(msg)
  }

  // 第二层：碎片化连续发言合并（保留所有原始消息证据）
  const coalescedGroups = coalesceFragmentedMessages(freshMessages)

  // 计算跨日主题统计
  const topicDaysMap = new Map<string, Set<string>>()
  const topicCountMap = new Map<string, number>()
  for (const group of coalescedGroups) {
    const combinedText = group.map((m) => m.text).join('，')
    const topic = detectTopic(combinedText)
    const dayKey = new Date(group[0].sentAtMs).toISOString().slice(0, 10)
    const days = topicDaysMap.get(topic.key) ?? new Set<string>()
    days.add(dayKey)
    topicDaysMap.set(topic.key, days)
    topicCountMap.set(topic.key, (topicCountMap.get(topic.key) ?? 0) + 1)
  }

  const minMs = sortedRaw.length > 0 ? sortedRaw[0].sentAtMs : input.startMs
  const maxMs = sortedRaw.length > 0 ? sortedRaw[sortedRaw.length - 1].sentAtMs : input.endMs
  const effectiveStart = input.startMs > 0 ? input.startMs : minMs
  const spanDays = Math.max(1, Math.ceil((maxMs - effectiveStart) / 86_400_000))

  // 第三层：中文价值评分
  const rawUnits: CoalescedMessageUnit[] = coalescedGroups.map((group) => {
    const text = group.map((m) => m.text).join('，')
    const topic = detectTopic(text)
    const distinctDays = topicDaysMap.get(topic.key)?.size ?? 1
    const mentionCount = topicCountMap.get(topic.key) ?? 1
    const first = group[0]
    const last = group[group.length - 1]
    const bucket = computeTimeBucket(last.sentAtMs, spanDays)
    const anchorIds = group.map((m) => m.anchorMessageId)
    const unitId = createHash('sha256')
      .update(`${first.senderId}|${anchorIds.join(',')}`)
      .digest('hex')
      .slice(0, 16)
    const score = scoreUnit(text, group.length, distinctDays, input.existingEntries)

    return {
      unitId,
      senderId: first.senderId,
      senderName: first.senderName,
      text: text.slice(0, 420),
      sentAtMs: last.sentAtMs,
      evidence: group.map((m) => ({
        anchorMessageId: m.anchorMessageId,
        sentAtMs: m.sentAtMs,
        senderId: m.senderId,
        sourceFingerprint: m.sourceFingerprint
      })),
      sourceMessages: group,
      score,
      topicKey: topic.key,
      topicLabel: topic.label,
      bucketKey: bucket.bucketKey,
      bucketLabel: bucket.bucketLabel,
      mentionCount,
      distinctDays,
      hasSemanticShift: SHIFT_OR_CORRECTION_PATTERN.test(text),
      isSupplementSample: false,
      estimatedTokens: estimateTextTokens(text) + 28
    }
  })

  // 第四层：主题去重 + 保留语义变化（极性变化如喜欢咖啡 → 戒咖啡绝不坍缩）
  const dedupedUnits: CoalescedMessageUnit[] = []
  const topicRepresentatives = new Map<string, { unit: CoalescedMessageUnit; polarity: string }>()

  for (const unit of rawUnits) {
    if (input.excludedUnitIds?.has(unit.unitId)) continue

    const polarity = detectPolarity(unit.text)
    const normSig = `${unit.topicKey}:${polarity}:${normalizeMemoryText(unit.text).slice(0, 32)}`

    if (unit.topicKey === 'general') {
      dedupedUnits.push(unit)
      continue
    }

    const prevRep = topicRepresentatives.get(unit.topicKey)
    if (!prevRep) {
      topicRepresentatives.set(unit.topicKey, { unit, polarity })
      dedupedUnits.push(unit)
      continue
    }

    // 检测到同主题极性/状态演变（如 3 月喜欢咖啡 -> 9 月戒咖啡），双方均标记变化并强制保留！
    if (prevRep.polarity !== polarity || polarity === 'shift') {
      prevRep.unit.hasSemanticShift = true
      unit.hasSemanticShift = true
      unit.score = Math.min(100, unit.score + 20)
      topicRepresentatives.set(unit.topicKey, { unit, polarity })
      dedupedUnits.push(unit)
      continue
    }

    // 同主题同极性：在不同时间桶保留代表，同一时间桶且高相似则累加计数而不重复提交
    if (prevRep.unit.bucketKey === unit.bucketKey && prevRep.unit.topicKey === unit.topicKey) {
      if (
        normalizeMemoryText(prevRep.unit.text) === normalizeMemoryText(unit.text) ||
        normSig ===
          `${prevRep.unit.topicKey}:${prevRep.polarity}:${normalizeMemoryText(prevRep.unit.text).slice(0, 32)}`
      ) {
        prevRep.unit.mentionCount += 1
        continue
      }
    }

    if (unit.score > prevRep.unit.score) {
      topicRepresentatives.set(unit.topicKey, { unit, polarity })
    }
    dedupedUnits.push(unit)
  }

  const selection = selectUnitsByStrategy({
    dedupedUnits,
    strategy: input.strategy,
    smartSelectBudget: input.smartSelectBudget,
    excludedUnitIds: input.excludedUnitIds,
    existingStates: input.existingStates
  })

  return {
    memberTotalMessages: input.messages.length,
    alreadyAnalyzedMessages,
    filteredOutMessages,
    validCandidates: selection.validCandidates,
    selectedUnits: selection.selectedUnits,
    deferredUnits: selection.deferredUnits
  }
}

export function selectUnitsByStrategy(input: {
  dedupedUnits: CoalescedMessageUnit[]
  strategy: GroupMemoryExtractStrategy
  smartSelectBudget: number
  excludedUnitIds?: Set<string>
  existingStates?: Map<string, MessageProcessStateRecord>
}): {
  validCandidates: CoalescedMessageUnit[]
  selectedUnits: CoalescedMessageUnit[]
  deferredUnits: CoalescedMessageUnit[]
} {
  const activePool = input.excludedUnitIds?.size
    ? input.dedupedUnits.filter((u) => !input.excludedUnitIds!.has(u.unitId))
    : [...input.dedupedUnits]

  // 增量提炼：仅处理此前从未被任何任务扫描过、或内容发生变化的新增有效消息（排除此前智能精选故意暂留的历史 pending_ai）。
  if (input.strategy === 'incremental' && input.existingStates && input.existingStates.size > 0) {
    const brandNew: CoalescedMessageUnit[] = []
    const historicalDeferred: CoalescedMessageUnit[] = []
    for (const unit of activePool) {
      const isNewOrChanged = unit.sourceMessages.some((msg) => {
        const prev = input.existingStates!.get(`${msg.senderId}::${msg.anchorMessageId}`)
        return !prev || prev.contentHash !== msg.sourceFingerprint
      })
      if (isNewOrChanged) brandNew.push(unit)
      else historicalDeferred.push(unit)
    }
    const orderedNew = brandNew.sort((a, b) => a.sentAtMs - b.sentAtMs)
    return {
      validCandidates: activePool.sort((a, b) => a.sentAtMs - b.sentAtMs),
      selectedUnits: orderedNew,
      deferredUnits: historicalDeferred.sort((a, b) => a.sentAtMs - b.sentAtMs)
    }
  }

  // 自动完整提炼（full）或首次增量提炼：全部未分析有效候选均进入待处理队列（按时间升序）
  if (input.strategy === 'full' || input.strategy === 'incremental') {
    const ordered = [...activePool].sort((a, b) => a.sentAtMs - b.sentAtMs)
    return {
      validCandidates: ordered,
      selectedUnits: ordered,
      deferredUnits: []
    }
  }

  // 智能精选（smart）：时间分层轮询 + 优先保留语义变化 + 10% 补充样本，绝不凑数
  const budget = Math.max(1, input.smartSelectBudget)
  if (activePool.length <= budget) {
    const ordered = [...activePool].sort((a, b) => a.sentAtMs - b.sentAtMs)
    return {
      validCandidates: ordered,
      selectedUnits: ordered,
      deferredUnits: []
    }
  }

  const selectedSet = new Set<string>()
  const selected: CoalescedMessageUnit[] = []

  const shiftQuota = Math.max(2, Math.floor(budget * 0.4))
  const shiftUnits = activePool
    .filter((u) => u.hasSemanticShift)
    .sort((a, b) => b.score - a.score || b.sentAtMs - a.sentAtMs)
  for (const unit of shiftUnits) {
    if (selected.length >= shiftQuota) break
    selectedSet.add(unit.unitId)
    selected.push(unit)
  }

  const supplementQuota = Math.max(1, Math.floor(budget * 0.1))
  const mainTarget = Math.max(selected.length, budget - supplementQuota)

  const buckets = new Map<string, CoalescedMessageUnit[]>()
  for (const unit of activePool) {
    if (selectedSet.has(unit.unitId)) continue
    const list = buckets.get(unit.bucketKey) ?? []
    list.push(unit)
    buckets.set(unit.bucketKey, list)
  }
  const bucketKeys = Array.from(buckets.keys()).sort()
  for (const key of bucketKeys) {
    buckets.get(key)!.sort((a, b) => b.score - a.score || b.sentAtMs - a.sentAtMs)
  }

  const usedTopicCount = new Map<string, number>()
  let progress = true
  while (selected.length < mainTarget && progress) {
    progress = false
    for (const key of bucketKeys) {
      if (selected.length >= mainTarget) break
      const list = buckets.get(key)!
      if (list.length === 0) continue
      let pickIdx = 0
      let bestAdjusted = -1
      for (let i = 0; i < Math.min(list.length, 6); i += 1) {
        const candidate = list[i]
        const topicPenalty = (usedTopicCount.get(candidate.topicKey) ?? 0) * 6
        const adjusted = candidate.score - topicPenalty
        if (adjusted > bestAdjusted) {
          bestAdjusted = adjusted
          pickIdx = i
        }
      }
      const [picked] = list.splice(pickIdx, 1)
      selectedSet.add(picked.unitId)
      selected.push(picked)
      usedTopicCount.set(picked.topicKey, (usedTopicCount.get(picked.topicKey) ?? 0) + 1)
      progress = true
    }
  }

  const remainingPool = activePool.filter((u) => !selectedSet.has(u.unitId))
  if (remainingPool.length > 0 && selected.length < budget) {
    const need = Math.min(budget - selected.length, remainingPool.length)
    const step = Math.max(1, Math.floor(remainingPool.length / need))
    for (let i = 0; i < remainingPool.length && selected.length < budget; i += step) {
      const sample = remainingPool[i]
      sample.isSupplementSample = true
      selectedSet.add(sample.unitId)
      selected.push(sample)
    }
  }

  selected.sort((a, b) => a.sentAtMs - b.sentAtMs)
  const deferredUnits = activePool
    .filter((u) => !selectedSet.has(u.unitId))
    .sort((a, b) => a.sentAtMs - b.sentAtMs)

  return {
    validCandidates: activePool.sort((a, b) => a.sentAtMs - b.sentAtMs),
    selectedUnits: selected,
    deferredUnits
  }
}

export function toPreflightCandidates(
  units: CoalescedMessageUnit[],
  aliasResolver: (senderId: string) => string
): GroupMemoryPreflightCandidate[] {
  return units.map((unit) => ({
    unitId: unit.unitId,
    anchorMessageIds: unit.evidence.map((e) => e.anchorMessageId),
    sentAtMs: unit.sentAtMs,
    atLabel: formatIsoWithLocalOffset(unit.sentAtMs).slice(0, 16).replace('T', ' '),
    authorAlias: aliasResolver(unit.senderId),
    text: unit.text,
    score: unit.score,
    bucketLabel: unit.bucketLabel,
    topicHint: unit.topicLabel,
    mentionCount: unit.mentionCount,
    hasSemanticShift: unit.hasSemanticShift,
    estimatedTokens: unit.estimatedTokens
  }))
}
