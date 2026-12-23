import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../../src/shared/types'
import {
  createDefaultReportGenerationConfig,
  validateReportDocumentV2,
  type ReportEngineProgressEvent
} from '../../src/shared/report-v2'
import { ReportConfigStore } from '../../src/main/services/report-config-store'
import { ReportGenerationEngine } from '../../src/main/services/report-generation-engine'

const sampleContact = {
  md5: 'fixture-group-md5',
  m_nsUsrName: 'fixture-group@chatroom',
  m_nsNickName: '产品测试群',
  type: 'group' as const
}

const makeSampleMessages = (): Message[] => [
  {
    id: 'm1',
    from: 'user',
    type: '普通文本',
    datetime: '2026-12-18 10:00:00',
    content: '今天完成查询索引压测，延迟明显下降。',
    isSender: false,
    name: '张三',
    senderId: 'wxid_zhangsan',
    sessionId: 'fixture-group@chatroom',
    localId: 1,
    createTime: 1766023200
  },
  {
    id: 'm2',
    from: 'user',
    type: '图片',
    datetime: '2026-12-18 10:02:00',
    content: '[图片]',
    isSender: false,
    name: '张三',
    senderId: 'wxid_zhangsan',
    sessionId: 'fixture-group@chatroom',
    localId: 2,
    createTime: 1766023320,
    contentData: { type: 'image', md5: 'a'.repeat(32), datName: 'chart.dat' }
  },
  {
    id: 'm3',
    from: 'user',
    type: '普通文本',
    datetime: '2026-12-18 10:03:00',
    content: '这个压测图太清楚了，建议今天确认合入计划。',
    isSender: false,
    name: '李四',
    senderId: 'wxid_lisi',
    sessionId: 'fixture-group@chatroom',
    localId: 3,
    createTime: 1766023380
  },
  {
    id: 'm4',
    from: 'user',
    type: '普通文本',
    datetime: '2026-12-18 10:04:00',
    content: '同意，王五负责周五 18:00 前补齐双端回归测试。',
    isSender: false,
    name: '王五',
    senderId: 'wxid_wangwu',
    sessionId: 'fixture-group@chatroom',
    localId: 4,
    createTime: 1766023440
  },
  {
    id: 'm5',
    from: 'user',
    type: '语音',
    datetime: '2026-12-18 10:10:00',
    content: '[语音]',
    isSender: false,
    name: '李四',
    senderId: 'wxid_lisi',
    sessionId: 'fixture-group@chatroom',
    localId: 5,
    createTime: 1766023800,
    contentData: { type: 'voice', duration: 15 }
  },
  {
    id: 'm6',
    from: 'user',
    type: '语音',
    datetime: '2026-12-18 10:12:00',
    content: '[语音]',
    isSender: false,
    name: '王五',
    senderId: 'wxid_wangwu',
    sessionId: 'fixture-group@chatroom',
    localId: 6,
    createTime: 1766023920,
    contentData: { type: 'voice', duration: 18 }
  }
]

describe('ReportGenerationEngine unified pipeline', () => {
  let tempDir: string
  let configStore: ReportConfigStore

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'tracememo-engine-'))
    configStore = new ReportConfigStore({ storageDir: tempDir })
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('runs V1 and V2 across trigger sources with voice/image cache reuse and telemetry', async () => {
    const voiceRecognize = vi.fn(async () => ({ success: true, transcript: '离线新转写内容' }))
    const imageAnalyze = vi.fn(async () => ({
      success: true,
      fromCache: false,
      insight: {
        id: 'ins-1',
        messageId: 'm2',
        imageHash: 'a'.repeat(32),
        description: '性能压测对比折线图',
        ocrText: '延迟下降 80%',
        tags: ['压测'],
        category: 'chart' as const,
        importance: 'high' as const,
        provider: 'p1',
        model: 'vision-1',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        sender: '张三',
        sentAt: 1766023320000,
        sessionId: 'fixture-group@chatroom'
      }
    }))

    const aiChat = vi.fn(async (messages: Array<{ role: string; content: string }>) => {
      const sys = messages[0].content
      if (sys.includes('ReportDocument V2')) {
        return {
          success: true,
          usage: { input: 620, output: 310, total: 930 },
          data: JSON.stringify({
            header: { title: '产品测试群情报', summary: '完成压测并明确回归安排。' },
            blocks: [
              {
                id: 'blk_1',
                type: 'tech_intel',
                title: '技术情报',
                data: {
                  items: [
                    {
                      category: '性能',
                      title: '索引压测通过',
                      summary: '延迟下降明显',
                      sender: '张三',
                      sourceMessageIds: ['m1']
                    }
                  ]
                }
              },
              {
                id: 'blk_2',
                type: 'photo_stories',
                title: '关键截图',
                data: {
                  items: [
                    {
                      imageRef: 'img_1',
                      sender: '张三',
                      time: '10:02',
                      caption: '性能压测对比折线图',
                      ocrExcerpt: '延迟下降 80%'
                    }
                  ]
                }
              }
            ]
          })
        }
      }
      return {
        success: true,
        usage: { input: 500, output: 240, total: 740 },
        data: JSON.stringify({
          overview: '今日围绕性能压测讨论。',
          topics: [
            {
              title: '查询索引压测',
              timeRange: '10:00-10:15',
              heat: '高',
              participants: ['张三', '李四', '王五'],
              summary: '延迟显著下降并安排周五回归。',
              keywords: ['压测']
            }
          ],
          resources: [],
          importantMessages: [],
          quotes: [],
          qa: [],
          todos: [{ task: '补齐双端回归测试', owner: '王五', deadline: '周五 18:00' }],
          unresolved: [],
          storylines: [],
          reversals: [],
          participantChains: [],
          keywords: ['压测']
        })
      }
    })

    let imageCached = false
    const engine = new ReportGenerationEngine({
      resolveContact: () => sampleContact,
      loadMessages: async () => makeSampleMessages(),
      getGroupSnapshot: () => null,
      configStore,
      exportReport: async () => ({
        success: true,
        htmlPath: join(tempDir, 'out.html'),
        pngPath: join(tempDir, 'out.png'),
        imageDataUrl: 'data:image/png;base64,ZmFrZQ=='
      }),
      aiProvider: {
        getRuntimeConfig: () => ({
          providerId: 'p1',
          model: 'test-chat',
          modelName: 'Test Chat',
          configured: true
        }),
        getVisionRuntimeConfig: () => ({
          providerId: 'p1',
          model: 'test-vision',
          modelName: 'Test Vision',
          configured: true
        }),
        chat: aiChat
      },
      voiceAdapter: () => ({
        getModelStatus: async () => ({ state: 'ready', modelDir: tempDir }) as never,
        getTranscriptSnapshot: (ref) =>
          ref.localId === 5
            ? { state: 'transcribed', transcript: '来自语音缓存的结论' }
            : { state: 'pending' },
        recognize: voiceRecognize
      }),
      imageInsightAdapter: () => ({
        listTopHotImages: async (_q, inputs) =>
          inputs.slice(0, 1).map((item) => ({
            messageId: item.messageId,
            imageHash: 'a'.repeat(32),
            md5: item.md5,
            datName: item.datName,
            sessionId: item.sessionId,
            sender: item.sender,
            sentAt: item.sentAt,
            heatScore: 10,
            ...(imageCached
              ? {
                  insight: {
                    id: 'ins-1',
                    messageId: item.messageId,
                    imageHash: 'a'.repeat(32),
                    description: '缓存命中的压测图',
                    tags: ['压测'],
                    category: 'chart' as const,
                    importance: 'high' as const,
                    provider: 'p1',
                    model: 'vision-1',
                    createdAt: Date.now(),
                    updatedAt: Date.now(),
                    sender: item.sender,
                    sentAt: item.sentAt,
                    sessionId: item.sessionId
                  }
                }
              : {})
          })),
        analyze: async () => {
          imageCached = true
          return imageAnalyze()
        }
      }),
      imageDecryptAdapter: () => ({
        findImageFile: () => join(tempDir, 'fake.png'),
        decryptImageToBase64: () => 'data:image/png;base64,ZmFrZQ=='
      })
    })

    const progressEvents: ReportEngineProgressEvent[] = []
    const v1Result = await engine.generate(
      { triggerSource: 'scheduled', group: '产品测试群', protocolVersion: 1 },
      { onProgress: (ev) => progressEvents.push(ev) }
    )
    expect(v1Result.success).toBe(true)
    expect(v1Result.protocolVersion).toBe(1)
    expect(v1Result.reportSnapshot?.topics).toHaveLength(1)
    expect(v1Result.telemetry.media.voiceCacheHits).toBe(1)
    expect(v1Result.telemetry.media.voiceTranscribed).toBe(1)
    expect(v1Result.telemetry.media.imageAnalyzed).toBe(1)
    expect(progressEvents.some((e) => e.stage === 'completed')).toBe(true)

    const v2Result = await engine.generate({
      triggerSource: 'manual',
      group: '产品测试群',
      protocolVersion: 2,
      config: { ...createDefaultReportGenerationConfig('tech_intel'), density: 'deep' }
    })
    expect(v2Result.success).toBe(true)
    expect(v2Result.documentV2).toBeDefined()
    expect(validateReportDocumentV2(v2Result.documentV2!)).toEqual({ valid: true, errors: [] })
    expect(v2Result.telemetry.media.imageCacheHits).toBe(1)
    expect(imageAnalyze).toHaveBeenCalledTimes(1)
    expect(v2Result.telemetry.modelCallCount).toBe(1)
  })

  it('handles cancellation, timeout, concurrency limit, no-messages, model failure and long-chat segmentation', async () => {
    const emptyEngine = new ReportGenerationEngine({
      resolveContact: () => sampleContact,
      loadMessages: async () => [],
      configStore
    })
    const noMsg = await emptyEngine.generate({ triggerSource: 'agent', group: '产品测试群' })
    expect(noMsg.success).toBe(false)
    expect(noMsg.errorCode).toBe('NO_MESSAGES')

    let releaseSlow!: () => void
    const slowEngine = new ReportGenerationEngine({
      resolveContact: () => sampleContact,
      loadMessages: async () => makeSampleMessages(),
      getGroupSnapshot: () => null,
      configStore,
      aiProvider: {
        getRuntimeConfig: () => ({ model: 'slow', modelName: 'Slow', configured: true }),
        chat: async (_msgs, _opts, signal) =>
          new Promise((resolve, reject) => {
            signal?.addEventListener('abort', () => {
              const err = new Error('aborted')
              err.name = 'AbortError'
              reject(err)
            })
            releaseSlow = () => resolve({ success: false, error: 'upstream error' })
          })
      }
    })

    const run1 = slowEngine.generate({
      runId: 'run-slow-1',
      triggerSource: 'manual',
      group: '产品测试群',
      protocolVersion: 2,
      mediaAnalysis: { enableVoiceTranscription: false, enableImageUnderstanding: false },
      skipExport: true
    })
    await new Promise((r) => setTimeout(r, 20))
    const concurrentSameGroup = await slowEngine.generate({
      triggerSource: 'automation',
      group: '产品测试群',
      protocolVersion: 2,
      skipExport: true
    })
    expect(concurrentSameGroup.success).toBe(false)
    expect(concurrentSameGroup.errorCode).toBe('CONCURRENCY_LIMITED')

    expect(slowEngine.cancel('run-slow-1')).toBe(true)
    const cancelledRes = await run1
    expect(cancelledRes.success).toBe(false)
    expect(cancelledRes.errorCode).toBe('CANCELLED')
    void releaseSlow

    const timeoutRes = await slowEngine.generate({
      triggerSource: 'scheduled',
      group: '产品测试群',
      protocolVersion: 2,
      timeoutSeconds: 1,
      mediaAnalysis: { enableVoiceTranscription: false, enableImageUnderstanding: false },
      skipExport: true
    })
    expect(timeoutRes.success).toBe(false)
    expect(timeoutRes.errorCode).toBe('TIMEOUT')

    const longMessages: Message[] = Array.from({ length: 420 }, (_, i) => ({
      id: `lm_${i}`,
      from: 'user',
      type: '普通文本',
      datetime: `2026-12-18 10:${String(i % 60).padStart(2, '0')}:00`,
      content:
        `围绕模块 ${i % 5} 的性能参数、架构边界、风险回归和交付计划展开详细讨论记录。`.repeat(2),
      isSender: false,
      name: i % 2 === 0 ? '张三' : '李四',
      senderId: i % 2 === 0 ? 'wxid_zhangsan' : 'wxid_lisi',
      sessionId: 'fixture-group@chatroom',
      localId: i + 1,
      createTime: 1766023200 + i * 10
    }))

    const segChat = vi.fn(async (msgs: Array<{ role: string; content: string }>) => {
      if (msgs[0].content.includes('分段提炼助手')) {
        return {
          success: true,
          usage: { input: 300, output: 120, total: 420 },
          data: '- [lm_1] 张三确认压测结果'
        }
      }
      return {
        success: true,
        usage: { input: 450, output: 200, total: 650 },
        data: JSON.stringify({
          header: { title: '长群分段日报', summary: '汇总多时段核心进展。' },
          blocks: [
            {
              id: 'b1',
              type: 'headline_news',
              title: '头条',
              data: { items: [{ id: 'h1', title: '压测达成', lead: '多时段讨论汇总完成。' }] }
            }
          ]
        })
      }
    })

    const segEngine = new ReportGenerationEngine({
      resolveContact: () => sampleContact,
      loadMessages: async () => longMessages,
      getGroupSnapshot: () => null,
      configStore,
      aiProvider: {
        getRuntimeConfig: () => ({ model: 'seg-model', modelName: 'Seg', configured: true }),
        chat: segChat
      }
    })
    const segRes = await segEngine.generate({
      triggerSource: 'agent',
      group: '产品测试群',
      protocolVersion: 2,
      config: { strategyId: 'morning_news', density: 'concise' },
      mediaAnalysis: { enableVoiceTranscription: false, enableImageUnderstanding: false },
      skipExport: true
    })
    expect(segRes.success).toBe(true)
    expect(segRes.telemetry.segmentedAnalysis).toBe(true)
    expect(segRes.telemetry.segmentCount).toBeGreaterThan(1)
    expect(segRes.telemetry.modelCallCount).toBe(segRes.telemetry.segmentCount + 1)
    expect(validateReportDocumentV2(segRes.documentV2!)).toEqual({ valid: true, errors: [] })
  })
})
