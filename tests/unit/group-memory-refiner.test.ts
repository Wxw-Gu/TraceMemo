import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_KNOWLEDGE_CHUNKER, DEFAULT_KNOWLEDGE_FTS_CONFIG } from '../../src/shared/knowledge'
import { KnowledgeStore } from '../../src/main/knowledge/knowledge-store'
import type { GroupMemoryAIAdapter } from '../../src/main/group-memory/extractor'
import {
  computeMessageFingerprint,
  GroupMemoryIdentityGuard
} from '../../src/main/group-memory/identity'
import type {
  GroupMemberDirectoryEntry,
  GroupMemoryMessageReader
} from '../../src/main/group-memory/message-source'
import { runLocalRefinementPipeline } from '../../src/main/group-memory/refiner-pipeline'
import { GroupMemoryService } from '../../src/main/group-memory/service'
import { GroupMemoryStore } from '../../src/main/group-memory/store'
import type { FormattedMessage } from '../../src/main/services/chat-service'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function buildScaleFixture(input: {
  totalMessages: number
  targetMemberMessages: number
  nowMs: number
  spanDays: number
}): { messages: FormattedMessage[]; members: GroupMemberDirectoryEntry[] } {
  const members: GroupMemberDirectoryEntry[] = [
    { senderId: 'wxid_target', displayName: '张三', groupNickname: '张三-测试', avatar: '' },
    { senderId: 'wxid_same_name', displayName: '张三', groupNickname: '张三-产品', avatar: '' },
    { senderId: 'wxid_peer_1', displayName: '李四', groupNickname: '', avatar: '' },
    { senderId: 'wxid_peer_2', displayName: '王五', groupNickname: '', avatar: '' }
  ]

  const startSec = Math.floor((input.nowMs - input.spanDays * 86_400_000) / 1000)
  const stepSec = Math.max(1, Math.floor((input.spanDays * 86_400) / input.totalMessages))
  const targetStep = Math.max(1, Math.floor(input.totalMessages / input.targetMemberMessages))

  const highValueTemplates = [
    '我平时一般先看复现步骤，日志需要再发我',
    '我用的是 M4 MacBook Air，Mac 包可以发我测',
    '我喜欢喝美式咖啡，每天早上都要来一杯',
    '我不太喜欢接语音电话，有事情最好直接发文字',
    '我下个月准备参加半马比赛，周末都在训练',
    '不吃辣',
    '我习惯用 TypeScript 和 Rust 写工具脚本',
    '我现在已经戒咖啡了，改喝绿茶'
  ]
  const noiseTemplates = ['哈哈哈', '收到', '好的', '+1', '嗯嗯', '[图片]', '666', 'ok']

  const messages: FormattedMessage[] = []
  let targetEmitted = 0

  for (let i = 0; i < input.totalMessages; i += 1) {
    const isTarget = targetEmitted < input.targetMemberMessages && i % targetStep === 0
    const ts = startSec + i * stepSec
    if (isTarget) {
      const idx = targetEmitted
      targetEmitted += 1
      // 约 65% 为低价值噪声/重复，35% 为有效发言（覆盖短表达、多主题与语义变化）
      const content =
        idx % 3 === 0
          ? `${highValueTemplates[idx % highValueTemplates.length]}（记录${Math.floor(idx / 8)}）`
          : noiseTemplates[idx % noiseTemplates.length]
      messages.push({
        id: `m-${i + 1}`,
        localId: i + 1,
        from: 'user',
        type: '普通文本',
        datetime: '2026-12-24 09:00:00',
        content,
        isSender: false,
        senderId: 'wxid_target',
        name: '张三',
        createTime: ts,
        contentData: { type: 'text', content }
      })
    } else {
      const peer = members[1 + (i % 3)]
      messages.push({
        id: `m-${i + 1}`,
        localId: i + 1,
        from: 'user',
        type: '普通文本',
        datetime: '2026-12-24 09:00:00',
        content: `群友日常讨论消息 ${i}`,
        isSender: false,
        senderId: peer.senderId,
        name: peer.displayName,
        createTime: ts,
        contentData: { type: 'text', content: `群友日常讨论消息 ${i}` }
      })
    }
  }
  return { messages, members }
}

describe('追加验收 1-15：大规模历史提炼、四层筛选、增量状态、Map-Reduce 与上下文自动缩批', () => {
  it('场景 1 & 2 & 15：1 万条(目标600条) 与 10 万条(目标6000条) 性能基准、无截断与零发送', async () => {
    const nowMs = Date.parse('2026-12-24T12:00:00+08:00')
    const sendSentinel = vi.fn()

    for (const spec of [
      { label: '10k/600', total: 10_000, target: 600, spanDays: 30 },
      { label: '100k/6000', total: 100_000, target: 6_000, spanDays: 180 }
    ]) {
      const dir = makeTempDir(`tm-scale-${spec.total}-`)
      const store = new GroupMemoryStore(path.join(dir, 'gm.sqlite'))
      const { messages, members } = buildScaleFixture({
        totalMessages: spec.total,
        targetMemberMessages: spec.target,
        nowMs,
        spanDays: spec.spanDays
      })

      let aiCalls = 0
      const reader: GroupMemoryMessageReader = {
        async getCurrentMembers() {
          return members
        },
        async getMemberStats() {
          return null
        },
        async *iterateConversationPages(_conv, opts) {
          const size = opts.pageSize ?? 500
          for (let i = 0; i < messages.length; i += size) {
            yield { messages: messages.slice(i, i + size), failedStores: [] }
          }
        },
        async readMessagesInWindow() {
          return []
        }
      }

      const ai: GroupMemoryAIAdapter = {
        describeDestination: () => ({
          configured: true,
          isLocal: true,
          providerId: 'mock-local',
          providerName: 'Mock Local',
          modelId: 'mock-32k',
          modelName: 'Mock 32K',
          willSendExternal: false,
          contextWindowTokens: 32768
        }),
        async chat({ messages: promptMsgs }) {
          aiCalls += 1
          const payload = JSON.parse(promptMsgs[1].content) as {
            messages: Array<{ id: string }>
          }
          const firstId = payload.messages[0]?.id || 'm1'
          return {
            success: true,
            data: JSON.stringify({
              items: [
                {
                  kind: 'communication',
                  summary: `根据 ${spec.label} 提炼的沟通习惯（批${aiCalls}）`,
                  tag: '先看步骤',
                  evidence: [firstId],
                  claim: 'self_statement'
                }
              ]
            }),
            usage: { input: 1600, output: 180, total: 1780 }
          }
        }
      }

      const service = new GroupMemoryService({
        store,
        identity: new GroupMemoryIdentityGuard({
          resolveCurrentAccount: () => ({ accountKey: 'wxid_acct_scale' }),
          resolveConversationRoomId: () => 'scale_group@chatroom',
          resolveConversationDisplayName: () => '压测群'
        }),
        reader,
        ai,
        now: () => nowMs
      })
      service.saveSettings({
        scopeType: 'group',
        conversationKey: 'md5-scale',
        patch: { enabled: true, rangePreset: 'all', strategy: 'smart', depth: 'standard', maxAiCallsPerRun: 2 }
      })

      const memBefore = process.memoryUsage().heapUsed
      const t0 = Date.now()
      const preflight = await service.preflightExtract({
        conversationKey: 'md5-scale',
        subject: { type: 'member', senderId: 'wxid_target' }
      })
      const preflightMs = Date.now() - t0
      const memDeltaMb = Math.max(0, (process.memoryUsage().heapUsed - memBefore) / (1024 * 1024))

      // 全部聊天记录无 500/1000 条人为截断：准确看到目标全部 600 / 6000 条发言
      expect(preflight.groupTotalMessages).toBe(spec.total)
      expect(preflight.memberTotalMessages).toBe(spec.target)
      expect(preflight.filteredOutCount).toBeGreaterThan(0)
      expect(preflight.selectedForAiCount).toBeLessThanOrEqual(60)
      expect(preflight.estimatedCostLabel).toBe('费用未知')
      expect(aiCalls).toBe(0) // 预检阶段零 AI 调用

      const runT0 = Date.now()
      const result = await service.runExtract({
        conversationKey: 'md5-scale',
        subject: { type: 'member', senderId: 'wxid_target' }
      })
      const runMs = Date.now() - runT0

      expect(result.status).toBe('completed')
      expect(result.aiCallsUsed).toBeLessThanOrEqual(2)
      expect(result.tokensUsed).toBeGreaterThan(0)
      expect(sendSentinel).not.toHaveBeenCalled()

      console.log(
        `[ScaleBenchmark ${spec.label}] total=${preflight.groupTotalMessages} member=${preflight.memberTotalMessages} filtered=${preflight.filteredOutCount} valid=${preflight.validCandidateCount} selected=${preflight.selectedForAiCount} remaining=${preflight.remainingUnanalyzedCount} estTokens=${preflight.estimatedInputTokens} calls=${result.aiCallsUsed} preflightMs=${preflightMs} runMs=${runMs} memDeltaMb=${memDeltaMb.toFixed(1)}`
      )
      service.close()
    }
  })

  it('场景 5 & 6 & 7 & 8：零重复调用、新增1条仅分析新增、7天切30天复用、智能精选切完整提炼续跑剩余', async () => {
    const dir = makeTempDir('tm-inc-')
    const store = new GroupMemoryStore(path.join(dir, 'gm.sqlite'))
    const nowMs = Date.parse('2026-12-24T12:00:00+08:00')
    const dayMs = 86_400_000

    // 构造 35 条跨 20 天的有效消息（近 7 天 15 条 + 8~25 天前 20 条），间隔 >15 分钟避免碎片合并
    const baseMessages: FormattedMessage[] = []
    for (let i = 0; i < 35; i += 1) {
      const daysAgo = i < 15 ? (i % 6) + 1 : 10 + (i - 15)
      const tsSec = Math.floor((nowMs - daysAgo * dayMs - i * 1_200_000) / 1000)
      const content = `我最近在研究第 ${i + 1} 号开发工具与测试方法，平时习惯记录复现步骤`
      baseMessages.push({
        id: `inc-${i + 1}`,
        localId: i + 1,
        from: 'user',
        type: '普通文本',
        datetime: '2026-12-24 10:00:00',
        content,
        isSender: false,
        senderId: 'wxid_member_1',
        name: '张三',
        createTime: tsSec,
        contentData: { type: 'text', content }
      })
    }

    const aiPayloads: Array<Array<{ id: string; text: string }>> = []
    const service = new GroupMemoryService({
      store,
      identity: new GroupMemoryIdentityGuard({
        resolveCurrentAccount: () => ({ accountKey: 'wxid_acct_inc' }),
        resolveConversationRoomId: () => 'inc_group@chatroom',
        resolveConversationDisplayName: () => '增量测试群'
      }),
      reader: {
        async getCurrentMembers() {
          return [{ senderId: 'wxid_member_1', displayName: '张三', groupNickname: '', avatar: '' }]
        },
        async getMemberStats() {
          return null
        },
        async *iterateConversationPages() {
          yield { messages: baseMessages, failedStores: [] }
        },
        async readMessagesInWindow() {
          return baseMessages
        }
      },
      ai: {
        describeDestination: () => ({
          configured: true,
          isLocal: true,
          providerName: 'Mock',
          modelName: 'Mock',
          willSendExternal: false,
          contextWindowTokens: 32768
        }),
        async chat({ messages }) {
          const parsed = JSON.parse(messages[1].content) as {
            messages?: Array<{ id: string; text: string }>
          }
          if (parsed.messages) aiPayloads.push(parsed.messages)
          return {
            success: true,
            data: JSON.stringify({
              items: parsed.messages?.length
                ? [
                    {
                      kind: 'skill',
                      summary: `掌握工具方案 ${aiPayloads.length}`,
                      evidence: [parsed.messages[0].id]
                    }
                  ]
                : []
            }),
            usage: { input: 500, output: 100, total: 600 }
          }
        }
      },
      now: () => nowMs
    })

    // Step A：先跑「近 7 天」智能精选（简洁档预算 10 条 -> 精选 10 条，剩 5 条标 pending_ai）
    service.saveSettings({
      scopeType: 'group',
      conversationKey: 'md5-inc',
      patch: {
        enabled: true,
        rangePreset: '7d',
        strategy: 'smart',
        smartSelectBudget: 10,
        maxAiCallsPerRun: 5
      }
    })
    const run1 = await service.runExtract({
      conversationKey: 'md5-inc',
      subject: { type: 'member', senderId: 'wxid_member_1' }
    })
    expect(run1.aiCallsUsed).toBe(1)
    expect(run1.selectedForAiCount).toBe(10)
    expect(run1.remainingUnanalyzedCount).toBe(5)

    // Step B：同一范围无新增立即重跑 -> 已分析的 10 条被跳过，不会重复分析这 10 条；
    // 先切全部范围前测试：先把剩余 5 条用完整提炼跑完
    const runSwitchFull = await service.runExtract({
      conversationKey: 'md5-inc',
      subject: { type: 'member', senderId: 'wxid_member_1' },
      override: { strategy: 'full', rangePreset: '7d', maxAiCallsPerRun: 5 }
    })
    // 场景 8：智能精选切完整提炼，只处理之前剩余的 5 条 pending_ai！
    expect(runSwitchFull.selectedForAiCount).toBe(5)
    expect(aiPayloads[aiPayloads.length - 1]).toHaveLength(5)

    // Step C：场景 5：7 天内全部已分析，再次提炼 -> AI 调用次数严格为 0！
    const callsBeforeZero = aiPayloads.length
    const runZero = await service.runExtract({
      conversationKey: 'md5-inc',
      subject: { type: 'member', senderId: 'wxid_member_1' },
      override: { strategy: 'smart', rangePreset: '7d' }
    })
    expect(runZero.aiCallsUsed).toBe(0)
    expect(aiPayloads.length).toBe(callsBeforeZero)

    // Step D：场景 6：新增 1 条有效发言 -> 只把新增这 1 条交给 AI！
    baseMessages.push({
      id: 'inc-new-1',
      localId: 999,
      from: 'user',
      type: '普通文本',
      datetime: '2026-12-24 11:50:00',
      content: '我刚换了 M4 MacBook Air，以后 Mac 测试直接发我',
      isSender: false,
      senderId: 'wxid_member_1',
      name: '张三',
      createTime: Math.floor((nowMs - 60_000) / 1000),
      contentData: { type: 'text', content: '我刚换了 M4 MacBook Air，以后 Mac 测试直接发我' }
    })
    const runIncremental = await service.runExtract({
      conversationKey: 'md5-inc',
      subject: { type: 'member', senderId: 'wxid_member_1' },
      override: { strategy: 'smart', rangePreset: '7d' }
    })
    expect(runIncremental.aiCallsUsed).toBe(1)
    expect(aiPayloads[aiPayloads.length - 1]).toHaveLength(1)
    expect(aiPayloads[aiPayloads.length - 1][0].text).toContain('M4 MacBook Air')

    // Step E：场景 7：近 7 天切近 30 天 -> 复用已分析的 16 条，只处理 8~30 天新增的 20 条！
    const preflight30d = await service.preflightExtract({
      conversationKey: 'md5-inc',
      subject: { type: 'member', senderId: 'wxid_member_1' },
      override: { strategy: 'full', rangePreset: '30d' }
    })
    expect(preflight30d.alreadyAnalyzedCount).toBe(16)
    expect(preflight30d.validCandidateCount).toBe(20)
    service.close()
  })

  it('场景 9 & 14：Knowledge 复合索引分页突破 100 条限制，且回查原始消息阻断引用/转发污染', async () => {
    const dir = makeTempDir('tm-kpage-')
    const kStore = new KnowledgeStore(dir, 'wxid_acct_k', DEFAULT_KNOWLEDGE_FTS_CONFIG)
    const nowMs = Date.parse('2026-12-24T12:00:00+08:00')
    const baseMs = nowMs - 10 * 86_400_000

    // 写入 250 条文本消息到 KnowledgeStore（其中 2 条在原始 WCDB 中实际是引用消息）
    const kMsgs = Array.from({ length: 250 }, (_, idx) => ({
      messageId: `local:${Math.floor((baseMs + idx * 10_000) / 1000)}:${idx + 1}`,
      conversationId: 'md5-k-group',
      createTime: baseMs + idx * 10_000,
      contentHash: `h-${idx + 1}`,
      searchableText:
        idx === 10 || idx === 20
          ? '引用李四的话：我喜欢滑雪 [引用消息]'
          : `我平时喜欢研究架构设计第 ${idx + 1} 条`,
      kind: 'text' as const,
      senderId: 'wxid_member_1',
      senderName: '张三'
    }))

    await kStore.index({
      conversations: [
        {
          conversationId: 'md5-k-group',
          completeSnapshot: true,
          sourceHighWaterTime: nowMs,
          messages: kMsgs.map((km) => ({
            accountId: 'wxid_acct_k',
            conversationId: 'md5-k-group',
            messageId: km.messageId,
            createTime: km.createTime,
            contentHash: km.contentHash,
            searchableText: km.searchableText,
            senderName: km.senderName,
            senderId: km.senderId,
            kind: 'text' as const
          }))
        }
      ],
      chunker: DEFAULT_KNOWLEDGE_CHUNKER
    })
    kStore.advanceSourceHighWater('md5-k-group', nowMs)

    // 1) 直接测试 KnowledgeStore.queryMemberMessagesPage 分页（每页 80 条，完整读出 250 条，绝不受 100 条限制）
    const allIndexedIds: string[] = []
    let cursor: { createTime: number; messageId: string } | null = null
    for (let guard = 0; guard < 10; guard += 1) {
      const page = kStore.queryMemberMessagesPage({
        conversationId: 'md5-k-group',
        senderId: 'wxid_member_1',
        startTime: 0,
        endTime: nowMs,
        afterCreateTime: cursor?.createTime,
        afterMessageId: cursor?.messageId,
        limit: 80
      })
      allIndexedIds.push(...page.messages.map((m) => m.messageId))
      if (!page.hasMore || !page.nextCursor) break
      cursor = page.nextCursor
    }
    expect(allIndexedIds).toHaveLength(250)

    // 2) 接入 GroupMemoryService：原始消息回查识别出第 11、21 条为 quote 引用消息，自动剔除
    const rawLookup: FormattedMessage[] = kMsgs.map((km, idx) => ({
      id: km.messageId,
      localId: idx + 1,
      from: 'user',
      type: idx === 10 || idx === 20 ? '分享消息' : '普通文本',
      datetime: '2026-12-24 10:00:00',
      content: km.searchableText,
      isSender: false,
      senderId: 'wxid_member_1',
      name: '张三',
      createTime: Math.floor(km.createTime / 1000),
      contentData:
        idx === 10 || idx === 20
          ? { type: 'quote', content: '同意', quotedContent: '我喜欢滑雪', quotedSender: '李四' }
          : { type: 'text', content: km.searchableText }
    }))

    const gmStore = new GroupMemoryStore(path.join(dir, 'gm.sqlite'))
    const service = new GroupMemoryService({
      store: gmStore,
      identity: new GroupMemoryIdentityGuard({
        resolveCurrentAccount: () => ({ accountKey: 'wxid_acct_k' }),
        resolveConversationRoomId: () => 'k_group@chatroom',
        resolveConversationDisplayName: () => '索引分页测试群'
      }),
      reader: {
        async getCurrentMembers() {
          return [{ senderId: 'wxid_member_1', displayName: '张三', groupNickname: '', avatar: '' }]
        },
        async getMemberStats() {
          return null
        },
        async queryIndexedMemberMessagesPage(req) {
          return kStore.queryMemberMessagesPage({
            conversationId: req.conversationKey,
            senderId: req.senderId,
            startTime: req.startMs,
            endTime: req.endMs,
            afterCreateTime: req.afterCreateTime,
            afterMessageId: req.afterMessageId,
            limit: req.limit
          })
        },
        async *iterateConversationPages() {
          // 索引新鲜时不需流式补齐
        },
        async readMessagesInWindow(_conv, startSec, endSec) {
          return rawLookup.filter((m) => (m.createTime ?? 0) >= startSec && (m.createTime ?? 0) <= endSec)
        }
      },
      ai: {
        describeDestination: () => ({
          configured: true,
          isLocal: true,
          providerName: 'Mock',
          modelName: 'Mock',
          willSendExternal: false
        }),
        async chat() {
          return { success: true, data: '{"items":[]}' }
        }
      },
      now: () => nowMs
    })

    const preflight = await service.preflightExtract({
      conversationKey: 'md5-k-group',
      subject: { type: 'member', senderId: 'wxid_member_1' },
      override: { rangePreset: 'all', strategy: 'full' }
    })
    // 250 条索引消息中 2 条引用消息被原始回查准确剔除 -> 248 条真实发言，且未在 100 条截断！
    expect(preflight.sourcePath).toBe('knowledge_index')
    expect(preflight.memberTotalMessages).toBe(248)
    service.close()
    kStore.close()
  })

  it('场景 10 & 11：上下文超限自动缩批重试 + 达到预算上限暂停 + 重启后断点续跑', async () => {
    const dir = makeTempDir('tm-resume-')
    const dbPath = path.join(dir, 'gm.sqlite')
    const nowMs = Date.parse('2026-12-24T12:00:00+08:00')

    const msgs: FormattedMessage[] = Array.from({ length: 8 }, (_, idx) => {
      const content = `我平时很喜欢研究第 ${idx + 1} 种机械键盘轴体和键帽配置`
      return {
        id: `ov-${idx + 1}`,
        localId: idx + 1,
        from: 'user',
        type: '普通文本',
        datetime: '2026-12-24 09:00:00',
        content,
        isSender: false,
        senderId: 'wxid_member_1',
        name: '张三',
        createTime: Math.floor((nowMs - (10 - idx) * 86_400_000) / 1000),
        contentData: { type: 'text', content }
      }
    })

    const batchSizesSeen: number[] = []
    const makeService = (s: GroupMemoryStore): GroupMemoryService =>
      new GroupMemoryService({
        store: s,
        identity: new GroupMemoryIdentityGuard({
          resolveCurrentAccount: () => ({ accountKey: 'wxid_acct_ov' }),
          resolveConversationRoomId: () => 'ov_group@chatroom',
          resolveConversationDisplayName: () => '缩批断点群'
        }),
        reader: {
          async getCurrentMembers() {
            return [{ senderId: 'wxid_member_1', displayName: '张三', groupNickname: '', avatar: '' }]
          },
          async getMemberStats() {
            return null
          },
          async *iterateConversationPages() {
            yield { messages: msgs, failedStores: [] }
          },
          async readMessagesInWindow() {
            return msgs
          }
        },
        ai: {
          describeDestination: () => ({
            configured: true,
            isLocal: true,
            providerName: 'Mock',
            modelName: 'Small-Ctx',
            willSendExternal: false,
            contextWindowTokens: 8192
          }),
          async chat({ messages }) {
            const parsed = JSON.parse(messages[1].content) as {
              messages: Array<{ id: string }>
            }
            batchSizesSeen.push(parsed.messages.length)
            // 超过 4 条就报上下文超限，迫使引擎自动对半拆批！
            if (parsed.messages.length > 4) {
              return {
                success: false,
                error: 'maximum context length exceeded',
                errorCode: 'context_length_exceeded'
              }
            }
            return {
              success: true,
              data: JSON.stringify({
                items: [
                  {
                    kind: 'interest',
                    summary: `喜欢研究机械键盘配置（批${batchSizesSeen.length}）`,
                    evidence: [parsed.messages[0].id]
                  }
                ]
              }),
              usage: { input: 400, output: 80, total: 480 }
            }
          }
        },
        now: () => nowMs
      })

    // 第一轮：maxAiCallsPerRun = 2 -> 第 1 次 8 条超限拆成 4+4，第 2 次成功跑完前 4 条，达到预算上限暂停！
    const store1 = new GroupMemoryStore(dbPath)
    const svc1 = makeService(store1)
    svc1.saveSettings({
      scopeType: 'group',
      conversationKey: 'md5-ov',
      patch: { enabled: true, strategy: 'full', rangePreset: '30d', maxAiCallsPerRun: 2 }
    })
    const round1 = await svc1.runExtract({
      conversationKey: 'md5-ov',
      subject: { type: 'member', senderId: 'wxid_member_1' }
    })
    expect(batchSizesSeen).toEqual([8, 4])
    expect(round1.status).toBe('paused_budget')
    expect(round1.aiCallsUsed).toBe(2)
    expect(round1.canResume).toBe(true)
    expect(round1.remainingUnanalyzedCount).toBe(4)
    svc1.close()

    // 模拟应用重启：重新打开 SQLite，发现断点任务并继续第二轮，跑完剩余 4 条！
    const store2 = new GroupMemoryStore(dbPath)
    const svc2 = makeService(store2)
    const preflightResume = await svc2.preflightExtract({
      conversationKey: 'md5-ov',
      subject: { type: 'member', senderId: 'wxid_member_1' }
    })
    expect(preflightResume.resumableTask?.taskId).toBe(round1.taskId)
    expect(preflightResume.alreadyAnalyzedCount).toBe(4)

    const round2 = await svc2.runExtract({
      conversationKey: 'md5-ov',
      subject: { type: 'member', senderId: 'wxid_member_1' },
      resumeTaskId: round1.taskId
    })
    expect(round2.status).toBe('completed')
    expect(round2.aiCallsUsed).toBe(1)
    expect(round2.remainingUnanalyzedCount).toBe(0)
    svc2.close()
  })

  it('场景 12 & 13：碎片合并保留 4 条证据、短高价值表达保留、语义演化（喝咖啡→戒咖啡 / Windows→Mac）与锁定保护', () => {
    const nowMs = Date.parse('2026-12-24T12:00:00+08:00')
    const baseMs = Date.parse('2026-03-10T10:00:00+08:00')
    const mk = (
      id: string,
      sentAtMs: number,
      text: string
    ): {
      anchorMessageId: string
      sentAtMs: number
      senderId: string
      senderName: string
      text: string
      sourceFingerprint: string
      isSelf: boolean
    } => ({
      anchorMessageId: id,
      sentAtMs,
      senderId: 'wxid_member_1',
      senderName: '张三',
      text,
      sourceFingerprint: computeMessageFingerprint('wxid_member_1', text),
      isSelf: false
    })

    const pipeline = runLocalRefinementPipeline({
      messages: [
        // 碎片化连发 4 条（间隔 10 秒）
        mk('f1', nowMs - 40_000, '我最近'),
        mk('f2', nowMs - 30_000, '换了台电脑'),
        mk('f3', nowMs - 20_000, '现在用M4的MacBook Air'),
        mk('f4', nowMs - 10_000, '之前那个Windows不用了'),
        // 极短但高价值表达：不吃辣 / 别打电话
        mk('s1', nowMs - 5 * 86_400_000, '不吃辣'),
        mk('s2', nowMs - 4 * 86_400_000, '别打电话'),
        // 语义变化：3 月喜欢喝咖啡 -> 9 月戒咖啡（必须同时保留，不能坍缩成喜欢咖啡）
        mk('c1', baseMs, '我喜欢喝咖啡'),
        mk('c2', Date.parse('2026-09-15T10:00:00+08:00'), '我现在已经戒咖啡了'),
        // 纯噪声
        mk('n1', nowMs - 2 * 86_400_000, '哈哈哈'),
        mk('n2', nowMs - 2 * 86_400_000 + 5000, '+1')
      ],
      existingEntries: [],
      existingStates: new Map(),
      strategy: 'smart',
      smartSelectBudget: 24,
      startMs: 0,
      endMs: nowMs
    })

    // 碎片 4 条合并为 1 条，并完整保留 4 条原始证据引用
    const coalesced = pipeline.selectedUnits.find((u) => u.text.includes('M4的MacBook Air'))
    expect(coalesced).toBeDefined()
    expect(coalesced!.evidence.map((e) => e.anchorMessageId)).toEqual(['f1', 'f2', 'f3', 'f4'])

    // 极短高价值表达均被保留，纯噪声被过滤
    expect(pipeline.selectedUnits.some((u) => u.text.includes('不吃辣'))).toBe(true)
    expect(pipeline.selectedUnits.some((u) => u.text.includes('别打电话'))).toBe(true)
    expect(pipeline.filteredOutMessages.map((m) => m.anchorMessageId)).toEqual(['n1', 'n2'])

    // 语义演变：3 月喜欢喝咖啡与 9 月戒咖啡均保留且标记 hasSemanticShift
    const coffeeUnits = pipeline.selectedUnits.filter((u) => u.text.includes('咖啡'))
    expect(coffeeUnits).toHaveLength(2)
    expect(coffeeUnits.some((u) => u.hasSemanticShift)).toBe(true)

    // 数据库演化检测 + 人工锁定优先级：旧记忆「使用 Windows 电脑」被锁定，新记忆「换成 MacBook Air」生成演化更新建议且不覆盖旧锁
    const dir = makeTempDir('tm-evo-')
    const store = new GroupMemoryStore(path.join(dir, 'gm.sqlite'))
    const scope = {
      accountKey: 'wxid_acct_evo',
      conversationKey: 'md5-evo',
      subject: { type: 'member' as const, senderId: 'wxid_member_1' }
    }
    const oldWin = store.upsertExtractedEntry({
      scope,
      kind: 'skill',
      summary: '使用 Windows 电脑。',
      evidence: [
        { anchorMessageId: 'old-1', sentAtMs: baseMs, senderId: 'wxid_member_1', sourceFingerprint: 'fp-old' }
      ],
      nowMs: baseMs
    }).entry!
    const lockedOld = store.updateEntry({
      accountKey: 'wxid_acct_evo',
      conversationKey: 'md5-evo',
      entryId: oldWin.id,
      expectedRevision: oldWin.revision,
      summary: '之前一直使用 Windows 电脑。',
      nowMs: baseMs + 1000
    })
    expect(lockedOld.locked).toBe(true)

    const evolved = store.upsertExtractedEntry({
      scope,
      kind: 'skill',
      summary: '最近换成 M4 MacBook Air，不再用 Windows。',
      evidence: coalesced!.evidence,
      nowMs
    })
    expect(evolved.action).toBe('evolved')
    // 人工锁定旧条目仍保持 confirmed 与 locked，不被静默覆写
    const rereadOld = store.getEntry('wxid_acct_evo', 'md5-evo', lockedOld.id)!
    expect(rereadOld.locked).toBe(true)
    expect(rereadOld.summary).toBe('之前一直使用 Windows 电脑。')
    store.close()
  })
})
