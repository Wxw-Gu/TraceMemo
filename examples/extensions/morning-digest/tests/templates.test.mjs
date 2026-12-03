import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { composeDigest, BUILTIN_TEMPLATES, VARIABLE_DOCS, DEFAULT_CUSTOM_HTML, DEFAULT_CUSTOM_CSS } = require('../lib/templates/index.js')
const { validateStaticHtml, findVariables } = require('../lib/templates/custom.js')
const { typeDistributionHtml } = require('../lib/templates/shared.js')
const { normalizeTemplate } = require('../lib/config.js')
const { renderDigestImages, MAX_HEIGHT } = require('../lib/renderer.js')

function sampleData(overrides = {}) {
  return {
    title: '',
    subtitle: '',
    groupName: '产品测试群',
    showGroupName: true,
    showMemberNames: true,
    dateLabel: '2026-12-01',
    rangeLabel: '12/01 08:00 至 12/02 08:00',
    generatedAtLabel: '2026/12/02 08:05',
    stats: {
      total: 120,
      textMessages: 100,
      selfMessages: 5,
      activeMembers: 12,
      byType: { text: 100, image: 15, voice: 5 },
      ranking: [{ name: '张三', count: 30 }, { name: '李四', count: 20 }],
      hourly: new Array(24).fill(0),
      peakHour: 9,
      links: [{ url: 'https://example.com/a', title: '看这个', senderName: '王五', isSelf: false, time: '09:00' }],
      noticeCandidates: [{ text: '明天 10 点开会', senderName: '张三', time: '09:10' }]
    },
    mediaStats: { images: { total: 2, skipped: 0, attempted: 2, succeeded: 1, failed: 1 }, voices: { total: 1, skipped: 0, attempted: 1, transcribed: 1, pending: 0, failed: 0 } },
    annotations: new Map([['r1', { kind: 'image', text: '[图片文字] 公告', status: 'ok' }]]),
    analysis: {
      headline: '今日要闻',
      summary: '总结',
      conclusion: '结论',
      hotTopics: [{ title: '发布', detail: '细节' }],
      notices: [],
      links: [{ url: 'https://example.com/a', title: '看这个' }],
      todos: [{ task: '交稿', owner: '李四' }],
      mediaSummary: '图片是公告'
    },
    analysisNote: '',
    modules: {},
    coverage: { totalMessages: 120, textProcessed: 100, processed: 102, mediaAttempted: 3, mediaSucceeded: 2, mediaFailed: 1, mediaSkipped: 0, voicePending: 0, truncated: false, truncatedReason: '' },
    footerNote: '',
    ...overrides
  }
}

test('三套内置模板都能组装出无脚本、无外链的 HTML，并包含统计数字', () => {
  for (const template of BUILTIN_TEMPLATES) {
    const plan = composeDigest(normalizeTemplate({ id: template.id }), sampleData())
    const html = plan.renderPart(0, plan.sectionCount, '')
    assert.equal(plan.templateId, template.id)
    assert.ok(html.includes('120'))
    assert.ok(html.includes('12'))
    assert.ok(html.includes('https://example.com/a'))
    assert.ok(!/<script|onclick=|<iframe/i.test(html))
    assert.ok(html.includes('数据处理情况'))
    assert.ok(html.includes('媒体识别失败'))
  }
})

test('所有动态内容经转义，不可信文本不能注入标记', () => {
  const plan = composeDigest(normalizeTemplate({ id: 'business' }), sampleData({
    analysis: { headline: '<img src=x onerror=alert(1)>', summary: '</p><script>alert(2)</script>', hotTopics: [{ title: '<b>x</b>', detail: '"q"' }], links: [{ url: 'https://example.com/"><b>' }], notices: [], todos: [] }
  }))
  const html = plan.renderPart(0, plan.sectionCount, '')
  assert.ok(!/<img src=x|<script>alert|<b>x<\/b>/.test(html))
  assert.ok(html.includes('&lt;img'))
})

test('模块开关决定哪些区块进入输出，coverage 始终输出', () => {
  const plan = composeDigest(normalizeTemplate({ id: 'news' }), sampleData({ modules: { hotTopics: false, overview: false, activeMembers: false } }))
  const html = plan.renderPart(0, plan.sectionCount, '')
  assert.ok(!html.includes('今日热点话题'))
  assert.ok(!html.includes('活跃成员排行榜'))
  assert.ok(html.includes('数据处理情况'))
})

test('关闭成员名称时排行榜与链接来源匿名化', () => {
  const plan = composeDigest(normalizeTemplate({ id: 'tech' }), sampleData({ showMemberNames: false }))
  const html = plan.renderPart(0, plan.sectionCount, '')
  assert.ok(!html.includes('张三') || !html.includes('王五'))
  assert.ok(html.includes('成员 1'))
})

test('AI 不可用时通知与链接改由规则识别并明确标注', () => {
  const plan = composeDigest(normalizeTemplate({ id: 'business' }), sampleData({ analysis: null, analysisNote: 'AI 分析不可用' }))
  const html = plan.renderPart(0, plan.sectionCount, '')
  assert.ok(html.includes('规则识别'))
  assert.ok(html.includes('明天 10 点开会'))
  assert.ok(html.includes('AI 分析不可用'))
  assert.ok(html.includes('120 条消息速览'))
})

test('自定义模板：变量替换、未知变量告警、非法模板回退', () => {
  const plan = composeDigest(normalizeTemplate({ id: 'custom', customHtml: '<main>{{title}}<h1>{{headline}}</h1>{{hotTopicsHtml}}{{unknownVar}}{{linksHtml}}</main>' }), sampleData())
  assert.equal(plan.sectionCount, 2)
  assert.deepEqual(plan.warnings, ['unknownVar'])
  const part1 = plan.renderPart(0, 1, '')
  const part2 = plan.renderPart(1, 2, '')
  assert.ok(part1.includes('发布') && !part1.includes('https://example.com/a'))
  assert.ok(part2.includes('https://example.com/a') && !part2.includes('细节'))
  assert.ok(findVariables(DEFAULT_CUSTOM_HTML).every((name) => VARIABLE_DOCS.some((doc) => doc.name === name)))

  const bad = composeDigest(normalizeTemplate({ id: 'custom', customHtml: '<div>{{headline}}<script>alert(1)</script></div>' }), sampleData())
  assert.equal(bad.fallback, true)
  assert.equal(bad.templateId, 'business')
  assert.ok(bad.warnings[0].includes('不允许 <script>'))

  const empty = composeDigest(normalizeTemplate({ id: 'custom', customHtml: '<div>没有任何区块</div>' }), sampleData())
  assert.equal(empty.fallback, true)

  const escaped = composeDigest(normalizeTemplate({ id: 'custom', customHtml: '<p>{{headline}}</p>' }), sampleData({ analysis: { headline: '<script>x</script>' } }))
  assert.ok(!escaped.renderPart(0, 1, '').includes('<script>x'))
})

test('validateStaticHtml 拦截内联事件、外链与 url()，默认模板通过', () => {
  assert.equal(validateStaticHtml(DEFAULT_CUSTOM_HTML, DEFAULT_CUSTOM_CSS).ok, true)
  for (const bad of ['<div onclick="x()">a</div>', '<img src="https://evil.example/a.png">', '<style>@import url(x)</style>', '<a href="javascript:void(0)">x</a>', '<iframe src="x"></iframe>', '<meta http-equiv="refresh" content="1">']) {
    assert.equal(validateStaticHtml(bad, '').ok, false, bad)
  }
})

function renderTm(heightFor, calls) {
  return {
    render: {
      async htmlToImage(request) {
        calls.push(request)
        const html = request.html
        const height = heightFor(html)
        return {
          path: `/tmp/rendered/${request.fileName}`,
          previewUrl: `tm-extension://x/_data/rendered/${request.fileName}`,
          width: request.width,
          height: Math.min(height, MAX_HEIGHT),
          pixelWidth: request.width * 2,
          pixelHeight: Math.min(height, MAX_HEIGHT) * 2,
          deviceScaleFactor: 2,
          bytes: 1000,
          sha256: 'abc'
        }
      }
    }
  }
}

test('整份不触顶时只渲染一张，不分段', async () => {
  const calls = []
  const plan = composeDigest(normalizeTemplate({ id: 'business' }), sampleData())
  const result = await renderDigestImages(renderTm(() => 3000, calls), { plan, width: 480, stem: 'job1' })
  assert.equal(result.parts.length, 1)
  assert.equal(result.split, false)
  assert.equal(calls.length, 1)
})

test('触顶时二分区块直到每段都在上限内，并带「第 k/n 部分」标记', async () => {
  const calls = []
  const plan = composeDigest(normalizeTemplate({ id: 'business' }), sampleData())
  const sectionCount = plan.sectionCount
  const heightFor = (html) => 16_000 * 1.5 * ((html.match(/md-section/g) || []).length / sectionCount)
  const result = await renderDigestImages(renderTm(heightFor, calls), { plan, width: 480, stem: 'job2' })
  assert.equal(result.split, true)
  assert.ok(result.parts.length >= 2)
  assert.equal(result.unresolvedOverflow, false)
  for (const part of result.parts) assert.ok(part.height < MAX_HEIGHT)
  assert.ok(result.parts[0].label.includes('第 1/'))
  assert.ok(result.parts[result.parts.length - 1].label.includes(`第 ${result.parts.length}/`))
  assert.equal(result.parts.length, new Set(result.parts.map((part) => part.path)).size)
})

test('单个列表区块溢出时切小再渲染，而不是静默裁剪', async () => {
  const calls = []
  const topics = Array.from({ length: 40 }, (_, index) => ({ title: `话题 ${index}`, detail: '细节' }))
  const plan = composeDigest(normalizeTemplate({ id: 'news' }), sampleData({ analysis: { headline: 'h', summary: '', conclusion: '', hotTopics: topics, notices: [], links: [], todos: [], mediaSummary: '' } }))
  const heightFor = (html) => (html.match(/md-topic"/g) || []).length * 900
  const result = await renderDigestImages(renderTm(heightFor, calls), { plan, width: 480, stem: 'job3' })
  assert.equal(result.unresolvedOverflow, false)
  for (const part of result.parts) assert.ok(part.height < MAX_HEIGHT)
  const labeled = calls.filter((call) => /第 \d+\/\d+ 部分/.test(call.html))
  assert.equal(labeled.length, result.parts.length)
  for (const call of labeled) assert.ok((call.html.match(/md-topic"/g) || []).length <= 17)
  const union = new Set(labeled.flatMap((call) => call.html.match(/话题 \d+/g) || []))
  assert.equal(union.size, 40)
})

test('消息类型分布使用中文名称，不暴露宿主内部 type 标识', () => {
  const html = typeDistributionHtml({ text: 100, sticker: 9, image: 5, system: 2, unknownThing: 1 }).join('')
  for (const label of ['文字', '表情', '图片', '系统']) assert.ok(html.includes(label), `缺少中文标签 ${label}`)
  assert.ok(!/>text</.test(html))
  assert.ok(!/>sticker</.test(html))
  assert.ok(!html.includes('</span>,'), '类型行之间不应出现数组默认逗号')
  assert.ok(html.includes('unknownThing'), '未知类型保留原始标识便于排查')
})
