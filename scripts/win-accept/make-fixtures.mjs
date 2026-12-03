#!/usr/bin/env node
/**
 * 生成 DPI / 长图 / 中英混排渲染 fixtures。
 *
 * daily-report.html 来自仓库自带的官方日报模板（resources/mobile_daily_report.html），
 * 只把占位符替换成固定样例数据——目的是回归「版式 + 渲染管线」，
 * 不涉及数据库与真实群聊内容。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
const outDir = path.join(here, 'fixtures')
fs.mkdirSync(outDir, { recursive: true })

const iconBase64 = fs.readFileSync(path.join(root, 'resources/icon.png')).toString('base64')

// 1) 官方日报：填占位符
const template = fs.readFileSync(path.join(root, 'resources/mobile_daily_report.html'), 'utf8')

const card = (title, body) => `
<div class="card">
  <div class="card-title">${title}</div>
  <div class="card-body">${body}</div>
</div>`

const timeline = Array.from({ length: 12 }, (_, index) => {
  const hour = String(9 + Math.floor(index / 2)).padStart(2, '0')
  const minute = index % 2 === 0 ? '05' : '41'
  return `<div class="timeline-item"><span class="timeline-time">${hour}:${minute}</span><span class="timeline-text">Windows 验收样例消息 ${index + 1}：中文排版、Emoji 🚀✅、长链接换行 https://example.com/a/very/long/path/that/should/wrap</span></div>`
}).join('')

const replacements = {
  REPORT_TITLE: '群聊日报 · Windows 验收样例',
  GROUP_NAME: 'TraceMemo Windows 验收群',
  DATE_RANGE: '2026-11-30 00:00 ~ 2026-12-01 23:59',
  GENERATED_AT: '2026-12-02 09:50',
  HERO_HEADLINE: '昨日共 128 条消息，活跃 17 人，讨论集中在扩展中心与媒体能力',
  ACTIVE_USERS: '17',
  CONCLUSION_COUNT: '6',
  FOOTER_NOTE: '本报告由 TraceMemo 生成 · 仅用于本地验收',
  HERO_AVATARS: `<img alt="头像" src="data:image/png;base64,${iconBase64}" />`,
  BADGE_CARDS: card('活跃之星', '小岩 · 42 条消息') + card('话题之王', '阿澈 · 3 个话题'),
  CHAIN_CARDS: card('扩展中心联调', '从安装到通知角标全链路走查') + card('媒体解密', '图片/语音/视频三类样本'),
  ACTIVITY_TIMELINE: timeline,
  CLOUD_TAGS: '<span class="tag">扩展中心</span><span class="tag">Windows 兼容</span><span class="tag">媒体解密</span>'
}

let daily = template
for (const [key, value] of Object.entries(replacements)) {
  daily = daily.split(`{{${key}}}`).join(value)
}
// 其余占位符（空态文案、备注、空态 class）一律置空，保持版式不塌
daily = daily.replace(/\{\{[A-Z0-9_]+\}\}/g, '')
fs.writeFileSync(path.join(outDir, 'daily-report.html'), daily, 'utf8')

// 2) 超长图片：250 条等宽卡片，目标高度 > 9000px
const longRows = Array.from({ length: 250 }, (_, index) => {
  const n = index + 1
  return `<div style="display:flex;gap:10px;padding:10px 0;border-bottom:1px solid #e5e7eb;">
  <div style="width:36px;height:36px;border-radius:50%;background:#2563eb;color:#fff;display:flex;align-items:center;justify-content:center;flex:none;">${n % 99}</div>
  <div style="flex:1;min-width:0;">
    <div style="font-weight:600;">消息 #${n}</div>
    <div style="color:#52606d;line-height:1.5;">中超长图完整性验证明细行 ${n}，用于确认捕获高度没有被裁切，底部标记必须在图片最下方可见。</div>
  </div>
</div>`
}).join('')

const longHtml = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>超长图</title>
<style>
  html,body{margin:0;padding:0;background:#f3f5f7;font-family:'Microsoft YaHei','PingFang SC',sans-serif;color:#1f2933}
  .wrap{width:430px;margin:0 auto;padding:16px;background:#fff}
  .end{text-align:center;padding:24px 0;font-weight:700;color:#b91c1c}
</style></head>
<body><div class="wrap">
<div style="font-size:20px;font-weight:700;padding-bottom:12px;">超长图片完整性用例（250 行）</div>
${longRows}
<div class="end" id="end-marker">END-OF-LONG-IMAGE</div>
</div></body></html>`
fs.writeFileSync(path.join(outDir, 'long-image.html'), longHtml, 'utf8')

// 3) 中文 / Emoji / 图片排版
const i18nHtml = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>中文与 Emoji</title>
<style>
  html,body{margin:0;padding:0;background:#f3f5f7;color:#111827;
    font-family:'Microsoft YaHei','PingFang SC','Noto Sans CJK SC',sans-serif}
  .wrap{width:430px;margin:0 auto;padding:18px;background:#fff}
  h1{font-size:20px;margin:0 0 12px}
  .row{display:flex;align-items:center;gap:10px;margin:12px 0}
  .row img{width:56px;height:56px;border-radius:12px;object-fit:cover;flex:none}
  .ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
  .p{line-height:1.7;font-size:14px}
  .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:12px}
  .grid img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px}
  .mix{font-size:15px}
</style></head>
<body><div class="wrap">
  <h1>中文排版验收 · 迹忆 TraceMemo</h1>
  <div class="p">标点：「引号」（括号）《书名号》、逗号，句号。数字混排：版本 2.7.0，共 1,234 条消息。</div>
  <div class="mix">Emoji 行：😀 😂 🚀 ✅ ❤️ 👨‍👩‍👧‍👦 🏳️‍🌈 🇨🇳</div>
  <div class="row"><img alt="图标" src="data:image/png;base64,${iconBase64}" />
    <div style="flex:1;min-width:0"><div style="font-weight:600">图片 + 文本同行</div>
    <div class="ellipsis" style="color:#6b7280">这是一段必须被省略号截断的超长中文文本，用来确认 flex 布局与 CJK 断行没有把容器撑破</div></div>
  </div>
  <div class="grid">
    <img alt="a" src="data:image/png;base64,${iconBase64}" />
    <img alt="b" src="data:image/png;base64,${iconBase64}" />
    <img alt="c" src="data:image/png;base64,${iconBase64}" />
  </div>
  <div class="p" style="margin-top:12px">长段落换行测试：TraceMemo 是本地优先的微信知识与分析工作台，中文长段落在窄屏下应当自然换行，不出现横向滚动条，也不要把标点推到行首之外。</div>
</div></body></html>`
fs.writeFileSync(path.join(outDir, 'i18n.html'), i18nHtml, 'utf8')

// 4) 恶意 HTML：外链 + 本地文件 + 脚本，用于验证拦截
const evilHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>恶意渲染用例</title></head><body>
<div id="marker">MALICIOUS-FIXTURE</div>
<img id="net" src="https://example.com/tracker.png" alt="net" />
<img id="local" src="file:///C:/Windows/win.ini" alt="local" />
<script>document.title = 'script-ran'</script>
<iframe src="https://example.com" ></iframe>
</body></html>`
fs.writeFileSync(path.join(outDir, 'malicious.html'), evilHtml, 'utf8')

console.log('fixtures written to', outDir)
