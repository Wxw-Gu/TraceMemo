import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type {
  GroupMemoryBackgroundTask,
  GroupMemoryDataChangedEvent,
  GroupMemoryPreflightProgress,
  GroupMemoryTaskNotification
} from '../../src/shared/group-memory'
import type { GroupMemoryAIAdapter } from '../../src/main/group-memory/extractor'
import { GroupMemoryIdentityGuard } from '../../src/main/group-memory/identity'
import type { GroupMemberDirectoryEntry } from '../../src/main/group-memory/message-source'
import { GroupMemoryService } from '../../src/main/group-memory/service'
import { GroupMemoryStore } from '../../src/main/group-memory/store'
import type { FormattedMessage } from '../../src/main/services/chat-service'

function makeMsg(input: {
  id: string
  localId: number
  senderId: string
  name: string
  sentAtMs: number
  text: string
}): FormattedMessage {
  const sec = Math.floor(input.sentAtMs / 1000)
  return {
    id: input.id,
    localId: input.localId,
    from: 'user',
    type: '普通文本',
    datetime: new Date(input.sentAtMs).toISOString(),
    content: input.text,
    isSender: false,
    senderId: input.senderId,
    name: input.name,
    createTime: sec,
    contentData: { type: 'text', content: input.text }
  }
}

async function waitUntil(predicate: () => boolean, timeoutMs = 6000, stepMs = 15): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('等待后台任务状态超时')
    }
    await new Promise((r) => setTimeout(r, stepMs))
  }
}

describe('群记忆紧急修复与架构升级：21 项专项回归测试', () => {
  it('场景 12-17 & P0 零结果修复：多模型非标格式（<think>+代码块+别名字段+数字ID）正常入库、实时刷新、待确认展示、批量确认与成员/本群状态隔离', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gm-p0-zero-fix-'))
    const dbPath = join(dir, 'gm.sqlite')
    const nowMs = Date.parse('2026-12-25T10:00:00+08:00')
    const baseMs = nowMs - 5 * 86_400_000
    const sendSentinel = vi.fn()

    const messages: FormattedMessage[] = [
      makeMsg({
        id: 'm-101',
        localId: 101,
        senderId: 'wxid_zhangsan',
        name: '张三',
        sentAtMs: baseMs + 60_000,
        text: '我平时习惯用 MacBook Pro 写 TypeScript 和 Rust，Windows 已经不用了。'
      }),
      makeMsg({
        id: 'm-102',
        localId: 102,
        senderId: 'wxid_zhangsan',
        name: '张三',
        sentAtMs: baseMs + 300_000,
        text: '我不吃香菜也不吃重辣，聚餐点清汤锅就好，另外晚上十一点后别打电话。'
      }),
      makeMsg({
        id: 'm-103',
        localId: 103,
        senderId: 'wxid_zhangsan',
        name: '张三',
        sentAtMs: baseMs + 86_400_000,
        text: '周末我一般去周边徒步拍照，下周三下午三点我来负责回归发版验证。'
      }),
      makeMsg({
        id: 'm-104',
        localId: 104,
        senderId: 'wxid_lisi',
        name: '李四',
        sentAtMs: baseMs + 90_000_000,
        text: '群规明确一下：每周五 16:00 代码封版，群里说「发车」就是开始灰度发布。'
      })
    ]

    const dataChangedEvents: GroupMemoryDataChangedEvent[] = []
    const notifications: GroupMemoryTaskNotification[] = []

    const store = new GroupMemoryStore(dbPath)
    const service = new GroupMemoryService({
      store,
      identity: new GroupMemoryIdentityGuard({
        resolveCurrentAccount: () => ({ accountKey: 'wxid_acct_1' }),
        resolveConversationRoomId: () => 'tech_group@chatroom',
        resolveConversationDisplayName: () => '技术交流群'
      }),
      reader: {
        async getCurrentMembers(): Promise<GroupMemberDirectoryEntry[]> {
          return [
            { senderId: 'wxid_zhangsan', displayName: '张三', groupNickname: '', avatar: '' },
            { senderId: 'wxid_lisi', displayName: '李四', groupNickname: '', avatar: '' }
          ]
        },
        async getMemberStats() {
          return null
        },
        async countConversationMessages() {
          return messages.length
        },
        async *iterateConversationPages() {
          yield { messages, failedStores: [] }
        },
        async readMessagesInWindow() {
          return messages
        }
      },
      ai: {
        describeDestination: () => ({
          configured: true,
          isLocal: true,
          providerName: 'MockLLM',
          modelName: 'Reasoner-V3',
          willSendExternal: false,
          contextWindowTokens: 32768
        }),
        async chat({ messages: promptMsgs }) {
          const payload = JSON.parse(promptMsgs[1].content) as {
            mode: 'member' | 'group'
            messages: Array<{ id: string; text: string }>
          }
          if (payload.mode === 'group') {
            // 模拟推理模型返回 <think>{干扰花括号}</think> + markdown 代码块 + memories 别名 + 中文分类 + 数字 ID
            const groupMsgIdx = payload.messages.findIndex((m) => m.text.includes('封版')) + 1 || 1
            return {
              success: true,
              data: `<think>先分析群聊共识 {temp: 1}</think>\n\`\`\`json\n{"memories":[{"category":"群内约定","content":"每周五 16:00 代码封版。","ids":[${groupMsgIdx}],"tags":["周五封版"]},{"kind":"群内术语","text":"群内术语「发车」指开始灰度发布。","messageIds":"M${groupMsgIdx}"}]}\n\`\`\``,
              usage: { input: 600, output: 180, total: 780 }
            }
          }
          // 成员模式：同样测试别名字段与多条正向有效记忆
          return {
            success: true,
            data: `\`\`\`json
[
  {"kind":"技能与设备","content":"主力使用 MacBook Pro 开发 TypeScript 与 Rust。","evidenceIds":[1],"tag":"Rust与TS"},
  {"kind":"沟通偏好","title":"饮食忌口不吃香菜与重辣，晚上 23:00 后勿打电话。","refs":["m2"],"tag":"晚间勿扰"},
  {"kind":"兴趣爱好","summary":"周末喜欢户外徒步与摄影，并约定负责周三下午回归验证。","evidence":["m3"],"tag":"徒步摄影"}
]
\`\`\``,
            usage: { input: 720, output: 220, total: 940 }
          }
        }
      },
      now: () => nowMs,
      onDataChanged: (e) => dataChangedEvents.push(e),
      onTaskNotification: (n) => notifications.push(n)
    })

    service.saveSettings({
      scopeType: 'group',
      conversationKey: 'md5-tech',
      patch: { enabled: true }
    })

    // 1) 先执行「本群公共记忆提炼」：验证不会污染张三个人提炼的未分析状态！
    const groupTask = await service.startBackgroundExtractTask({
      request: {
        conversationKey: 'md5-tech',
        subject: { type: 'group' },
        scopeMode: 'group'
      }
    })
    await waitUntil(() => service.getBackgroundTask(groupTask.taskId)?.status === 'completed')

    const groupDetail = await service.getSubjectDetail('md5-tech', { type: 'group' })
    expect(groupDetail.entries).toHaveLength(2)
    expect(groupDetail.entries.every((e) => e.review === 'pending')).toBe(true)
    expect(groupDetail.entries.map((e) => e.summary).join(' ')).toContain('每周五 16:00 代码封版')
    expect(groupDetail.entries.map((e) => e.summary).join(' ')).toContain('灰度发布')

    // 2) 再执行「张三成员记忆提炼」：此前本群提炼扫过张三消息，但成员作用域独立，张三 3 条正向记忆全部成功提炼入库！
    const memberTask = await service.startBackgroundExtractTask({
      request: {
        conversationKey: 'md5-tech',
        subject: { type: 'member', senderId: 'wxid_zhangsan' },
        scopeMode: 'member'
      }
    })
    await waitUntil(() => service.getBackgroundTask(memberTask.taskId)?.status === 'completed')

    const finishedMemberTask = service.getBackgroundTask(memberTask.taskId)!
    expect(finishedMemberTask.createdCount).toBe(3)
    expect(finishedMemberTask.diagnostics.aiRawReturnCount).toBe(3)
    expect(finishedMemberTask.diagnostics.dbWrittenCount).toBe(3)
    expect(finishedMemberTask.diagnostics.frontendVisibleCount).toBe(3)

    // 验证批次落盘实时刷新广播与完成通知均已发出
    expect(dataChangedEvents.some((e) => e.reason === 'batch_written')).toBe(true)
    expect(notifications.some((n) => n.taskId === memberTask.taskId)).toBe(true)

    // 3) 验证待确认记忆直接在 getSubjectDetail 返回（绝非必须确认后才可见），且支持一键批量确认联动自动标签
    const memberDetailBefore = await service.getSubjectDetail('md5-tech', {
      type: 'member',
      senderId: 'wxid_zhangsan'
    })
    expect(memberDetailBefore.entries).toHaveLength(3)
    expect(memberDetailBefore.entries.every((e) => e.review === 'pending')).toBe(true)

    const batchConfirmed = service.confirmEntriesBatch({
      conversationKey: 'md5-tech',
      entryIds: memberDetailBefore.entries.map((e) => e.id)
    })
    expect(batchConfirmed).toHaveLength(3)

    const memberDetailAfter = await service.getSubjectDetail('md5-tech', {
      type: 'member',
      senderId: 'wxid_zhangsan'
    })
    expect(memberDetailAfter.entries.every((e) => e.review === 'confirmed')).toBe(true)
    expect(memberDetailAfter.tags.map((t) => t.name)).toEqual(
      expect.arrayContaining(['Rust与TS', '晚间勿扰', '徒步摄影'])
    )
    expect(memberDetailAfter.impression?.summary).toBeTruthy()
    expect(sendSentinel).not.toHaveBeenCalled()

    service.close()
  })

  it('场景 1-4：10 万条群消息流式预检性能、10 阶段实时进度、中途附着不重算、预检缓存命中秒开', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gm-100k-preflight-'))
    const dbPath = join(dir, 'gm.sqlite')
    const nowMs = Date.parse('2026-12-25T10:00:00+08:00')
    const baseSec = Math.floor((nowMs - 25 * 86_400_000) / 1000)

    const totalGroupMsgs = 100_000
    const targetMemberMsgs = 5_000
    let iteratePassCount = 0
    let windowReadCalls = 0
    const progressStages: GroupMemoryPreflightProgress[] = []

    const store = new GroupMemoryStore(dbPath)
    const service = new GroupMemoryService({
      store,
      identity: new GroupMemoryIdentityGuard({
        resolveCurrentAccount: () => ({ accountKey: 'wxid_acct_perf' }),
        resolveConversationRoomId: () => 'huge_group@chatroom',
        resolveConversationDisplayName: () => '十万消息压测群'
      }),
      reader: {
        async getCurrentMembers() {
          return [{ senderId: 'wxid_target', displayName: '张三', groupNickname: '', avatar: '' }]
        },
        async getMemberStats() {
          return null
        },
        async countConversationMessages() {
          return totalGroupMsgs
        },
        async *iterateConversationPages(_conv, opts) {
          // 若是命中缓存后的 5 秒尾部探测（sinceMs 接近最新消息），只返回最后几条，不计入全量扫描遍数
          const latestMsgMs = (baseSec + totalGroupMsgs) * 1000
          if (opts.sinceMs && opts.sinceMs >= latestMsgMs - 10_000) {
            const tail: FormattedMessage[] = []
            for (let i = totalGroupMsgs - 5; i < totalGroupMsgs; i += 1) {
              const isTarget = i % 20 === 0
              const content = isTarget ? `我最近第 ${i} 次在调试分布式缓存与架构优化` : '好的收到'
              tail.push({
                id: `msg-${i + 1}`,
                localId: i + 1,
                from: 'user',
                type: '普通文本',
                datetime: '2026-12-25 09:59:00',
                content,
                isSender: false,
                senderId: isTarget ? 'wxid_target' : `wxid_other_${i % 40}`,
                name: isTarget ? '张三' : '群友',
                createTime: baseSec + i + 1,
                contentData: { type: 'text', content }
              })
            }
            yield { messages: tail, failedStores: [] }
            return
          }

          iteratePassCount += 1
          const pageSize = opts.pageSize ?? 800
          for (let offset = 0; offset < totalGroupMsgs; offset += pageSize) {
            const end = Math.min(totalGroupMsgs, offset + pageSize)
            const batch: FormattedMessage[] = []
            for (let i = offset; i < end; i += 1) {
              const isTarget = i % 20 === 0
              const isNoise = i % 40 === 0
              const content = isTarget
                ? isNoise
                  ? '哈哈哈收到'
                  : `我平时喜欢用 Mac 开发分布式存储系统模块 ${i % 90}`
                : '普通群友日常讨论'
              batch.push({
                id: `msg-${i + 1}`,
                localId: i + 1,
                from: 'user',
                type: '普通文本',
                datetime: '2026-12-15 10:00:00',
                content,
                isSender: false,
                senderId: isTarget ? 'wxid_target' : `wxid_other_${i % 40}`,
                name: isTarget ? '张三' : '群友',
                createTime: baseSec + i + 1,
                contentData: { type: 'text', content }
              })
            }
            yield { messages: batch, failedStores: [] }
          }
        },
        async readMessagesInWindow() {
          windowReadCalls += 1
          return []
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
        chat: async () => ({ success: true, data: '{"items":[]}' })
      },
      now: () => nowMs,
      onPreflightProgress: (p) => progressStages.push(p)
    })

    service.saveSettings({
      scopeType: 'group',
      conversationKey: 'md5-huge',
      patch: { enabled: true }
    })

    // 场景 3：同时发起两次后台预检（模拟预检中途关闭弹窗又立即重新打开），必须附着到同一个 taskId！
    const t0 = Date.now()
    const attached1 = await service.startOrAttachPreflightTask({
      conversationKey: 'md5-huge',
      subject: { type: 'member', senderId: 'wxid_target' }
    })
    const attached2 = await service.startOrAttachPreflightTask({
      conversationKey: 'md5-huge',
      subject: { type: 'member', senderId: 'wxid_target' }
    })
    expect(attached2.taskId).toBe(attached1.taskId)

    await waitUntil(() => service.getBackgroundTask(attached1.taskId)?.status === 'ready', 10_000)
    const firstColdMs = Date.now() - t0
    const readyTask = service.getBackgroundTask(attached1.taskId)!

    await expect(
      service.startBackgroundExtractTask({
        preflightTaskId: readyTask.taskId,
        request: {
          conversationKey: 'md5-huge',
          subject: { type: 'member', senderId: 'wxid_other' }
        }
      })
    ).rejects.toThrow('预检目标')
    expect(iteratePassCount).toBe(1)
    expect(windowReadCalls).toBe(0) // 0 次 N+1 窗口重扫！
    expect(readyTask.preflight?.scannedMessages).toBe(totalGroupMsgs)
    expect(readyTask.preflight?.memberTotalMessages).toBe(targetMemberMsgs)
    expect(progressStages.length).toBeGreaterThanOrEqual(5)
    expect(progressStages.some((p) => p.stage === 'scanning_pages' && (p.percent ?? 0) > 20)).toBe(
      true
    )

    // 场景 4：预检完成后重复打开（且切换分析深度 concise -> deep），命中缓存零全量重扫！
    const tCache = Date.now()
    const cachedPreflight = await service.preflightExtract({
      conversationKey: 'md5-huge',
      subject: { type: 'member', senderId: 'wxid_target' },
      override: { depth: 'deep', strategy: 'smart' }
    })
    const cachedWarmMs = Date.now() - tCache

    expect(cachedPreflight.fromCache).toBe(true)
    await expect(
      service.startBackgroundExtractTask({
        preflightTaskId: readyTask.taskId,
        request: {
          conversationKey: 'md5-huge',
          subject: { type: 'member', senderId: 'wxid_other' }
        }
      })
    ).rejects.toThrow('预检目标')
    expect(iteratePassCount).toBe(1) // 依然只有 1 次全量扫描！
    expect(cachedPreflight.selectedForAiCount).toBe(120)
    // eslint-disable-next-line no-console
    console.log(
      `[Preflight 100k Benchmark] coldStreamMs=${firstColdMs}ms warmCacheMs=${cachedWarmMs}ms stagesEmitted=${progressStages.length} windowNPlus1Calls=${windowReadCalls}`
    )
    expect(cachedWarmMs).toBeLessThan(Math.max(50, firstColdMs))

    service.close()
  })

  it('场景 5-11 & 19：后台自动连续多批执行（无需逐轮点）、关抽屉/切群不影响、预算暂停与追加、暂停/继续/取消、重启断点恢复且已成批次零重复扣费', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gm-bg-continuous-'))
    const dbPath = join(dir, 'gm.sqlite')
    const nowMs = Date.parse('2026-12-25T11:00:00+08:00')
    const baseMs = nowMs - 10 * 86_400_000

    // 构造 24 条高信息量独立发言，配合 512 单批 Token 预算切分为 >= 3 个批次连续自动跑完
    const msgs: FormattedMessage[] = Array.from({ length: 24 }, (_, idx) =>
      makeMsg({
        id: `c-${idx + 1}`,
        localId: idx + 1,
        senderId: 'wxid_m1',
        name: '张三',
        sentAtMs: baseMs + idx * 7_200_000,
        text: `我平时负责第 ${idx + 1} 号核心网关与订单引擎的架构设计，主力使用 Rust 与 Kubernetes 做低延迟调优，每周四下午进行容量评审。`
      })
    )

    const seenBatchFirstTexts: string[] = []
    let aiCallTotal = 0

    const buildService = (s: GroupMemoryStore, delayPerCallMs = 25): GroupMemoryService =>
      new GroupMemoryService({
        store: s,
        identity: new GroupMemoryIdentityGuard({
          resolveCurrentAccount: () => ({ accountKey: 'wxid_acct_bg' }),
          resolveConversationRoomId: (k) => `${k}@chatroom`,
          resolveConversationDisplayName: (k) => (k === 'md5-g1' ? '架构群' : '闲聊群')
        }),
        reader: {
          async getCurrentMembers() {
            return [{ senderId: 'wxid_m1', displayName: '张三', groupNickname: '', avatar: '' }]
          },
          async getMemberStats() {
            return null
          },
          async countConversationMessages() {
            return msgs.length
          },
          async *iterateConversationPages(convKey) {
            yield { messages: convKey === 'md5-g1' ? msgs : [], failedStores: [] }
          },
          async readMessagesInWindow(convKey) {
            return convKey === 'md5-g1' ? msgs : []
          }
        },
        ai: {
          describeDestination: () => ({
            configured: true,
            isLocal: true,
            providerName: 'Mock',
            modelName: 'Mock',
            willSendExternal: false,
            contextWindowTokens: 16384
          }),
          async chat({ messages: promptMsgs }) {
            aiCallTotal += 1
            await new Promise((r) => setTimeout(r, delayPerCallMs))
            const userObj = JSON.parse(promptMsgs[1].content) as {
              messages: Array<{ id: string; text: string }>
            }
            seenBatchFirstTexts.push(userObj.messages[0].text)
            return {
              success: true,
              data: JSON.stringify({
                items: userObj.messages.map((m, i) => ({
                  kind: 'skill',
                  summary: `负责微服务模块(${aiCallTotal}-${i + 1})的 Rust 与 K8s 架构调优。`,
                  evidence: [m.id]
                }))
              }),
              usage: { input: 500, output: 120, total: 620 }
            }
          }
        },
        now: () => nowMs
      })

    // 1) 验证自动连续执行多批次（4 批 > 旧版 2 次上限）无需任何人工点击直接跑完！
    // 同时在运行期间切换到另一个群 md5-g2 读取概览，验证后台任务丝毫不受影响且结果 100% 归属 md5-g1！
    const store1 = new GroupMemoryStore(dbPath)
    const svc1 = buildService(store1, 30)
    svc1.saveSettings({
      scopeType: 'group',
      conversationKey: 'md5-g1',
      patch: { enabled: true }
    })
    svc1.saveSettings({
      scopeType: 'group',
      conversationKey: 'md5-g2',
      patch: { enabled: true }
    })

    const autoTask = await svc1.startBackgroundExtractTask({
      request: {
        conversationKey: 'md5-g1',
        subject: { type: 'member', senderId: 'wxid_m1' },
        override: {
          strategy: 'full',
          batchTokenBudget: 1024, // 24 条长消息自动拆成 >=3 批连续跑完！
          taskBudget: {
            executeAllPlanned: true,
            concurrency: 1,
            requestIntervalMs: 10,
            maxRetriesPerBatch: 1
          }
        }
      }
    })

    // 提炼运行中切换去查另一个群 md5-g2
    const g2Overview = await svc1.getOverview('md5-g2')
    expect(g2Overview.groupEntryCount).toBe(0)

    await waitUntil(() => svc1.getBackgroundTask(autoTask.taskId)?.status === 'completed')
    const doneTask = svc1.getBackgroundTask(autoTask.taskId)!
    expect(doneTask.totalBatches).toBeGreaterThanOrEqual(2)
    expect(doneTask.callsUsed).toBe(doneTask.totalBatches)
    expect(doneTask.createdCount).toBe(24)

    const g1Detail = await svc1.getSubjectDetail('md5-g1', {
      type: 'member',
      senderId: 'wxid_m1'
    })
    const g2Detail = await svc1.getSubjectDetail('md5-g2', {
      type: 'member',
      senderId: 'wxid_m1'
    })
    expect(g1Detail.entries).toHaveLength(24)
    expect(g2Detail.entries).toHaveLength(0) // 零串群！

    // 2) 验证预算上限暂停（budget_exhausted）-> 模拟应用退出重启（interrupted，不擅自调用 AI）-> 追加预算从断点恢复且已成功批次不重复扣费！
    svc1.clearScope({ conversationKey: 'md5-g1' })
    svc1.saveSettings({
      scopeType: 'group',
      conversationKey: 'md5-g1',
      patch: { enabled: true }
    })
    aiCallTotal = 0
    seenBatchFirstTexts.length = 0

    const limitedTask = await svc1.startBackgroundExtractTask({
      request: {
        conversationKey: 'md5-g1',
        subject: { type: 'member', senderId: 'wxid_m1' },
        override: {
          strategy: 'full',
          batchTokenBudget: 1024,
          maxAiCallsPerRun: 1, // 严格限制只跑 1 批就触发 budget_exhausted
          taskBudget: {
            executeAllPlanned: false,
            maxAiCalls: 1,
            concurrency: 1,
            requestIntervalMs: 0,
            maxRetriesPerBatch: 0
          }
        }
      }
    })

    await waitUntil(() => svc1.getBackgroundTask(limitedTask.taskId)?.status === 'budget_exhausted')
    const pausedSnap = svc1.getBackgroundTask(limitedTask.taskId)!
    expect(pausedSnap.callsUsed).toBe(1)
    expect(pausedSnap.remainingMessages).toBeGreaterThan(0)
    const firstBatchText = seenBatchFirstTexts[0]
    svc1.close()

    // 模拟应用重启：未授权前 0 次额外 AI 调用
    const store2 = new GroupMemoryStore(dbPath)
    const svc2 = buildService(store2, 5)
    expect(aiCallTotal).toBe(1)

    // 用户授权追加预算并恢复任务
    await svc2.resumeBackgroundTask({
      taskId: limitedTask.taskId,
      additionalAiCalls: 10
    })
    await waitUntil(() => svc2.getBackgroundTask(limitedTask.taskId)?.status === 'completed')

    // 验证第 1 批绝没有被重复调用扣费！
    expect(seenBatchFirstTexts.filter((t) => t === firstBatchText)).toHaveLength(1)
    const allRecoveredEntries = (
      await svc2.getSubjectDetail('md5-g1', { type: 'member', senderId: 'wxid_m1' })
    ).entries
    expect(allRecoveredEntries).toHaveLength(24)

    svc2.close()
  })

  it('场景 18：全群综合提炼单次本地扫描（禁止逐成员扫库），严格区分群公共记忆与各成员个人档案归属', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gm-comprehensive-'))
    const dbPath = join(dir, 'gm.sqlite')
    const nowMs = Date.parse('2026-12-25T12:00:00+08:00')
    const baseMs = nowMs - 3 * 86_400_000

    let iterateCalls = 0
    const msgs: FormattedMessage[] = [
      // 张三 3 条
      makeMsg({
        id: 'ca-1',
        localId: 1,
        senderId: 'wxid_u1',
        name: '张三',
        sentAtMs: baseMs + 1000,
        text: '我平时只喝冰美式，咖啡因耐受度很高。'
      }),
      makeMsg({
        id: 'ca-2',
        localId: 2,
        senderId: 'wxid_u1',
        name: '张三',
        sentAtMs: baseMs + 200_000,
        text: '我主力用 Neovim 和 Arch Linux 做后端性能剖析。'
      }),
      makeMsg({
        id: 'ca-3',
        localId: 3,
        senderId: 'wxid_u1',
        name: '张三',
        sentAtMs: baseMs + 400_000,
        text: '有问题直接发群里 @ 我，我先看火焰图。'
      }),
      // 李四 3 条
      makeMsg({
        id: 'cb-1',
        localId: 4,
        senderId: 'wxid_u2',
        name: '李四',
        sentAtMs: baseMs + 600_000,
        text: '我周末常打羽毛球双打，用尤尼克斯球拍。'
      }),
      makeMsg({
        id: 'cb-2',
        localId: 5,
        senderId: 'wxid_u2',
        name: '李四',
        sentAtMs: baseMs + 800_000,
        text: '群里统一约定每周二上午十点同步项目迭代进度。'
      }),
      makeMsg({
        id: 'cb-3',
        localId: 6,
        senderId: 'wxid_u2',
        name: '李四',
        sentAtMs: baseMs + 1_000_000,
        text: '我主要负责 iOS 客户端 SwiftUI 交互重构。'
      }),
      // 王五仅 1 条（低于最低发言门槛 2 条，应被自动跳过）
      makeMsg({
        id: 'cc-1',
        localId: 7,
        senderId: 'wxid_u3',
        name: '王五',
        sentAtMs: baseMs + 1_200_000,
        text: '我偶尔来看看大家聊什么。'
      })
    ]

    const store = new GroupMemoryStore(dbPath)
    const service = new GroupMemoryService({
      store,
      identity: new GroupMemoryIdentityGuard({
        resolveCurrentAccount: () => ({ accountKey: 'wxid_acct_comp' }),
        resolveConversationRoomId: () => 'comp_group@chatroom',
        resolveConversationDisplayName: () => '综合研发群'
      }),
      reader: {
        async getCurrentMembers() {
          return [
            { senderId: 'wxid_u1', displayName: '张三', groupNickname: '', avatar: '' },
            { senderId: 'wxid_u2', displayName: '李四', groupNickname: '', avatar: '' },
            { senderId: 'wxid_u3', displayName: '王五', groupNickname: '', avatar: '' }
          ]
        },
        async getMemberStats() {
          return null
        },
        async countConversationMessages() {
          return msgs.length
        },
        async *iterateConversationPages() {
          iterateCalls += 1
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
          modelName: 'Mock',
          willSendExternal: false
        }),
        async chat({ messages: promptMsgs }) {
          const payload = JSON.parse(promptMsgs[1].content) as {
            mode: 'member' | 'group'
            messages: Array<{ id: string; text: string }>
          }
          if (payload.mode === 'group') {
            const hit =
              payload.messages.find((m) => m.text.includes('每周二')) || payload.messages[0]
            return {
              success: true,
              data: JSON.stringify({
                items: [
                  {
                    kind: 'group_rule',
                    summary: '每周二上午 10:00 同步项目迭代进度。',
                    evidence: [hit.id]
                  }
                ]
              })
            }
          }
          const first = payload.messages[0]
          const summary = first.text.includes('冰美式')
            ? '平时只喝冰美式，主力用 Arch Linux 做后端剖析。'
            : '周末常打羽毛球，负责 iOS SwiftUI 客户端重构。'
          return {
            success: true,
            data: JSON.stringify({
              items: [{ kind: 'interest', summary, evidence: [first.id] }]
            })
          }
        }
      },
      now: () => nowMs
    })

    service.saveSettings({
      scopeType: 'group',
      conversationKey: 'md5-comp',
      patch: { enabled: true }
    })

    const compTask = await service.startBackgroundExtractTask({
      request: {
        conversationKey: 'md5-comp',
        subject: { type: 'group' },
        scopeMode: 'comprehensive',
        override: {
          comprehensiveConfig: {
            minMessageCount: 2,
            maxMembers: 10,
            whitelistSenderIds: [],
            blacklistSenderIds: [],
            onlyActiveMembers: true,
            includeGroupMemory: true
          }
        }
      }
    })

    await waitUntil(() => service.getBackgroundTask(compTask.taskId)?.status === 'completed')

    // 关键验证：全群综合提炼只扫描了会话 1 次（禁止针对每个成员重复扫整个群库）！
    expect(iterateCalls).toBe(1)

    const groupEntries = (await service.getSubjectDetail('md5-comp', { type: 'group' })).entries
    const u1Entries = (
      await service.getSubjectDetail('md5-comp', { type: 'member', senderId: 'wxid_u1' })
    ).entries
    const u2Entries = (
      await service.getSubjectDetail('md5-comp', { type: 'member', senderId: 'wxid_u2' })
    ).entries
    const u3Entries = (
      await service.getSubjectDetail('md5-comp', { type: 'member', senderId: 'wxid_u3' })
    ).entries

    expect(groupEntries).toHaveLength(1)
    expect(groupEntries[0].summary).toContain('每周二上午 10:00')
    expect(u1Entries).toHaveLength(1)
    expect(u1Entries[0].summary).toContain('冰美式')
    expect(u2Entries).toHaveLength(1)
    expect(u2Entries[0].summary).toContain('羽毛球')
    expect(u3Entries).toHaveLength(0) // 未达发言门槛

    service.close()
  })

  it('场景 12-14 & 20：AI 合法空结果（completed_empty）、非法 JSON 保留可重试、全部证据校验失败自动熔断保护、历史零产出修复', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gm-circuit-breaker-'))
    const dbPath = join(dir, 'gm.sqlite')
    const nowMs = Date.parse('2026-12-25T13:00:00+08:00')
    const baseMs = nowMs - 2 * 86_400_000

    const msgs: FormattedMessage[] = Array.from({ length: 6 }, (_, i) =>
      makeMsg({
        id: `cb-m-${i + 1}`,
        localId: i + 1,
        senderId: 'wxid_cb',
        name: '张三',
        sentAtMs: baseMs + i * 7_200_000,
        text: `我最近在研究第 ${i + 1} 代本地向量检索与 SQLite WAL 调优方案。`
      })
    )

    let aiMode: 'empty' | 'bad_json' | 'bad_evidence' | 'good' = 'bad_evidence'

    const store = new GroupMemoryStore(dbPath)
    const aiAdapter: GroupMemoryAIAdapter = {
      describeDestination: () => ({
        configured: true,
        isLocal: true,
        providerName: 'Mock',
        modelName: 'Mock',
        willSendExternal: false
      }),
      async chat({ messages: promptMsgs }) {
        const payload = JSON.parse(promptMsgs[1].content) as {
          messages: Array<{ id: string }>
        }
        if (aiMode === 'empty') {
          return { success: true, data: '{"items":[]}' }
        }
        if (aiMode === 'bad_json') {
          return { success: true, data: '这不是JSON <<< completely broken' }
        }
        if (aiMode === 'bad_evidence') {
          // 返回有效结构，但证据 ID 全部指向不存在的 m999 -> 触发证据校验失败熔断保护！
          return {
            success: true,
            data: JSON.stringify({
              items: [
                {
                  kind: 'skill',
                  summary: '擅长 SQLite WAL 性能调优。',
                  evidence: ['m999']
                }
              ]
            })
          }
        }
        return {
          success: true,
          data: JSON.stringify({
            items: [
              {
                kind: 'skill',
                summary: '近期在研究 SQLite WAL 性能调优方案。',
                evidence: [payload.messages[0].id]
              }
            ]
          })
        }
      }
    }

    const service = new GroupMemoryService({
      store,
      identity: new GroupMemoryIdentityGuard({
        resolveCurrentAccount: () => ({ accountKey: 'wxid_acct_cb' }),
        resolveConversationRoomId: () => 'cb_group@chatroom',
        resolveConversationDisplayName: () => '熔断保护测试群'
      }),
      reader: {
        async getCurrentMembers() {
          return [{ senderId: 'wxid_cb', displayName: '张三', groupNickname: '', avatar: '' }]
        },
        async getMemberStats() {
          return null
        },
        async countConversationMessages() {
          return msgs.length
        },
        async *iterateConversationPages() {
          yield { messages: msgs, failedStores: [] }
        },
        async readMessagesInWindow() {
          return msgs
        }
      },
      ai: aiAdapter,
      now: () => nowMs
    })

    service.saveSettings({
      scopeType: 'group',
      conversationKey: 'md5-cb',
      patch: { enabled: true }
    })

    // 1) 连续证据核验失败：绝不静默标为正常完成，必须触发熔断 failed 且保留失败批次，消息仍为 pending_ai！
    const tBadEv = await service.startBackgroundExtractTask({
      request: {
        conversationKey: 'md5-cb',
        subject: { type: 'member', senderId: 'wxid_cb' },
        override: { strategy: 'full', batchTokenBudget: 1024 }
      }
    })
    await waitUntil(() => service.getBackgroundTask(tBadEv.taskId)?.status === 'failed')
    const failedEvSnap = service.getBackgroundTask(tBadEv.taskId)!
    expect(failedEvSnap.diagnostics.autoPauseReason).toContain('证据消息编号不匹配')
    expect(failedEvSnap.canRetryFailed).toBe(true)

    // 2) 非法 JSON：同样进入 failed 且可重试失败批次！当模型恢复正常（aiMode = 'good'）后重试成功入库！
    aiMode = 'bad_json'
    const tBadJson = await service.startBackgroundExtractTask({
      request: {
        conversationKey: 'md5-cb',
        subject: { type: 'member', senderId: 'wxid_cb' },
        override: { strategy: 'smart' }
      }
    })
    await waitUntil(() => service.getBackgroundTask(tBadJson.taskId)?.status === 'failed')
    expect(service.getBackgroundTask(tBadJson.taskId)?.canRetryFailed).toBe(true)

    aiMode = 'good'
    await service.resumeBackgroundTask({
      taskId: tBadJson.taskId,
      retryFailedOnly: true
    })
    await waitUntil(() => service.getBackgroundTask(tBadJson.taskId)?.status === 'completed')
    const entriesAfterRetry = (
      await service.getSubjectDetail('md5-cb', { type: 'member', senderId: 'wxid_cb' })
    ).entries
    expect(entriesAfterRetry.length).toBeGreaterThanOrEqual(1)

    // 3) AI 合法返回空结果（completed_empty）：与技术故障严格区分！並测试 repairZeroOutputHistory 一键重置重提炼
    service.clearScope({ conversationKey: 'md5-cb' })
    service.saveSettings({
      scopeType: 'group',
      conversationKey: 'md5-cb',
      patch: { enabled: true }
    })
    aiMode = 'empty'
    const tEmpty = await service.startBackgroundExtractTask({
      request: {
        conversationKey: 'md5-cb',
        subject: { type: 'member', senderId: 'wxid_cb' },
        override: { strategy: 'smart' }
      }
    })
    await waitUntil(() => service.getBackgroundTask(tEmpty.taskId)?.status === 'completed_empty')
    expect(service.getBackgroundTask(tEmpty.taskId)?.error).toBeUndefined()

    const repaired = service.repairZeroOutputHistory({
      conversationKey: 'md5-cb',
      subject: { type: 'member', senderId: 'wxid_cb' }
    })
    expect(repaired.resetMessageCount).toBe(6)

    service.close()
  })

  it('群名录返回不全时：从消息与统计补齐真实成员名，getSubjectDetail 直接返回候选记忆且不误标离群', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gm-roster-gap-'))
    const dbPath = join(dir, 'gm.sqlite')
    const nowMs = Date.parse('2026-12-25T15:00:00+08:00')
    const baseMs = nowMs - 2 * 86_400_000

    const msgs: FormattedMessage[] = [
      makeMsg({
        id: 'rg-1',
        localId: 1,
        senderId: 'wxid_speaker_b',
        name: '王五',
        sentAtMs: baseMs + 60_000,
        text: '我平时主力使用 MacBook Air 写前端，咖啡只喝冰美式。'
      }),
      makeMsg({
        id: 'rg-2',
        localId: 2,
        senderId: 'wxid_speaker_b',
        name: '王五',
        sentAtMs: baseMs + 600_000,
        text: '我不吃香菜，晚间十点以后有事发消息别语音。'
      })
    ]

    const store = new GroupMemoryStore(dbPath)
    const identity = new GroupMemoryIdentityGuard({
      resolveCurrentAccount: () => ({ accountKey: 'wxid_acct_gap' }),
      resolveConversationRoomId: () => 'gap_group@chatroom',
      resolveConversationDisplayName: () => '合成交流群'
    })
    identity.onAccountChanged('wxid_acct_gap')

    const service = new GroupMemoryService({
      store,
      identity,
      reader: {
        // 模拟微信群名录暂时返回空数组，依靠消息正文与统计索引补齐真实成员名录
        getCurrentMembers: async () => [],
        getMemberStats: async () => ({
          conversationId: 'md5-gap',
          startTime: baseMs,
          endTime: nowMs,
          freshness: 'fresh',
          complete: true,
          memberCount: 2,
          activeMemberCount: 2,
          silentMemberCount: 0,
          activeMembers: [
            {
              senderId: 'wxid_speaker_a',
              displayName: '张三',
              groupNickname: '张三',
              messageCount: 500,
              lastMessageTime: nowMs - 10_000
            },
            {
              senderId: 'wxid_speaker_b',
              displayName: '王五',
              groupNickname: '王五',
              messageCount: 2,
              lastMessageTime: baseMs + 600_000
            }
          ],
          silentMembers: [],
          unattributedMessages: 0,
          excludedSystemMessages: 0,
          firstMessageTime: baseMs,
          limitations: []
        }),
        async *iterateConversationPages() {
          yield { messages: msgs, failedStores: [] }
        },
        readMessagesInWindow: async () => msgs
      },
      ai: {
        describeDestination: () => ({
          configured: true,
          isLocal: true,
          providerId: 'mock',
          providerName: 'Mock',
          modelId: 'mock-32k',
          modelName: 'Mock 32K',
          willSendExternal: false,
          contextWindowTokens: 32768
        }),
        chat: async () => ({
          success: true,
          data: JSON.stringify({
            items: [
              {
                kind: 'skill_device',
                summary: '主力使用 MacBook Air 编写前端代码。',
                evidence: ['m1'],
                tag: 'Mac前端'
              },
              {
                kind: 'communication',
                summary: '晚间十点后偏好文字留言，避免语音打扰。',
                evidence: ['m2']
              }
            ]
          }),
          usage: { input: 220, output: 95, total: 315 }
        })
      },
      now: () => nowMs
    })

    service.saveSettings({
      scopeType: 'group',
      conversationKey: 'md5-gap',
      patch: { enabled: true }
    })

    const request = {
      conversationKey: 'md5-gap',
      subject: { type: 'member' as const, senderId: 'wxid_speaker_b' }
    }
    const plan = await service.startOrAttachPreflightTask(request)
    const started = await service.startBackgroundExtractTask({
      request,
      preflightTaskId: plan.taskId
    })
    expect(started.taskId).toBe(plan.taskId)
    await waitUntil(() => service.getBackgroundTask(started.taskId)?.status === 'completed')

    const finishedTask = service.getBackgroundTask(started.taskId)!
    await expect(
      service.startBackgroundExtractTask({ request, preflightTaskId: plan.taskId })
    ).rejects.toThrow('计划已失效')
    expect(finishedTask.targetDisplayName).toBe('王五')
    expect(finishedTask.createdCount).toBe(2)

    const local = await service.getSubjectDetail('md5-gap', finishedTask.subject, false)
    expect(local.entries).toHaveLength(2)
    expect(local.member).toBeUndefined()

    const detail = await service.getSubjectDetail('md5-gap', {
      type: 'member',
      senderId: 'wxid_speaker_b'
    })
    expect(detail.entries).toHaveLength(2)
    expect(detail.entries.every((e) => e.review === 'pending')).toBe(true)
    expect(detail.member?.displayName).toContain('王五')

    const overview = await service.getOverview('md5-gap')
    const memberB = overview.members.find((m) => m.senderId === 'wxid_speaker_b')
    expect(memberB).toBeDefined()
    expect(memberB?.displayName).toBe('王五')
    expect(memberB?.isFormerMember).toBe(false)
    expect(memberB?.entryCount).toBe(2)
    expect(memberB?.pendingCount).toBe(2)

    service.close()
  })
})

it.each(['limit', 'pause', 'tokens', 'retry', 'summary', 'shutdown'])(
  '累计预算与断点 %s',
  async (mode) => {
    const n = mode === 'limit' ? 55 : mode === 'pause' ? 6 : 1
    const dir = mkdtempSync(join(tmpdir(), 'gm-meter-'))
    const db = join(dir, 'gm.sqlite')
    const now = Date.now()
    const messages = Array.from({ length: n }, (_, i) =>
      makeMsg({
        id: String(100 + i),
        localId: i + 100,
        senderId: 'wxid_m',
        name: '张三',
        sentAtMs: now - (n - i) * 3600000,
        text: '我负责第' + i + '号工程的后端开发和数据库维护。'
      })
    )
    const conversationKey = 'group'
    let calls = 0,
      scans = 0
    let release = () => {}
    const waiting = new Promise<void>((r) => {
      release = r
    })
    const build = () =>
      new GroupMemoryService({
        store: new GroupMemoryStore(db),
        identity: new GroupMemoryIdentityGuard({
          resolveCurrentAccount: () => ({ accountKey: 'wxid_a' }),
          resolveConversationRoomId: () => 'room@chatroom',
          resolveConversationDisplayName: () => '测试群'
        }),
        reader: {
          getCurrentMembers: async () => [
            { senderId: 'wxid_m', displayName: '张三', groupNickname: '', avatar: '' }
          ],
          getMemberStats: async () => null,
          async *iterateConversationPages() {
            scans++
            yield { messages, failedStores: [] }
          },
          readMessagesInWindow: async () => messages
        },
        ai: {
          describeDestination: () => ({
            configured: true,
            isLocal: true,
            willSendExternal: false,
            providerName: 'mock',
            modelName: 'mock'
          }),
          async chat({ messages: prompt }) {
            calls++
            if (mode === 'shutdown' && calls === 1) await waiting
            if (mode === 'pause' && calls === 2) svc.pauseBackgroundTask(id)
            if (mode === 'retry' && calls === 1) return { success: false, error: 'timeout' }
            const payload = JSON.parse(prompt[1].content)
            const result = payload.clusters
              ? { impression: '负责后端开发。', sources: [0] }
              : {
                  items: [
                    {
                      kind: 'skill',
                      summary: payload.messages[0].text,
                      evidence: [payload.messages[0].id]
                    }
                  ]
                }
            return { success: true, data: JSON.stringify(result), usage: { total: 620 } }
          }
        },
        now: () => now
      })
    let svc = build(),
      id = ''
    try {
      svc.saveSettings({ scopeType: 'group', conversationKey, patch: { enabled: true } })
      const original = svc.extractor.compilePlan.bind(svc.extractor)
      vi.spyOn(svc.extractor, 'compilePlan').mockImplementation(async (...args) => {
        const plan = await original(...args)
        plan.targetBatches = plan.targetBatches.flatMap((b) =>
          b.units.map((u) => ({ ...b, batchId: u.unitId, units: [u] }))
        )
        expect(plan.targetBatches).toHaveLength(n)
        return plan
      })
      const task = await svc.startBackgroundExtractTask({
        request: {
          conversationKey,
          subject: { type: 'member', senderId: 'wxid_m' },
          summarize: mode === 'summary',
          override: {
            strategy: 'full',
            taskBudget: {
              requestIntervalMs: 0,
              maxRetriesPerBatch: 1,
              maxAiCalls: mode === 'limit' ? 2 : mode === 'summary' || mode === 'retry' ? 1 : 10,
              maxTotalTokens: mode === 'tokens' ? 10 : null
            }
          }
        }
      })
      id = task.taskId
      const read = () => svc.getBackgroundTask(id)!
      if (mode === 'shutdown') {
        await waitUntil(() => calls === 1)
        const reserved = read().tokensUsed
        expect(reserved).toBeGreaterThan(0)
        svc.close()
        svc = build()
        release()
        expect(read()).toMatchObject({ status: 'interrupted', callsUsed: 1, tokensUsed: reserved })
        await svc.resumeBackgroundTask({ taskId: id })
        await waitUntil(() => read().status === 'completed')
        expect(read()).toMatchObject({
          processedBatches: 1,
          callsUsed: 2,
          tokensUsed: reserved + 620,
          diagnostics: { unknownCalls: 1, measuredTokens: 620, estimatedTokens: reserved }
        })
        return
      }
      await waitUntil(() => read().status === (mode === 'pause' ? 'paused' : 'budget_exhausted'))
      expect(calls).toBe(mode === 'tokens' ? 0 : mode === 'limit' || mode === 'pause' ? 2 : 1)
      if (mode === 'summary') expect(read().diagnostics.summaries).toHaveLength(1)
      const previousScans = scans
      svc.close()
      svc = build()
      await svc.resumeBackgroundTask({
        taskId: id,
        additionalAiCalls: mode === 'limit' ? 50 : mode === 'pause' ? 0 : 1,
        additionalTokens: mode === 'tokens' ? 5000 : 0
      })
      if (mode === 'limit') {
        await waitUntil(() => read().status === 'budget_exhausted')
        expect(read()).toMatchObject({
          callsUsed: 52,
          remainingMessages: 3,
          processedBatches: 52,
          totalBatches: 55
        })
        expect(calls).toBe(52)
        await svc.resumeBackgroundTask({ taskId: id, additionalAiCalls: 3 })
      }
      await waitUntil(() => read().status === 'completed')
      expect(scans).toBe(previousScans)
      expect(calls).toBe(n + Number(mode === 'summary' || mode === 'retry'))
      expect(read()).toMatchObject({
        callsUsed: calls,
        processedBatches: n,
        totalBatches: n,
        analyzedMessages: n,
        plannedMessages: n,
        remainingMessages: 0,
        tokensUsed: mode === 'retry' ? expect.any(Number) : 620 * calls
      })
      if (mode === 'retry') expect(read().diagnostics.unknownCalls).toBe(1)
      if (mode === 'pause') {
        const req = {
          conversationKey,
          subject: { type: 'member' as const, senderId: 'wxid_m' },
          override: { strategy: 'full' as const }
        }
        expect((await svc.extractor.compilePlan(req)).targetBatches).toHaveLength(0)
        messages[1] = makeMsg({
          id: '101',
          localId: 101,
          senderId: 'wxid_m',
          name: '张三',
          sentAtMs: now - 5 * 3600000,
          text: '我现在负责新版本的离线存储和索引开发。'
        })
        const changed = await svc.extractor.compilePlan(req)
        expect(changed.targetBatches.flatMap((b) => b.units)).toHaveLength(1)
      }
    } finally {
      svc.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
)

describe('成员话题授权', () => {
  const accountKey = 'wxid_account'
  const conversationKey = 'fixture-group'
  const senderId = 'wxid_member_a'
  const request = {
    conversationKey,
    subject: { type: 'group' as const },
    override: {
      strategy: 'full' as const,
      taskBudget: { requestIntervalMs: 0, maxRetriesPerBatch: 1 }
    }
  }
  const privateText = '成员甲讨论 BDSM 的群内用语。'
  const allowedText = '我正在研究人像摄影的布光。'
  const otherText = '成员乙分享了成人黑话的出处。'

  function fixture(
    db: string,
    prompts: string[],
    onCall?: () => void
  ): {
    service: GroupMemoryService
    restrict(): void
    states(): string[]
  } {
    const store = new GroupMemoryStore(db)
    const now = Date.now()
    const messages = [otherText, privateText, allowedText, '群里的成人话题讨论结束了。'].map(
      (text, i) =>
        makeMsg({
          id: 'msg-' + i,
          localId: i + 1,
          senderId: i ? senderId : 'wxid_member_b',
          name: i ? '张三' : '李四',
          sentAtMs: now - [900, 600, 590, 200][i] * 1000,
          text
        })
    )
    const service = new GroupMemoryService({
      store,
      identity: new GroupMemoryIdentityGuard({
        resolveCurrentAccount: () => ({ accountKey }),
        resolveConversationRoomId: () => 'fixture@chatroom',
        resolveConversationDisplayName: () => '产品测试群'
      }),
      reader: {
        getCurrentMembers: async () => [],
        getMemberStats: async () => null,
        async *iterateConversationPages() {
          yield { messages, failedStores: [] }
        },
        readMessagesInWindow: async () => messages
      },
      ai: {
        describeDestination: () => ({
          configured: true,
          isLocal: true,
          willSendExternal: false,
          providerName: 'mock',
          modelName: 'mock'
        }),
        async chat({ messages }) {
          prompts.push(messages[1].content)
          onCall?.()
          return { success: true, data: '{"items":[]}', usage: { total: 30 } }
        }
      },
      now: () => now
    })
    const restrict = (): void => {
      service.saveSettings({
        scopeType: 'member',
        conversationKey,
        senderId,
        patch: { atlas: { slang: false } }
      })
    }
    const states = (): string[] =>
      [
        ...store
          .listMessageProcessStates({ accountKey, conversationKey, targetSubject: '__group__' })
          .values()
      ]
        .filter((m) => m.senderId === senderId && m.status === 'analyzed')
        .map((m) => m.messageId)
    return { service, restrict, states }
  }

  it.each(['member', 'group', 'comprehensive'] as const)(
    '群允许、成员关闭，%s 预检及请求按发言人分别过滤',
    async (scopeMode) => {
      const prompts: string[] = []
      const { service, restrict } = fixture(':memory:', prompts)
      try {
        service.saveSettings({
          scopeType: 'group',
          conversationKey,
          patch: { enabled: true, atlas: { slang: true } }
        })
        const req = {
          ...request,
          scopeMode,
          subject: scopeMode === 'member' ? { type: 'member' as const, senderId } : request.subject,
          override: {
            ...request.override,
            comprehensiveConfig: { minMessageCount: 1, includeGroupMemory: true }
          }
        }
        const old = await service.extractor.compilePlan(req)
        expect(JSON.stringify(old.preflight.previewCandidates)).toContain(privateText)
        if (scopeMode !== 'comprehensive')
          expect((await service.preflightExtract(req)).fromCache).toBe(true)
        restrict()
        const fresh = await service.preflightExtract(req)
        expect(fresh.fromCache).toBe(false)
        expect(JSON.stringify(fresh.previewCandidates)).not.toContain(privateText)
        const result = await service.extractor.run(req, undefined, { precompiledPlan: old })
        expect(result.status).toBe('completed')
        expect(prompts.join('')).not.toContain(privateText)
        expect(prompts.join('')).not.toContain('成人话题讨论')
        expect(prompts.join('')).toContain(allowedText)
        if (scopeMode !== 'member') expect(prompts[0]).toContain(otherText)
        if (scopeMode === 'comprehensive') expect(prompts).toHaveLength(3)
      } finally {
        service.close()
      }
    }
  )

  it('公共提炼暂停后重启，重新检查合并单元中每条消息，保留可分析的部分', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gm-policy-'))
    const db = join(dir, 'gm.sqlite')
    const prompts: string[] = []
    let id = ''
    let h = fixture(db, prompts, () => h.service.pauseBackgroundTask(id))
    try {
      h.service.saveSettings({
        scopeType: 'group',
        conversationKey,
        patch: { enabled: true, atlas: { slang: true } }
      })
      const plan = await h.service.extractor.compilePlan(request)
      expect(plan.targetBatches[0].units).toHaveLength(3)
      plan.targetBatches = plan.targetBatches[0].units.map((u) => ({
        ...plan.targetBatches[0],
        batchId: u.unitId,
        units: [u]
      }))
      vi.spyOn(h.service.extractor, 'compilePlan').mockResolvedValue(plan)
      const preflight = await h.service.startOrAttachPreflightTask(request)
      id = preflight.taskId
      await h.service.startBackgroundExtractTask({ request, preflightTaskId: id })
      const read = (): GroupMemoryBackgroundTask => h.service.getBackgroundTask(id)!
      await waitUntil(() => read().status === 'paused')
      h.restrict()
      h.service.close()
      h = fixture(db, prompts)
      await h.service.resumeBackgroundTask({ taskId: id })
      await waitUntil(() => read().status === 'completed_empty')
      expect(prompts).toHaveLength(2)
      expect(prompts[1]).not.toContain(privateText)
      expect(prompts[1]).toContain(allowedText)
      expect(h.states()).toEqual(['msg-2'])
      expect(read()).toMatchObject({
        processedBatches: 2,
        totalBatches: 2,
        callsUsed: 2,
        analyzedMessages: 2,
        plannedMessages: 2,
        remainingMessages: 0,
        tokensUsed: 60
      })
    } finally {
      h.service.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('请求发出后变更授权时保留费用并暂停，用户恢复后只发送仍允许的消息', async () => {
    const prompts: string[] = []
    const h = fixture(':memory:', prompts, () => {
      if (prompts.length === 1) h.restrict()
    })
    try {
      h.service.saveSettings({
        scopeType: 'group',
        conversationKey,
        patch: { enabled: true, atlas: { slang: true } }
      })
      const { taskId } = await h.service.startBackgroundExtractTask({ request })
      const read = (): GroupMemoryBackgroundTask => h.service.getBackgroundTask(taskId)!
      await waitUntil(() => read().status === 'paused')
      expect(read()).toMatchObject({ callsUsed: 1, tokensUsed: 30, analyzedMessages: 0 })
      expect(h.states()).toEqual([])
      await h.service.resumeBackgroundTask({ taskId })
      await waitUntil(() => read().status === 'completed_empty')
      expect(read()).toMatchObject({ callsUsed: 2, tokensUsed: 60, analyzedMessages: 2 })
      expect(prompts[1]).not.toContain(privateText)
      expect(prompts[1]).toContain(allowedText)
      expect(h.states()).toEqual(['msg-2'])
    } finally {
      h.service.close()
    }
  })

  it('首个请求超时后撤回成员授权，自动重试不复用旧请求正文', async () => {
    const prompts: string[] = []
    const h = fixture(':memory:', prompts, () => {
      if (prompts.length === 1) {
        h.restrict()
        throw new Error('timeout')
      }
    })
    try {
      h.service.saveSettings({
        scopeType: 'group',
        conversationKey,
        patch: { enabled: true, atlas: { slang: true } }
      })
      const result = await h.service.extractor.run(request)
      expect(result.status).toBe('completed')
      expect(prompts).toHaveLength(2)
      expect(prompts[0]).toContain(privateText)
      expect(prompts[1]).not.toContain(privateText)
      expect(prompts[1]).toContain(allowedText)
      expect(h.states()).toEqual(['msg-2'])
    } finally {
      h.service.close()
    }
  })
})
