import {
  REPORT_V2_THEMES,
  type ReportBlock,
  type ReportDocumentV2,
  type ReportEvidenceImage,
  type ReportV2ThemeDefinition,
  type ReportV2ThemeId,
  type SafeRichTextNode
} from './document'
import { sanitizeSafeHttpUrl } from './block-registry'

const TRACEMEMO_REPO_URL = 'https://github.com/Wxw-Gu/TraceMemo'
const TRACEMEMO_REPO_LABEL = 'github.com/Wxw-Gu/TraceMemo'

const TRACEMEMO_LOGO_SVG = `<svg viewBox="0 0 28 28" width="24" height="24" aria-hidden="true" focusable="false">
  <rect x="2" y="2" width="24" height="24" rx="7" fill="currentColor" opacity="0.14"/>
  <path d="M8 9.5h12M14 9.5v9.5M9.5 15.5l4.5 3.5 4.5-3.5" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`

const escapeHtml = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

const hashName = (name: string): number => {
  let hash = 0
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return hash
}

const buildFallbackAvatarDataUrl = (name: string): string => {
  const hue = hashName(name) % 360
  const initial = escapeHtml(Array.from(name.trim())[0] || '?')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72"><rect width="72" height="72" rx="16" fill="hsl(${hue} 45% 84%)"/><text x="36" y="45" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,PingFang SC,sans-serif" font-size="30" font-weight="600" fill="hsl(${hue} 38% 28%)">${initial}</text></svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

const isSafeAvatarSrc = (src?: string): boolean => {
  if (!src) return false
  return (
    /^data:image\/(png|jpeg|jpg|webp|gif|bmp|svg\+xml);/i.test(src) || /^https?:\/\//i.test(src)
  )
}

const resolveAvatarSrc = (name: string, avatars: Record<string, string | undefined>): string => {
  const trimmed = name.trim()
  const direct = avatars[name] || avatars[trimmed]
  if (isSafeAvatarSrc(direct)) return direct!
  const lower = trimmed.toLowerCase()
  for (const [key, val] of Object.entries(avatars)) {
    if (key.trim().toLowerCase() === lower && isSafeAvatarSrc(val)) {
      return val!
    }
  }
  return buildFallbackAvatarDataUrl(trimmed || '?')
}

const renderAvatarImg = (
  name: string,
  avatars: Record<string, string | undefined>,
  sizeClass: 'sm' | 'md' | 'hero' = 'md'
): string => {
  const src = resolveAvatarSrc(name, avatars)
  return `<img class="tm-avatar tm-avatar-${sizeClass}" src="${escapeHtml(src)}" alt="${escapeHtml(name)}" />`
}

const heatBadgeClass = (heat: '高' | '中' | '低'): string => {
  if (heat === '高') return 'badge-high'
  if (heat === '中') return 'badge-mid'
  return 'badge-low'
}

const renderRichTextNode = (node: SafeRichTextNode): string => {
  switch (node.kind) {
    case 'paragraph':
      return `<p class="rt-p">${escapeHtml(node.text)}</p>`
    case 'bullets':
      return `<ul class="rt-ul">${node.items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`
    case 'quote':
      return `<blockquote class="rt-quote"><p>${escapeHtml(node.text)}</p>${
        node.attribution ? `<footer>— ${escapeHtml(node.attribution)}</footer>` : ''
      }</blockquote>`
    case 'callout':
      return `<div class="rt-callout tone-${escapeHtml(node.tone)}">${
        node.title ? `<strong>${escapeHtml(node.title)}</strong>` : ''
      }<p>${escapeHtml(node.text)}</p></div>`
  }
}

const renderImageThumb = (
  imageRef: string | undefined,
  images: Record<string, ReportEvidenceImage>,
  altText: string
): string => {
  if (!imageRef) return ''
  const img = images[imageRef]
  if (!img?.dataUrl) return ''
  if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(img.dataUrl)) return ''
  return `<div class="media-frame"><img src="${escapeHtml(img.dataUrl)}" alt="${escapeHtml(altText)}" loading="lazy"/></div>`
}

const renderDataChartsBlock = (
  block: Extract<ReportBlock, { type: 'data_charts' }>,
  doc: ReportDocumentV2
): string => {
  const avatars = doc.evidenceIndex.avatars || {}
  const parts: string[] = []
  if (block.data.commentary) {
    parts.push(`<p class="block-lead">${escapeHtml(block.data.commentary)}</p>`)
  }

  for (const kind of block.data.charts) {
    if (kind === 'top_speakers' && doc.facts.topSpeakers.length > 0) {
      const maxCount = Math.max(1, ...doc.facts.topSpeakers.map((s) => s.count))
      const rows = doc.facts.topSpeakers
        .slice(0, 6)
        .map((speaker, idx) => {
          const pct = Math.max(8, Math.round((speaker.count / maxCount) * 100))
          return `<div class="bar-row">
            <span class="bar-rank">${idx + 1}</span>
            <span class="bar-person">${renderAvatarImg(speaker.name, avatars, 'sm')}<span class="bar-label">${escapeHtml(speaker.name)}</span></span>
            <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
            <span class="bar-val">${speaker.count}</span>
          </div>`
        })
        .join('')
      parts.push(
        `<div class="chart-card"><h4>发言活跃榜</h4><div class="bar-list">${rows}</div></div>`
      )
    } else if (kind === 'hourly_activity' && doc.facts.hourlyActivity.length > 0) {
      const maxVal = Math.max(1, ...doc.facts.hourlyActivity.map((h) => h.count))
      const bars = doc.facts.hourlyActivity
        .map((item) => {
          const hPct = Math.max(6, Math.round((item.count / maxVal) * 100))
          return `<div class="hour-col" title="${item.hour}:00 (${item.count})">
            <div class="hour-bar-wrap"><div class="hour-bar" style="height:${hPct}%"></div></div>
            <span class="hour-label">${String(item.hour).padStart(2, '0')}</span>
          </div>`
        })
        .join('')
      parts.push(
        `<div class="chart-card"><h4>时段活跃分布</h4>${
          doc.facts.activeTimeline
            ? `<div class="chart-sub">${escapeHtml(doc.facts.activeTimeline)}</div>`
            : ''
        }<div class="hour-grid">${bars}</div></div>`
      )
    } else if (kind === 'voice_leaderboard' && doc.facts.voiceLeaderboard.length > 0) {
      const rows = doc.facts.voiceLeaderboard
        .slice(0, 5)
        .map(
          (item) =>
            `<div class="kv-line"><span class="bar-person">${renderAvatarImg(item.sender, avatars, 'sm')}<span>${escapeHtml(item.sender)}</span></span><strong>${item.count} 条 · ${item.durationSec}s</strong></div>`
        )
        .join('')
      parts.push(`<div class="chart-card"><h4>语音发言榜</h4>${rows}</div>`)
    }
  }
  return parts.join('')
}

const renderBlockBody = (block: ReportBlock, doc: ReportDocumentV2): string => {
  const images = doc.evidenceIndex.images || {}
  const avatars = doc.evidenceIndex.avatars || {}
  switch (block.type) {
    case 'headline_news':
      return `<div class="card-stack">${block.data.items
        .map(
          (item, idx) => `<article class="headline-item ${idx === 0 ? 'is-lead' : ''}">
            <div class="meta-row">
              <span class="idx-pill">0${idx + 1}</span>
              ${item.tag ? `<span class="chip">${escapeHtml(item.tag)}</span>` : ''}
              ${item.timeLabel ? `<span class="meta-muted">${escapeHtml(item.timeLabel)}</span>` : ''}
            </div>
            <h3>${escapeHtml(item.title)}</h3>
            <p>${escapeHtml(item.lead)}</p>
            ${item.impact ? `<div class="impact-line">影响：${escapeHtml(item.impact)}</div>` : ''}
            ${renderImageThumb(item.imageRef, images, item.title)}
          </article>`
        )
        .join('')}</div>`

    case 'event_timeline':
      return `<ol class="timeline-list">${block.data.events
        .map(
          (ev) => `<li class="timeline-item">
            <div class="timeline-dot"></div>
            <div class="timeline-time">${escapeHtml(ev.time)}</div>
            <div class="timeline-content">
              <h4>${escapeHtml(ev.title)}</h4>
              <p>${escapeHtml(ev.detail)}</p>
              ${
                ev.outcome
                  ? `<div class="timeline-outcome">结果：${escapeHtml(ev.outcome)}</div>`
                  : ''
              }
              ${
                ev.participants?.length
                  ? `<div class="actor-row">${ev.participants.map((p) => `<span class="actor-chip">${escapeHtml(p)}</span>`).join('')}</div>`
                  : ''
              }
            </div>
          </li>`
        )
        .join('')}</ol>`

    case 'topic_discussions':
      return `<div class="card-stack">${block.data.topics
        .map(
          (topic) => `<article class="topic-card">
            <div class="topic-head">
              <h3>${escapeHtml(topic.title)}</h3>
              <span class="heat-badge ${heatBadgeClass(topic.heat)}">热度 ${escapeHtml(topic.heat)}</span>
            </div>
            <div class="meta-row">
              ${topic.timeRange ? `<span class="meta-muted">${escapeHtml(topic.timeRange)}</span>` : ''}
            </div>
            <p class="topic-summary">${escapeHtml(topic.summary)}</p>
            ${
              topic.conclusions?.length
                ? `<div class="conclusion-box"><strong>核心结论</strong><ul>${topic.conclusions
                    .map((c) => `<li>${escapeHtml(c.text)}</li>`)
                    .join('')}</ul></div>`
                : ''
            }
            ${renderImageThumb(topic.imageRef, images, topic.title)}
            ${
              topic.participants.length
                ? `<div class="participant-row">${topic.participants
                    .slice(0, 6)
                    .map(
                      (name) =>
                        `<span class="person-chip">${renderAvatarImg(name, avatars, 'sm')}<span>${escapeHtml(name)}</span></span>`
                    )
                    .join('')}</div>`
                : ''
            }
            ${
              topic.keywords?.length
                ? `<div class="tag-row">${topic.keywords.map((kw) => `<span class="tag-pill">#${escapeHtml(kw)}</span>`).join('')}</div>`
                : ''
            }
          </article>`
        )
        .join('')}</div>`

    case 'viewpoint_comparison':
      return `<div class="card-stack">${block.data.comparisons
        .map(
          (cmp) => `<article class="compare-card">
            <div class="meta-row">
              <span class="chip">${cmp.kind === 'reversal' ? '观点反转' : cmp.kind === 'options' ? '方案选型' : '正反交锋'}</span>
              <h4>${escapeHtml(cmp.topic)}</h4>
            </div>
            <div class="sides-grid">${cmp.sides
              .map(
                (side) => `<div class="side-box">
                  <div class="side-title">${escapeHtml(side.label)}</div>
                  ${
                    side.speakers.length
                      ? `<div class="side-speakers">${escapeHtml(side.speakers.join('、'))}</div>`
                      : ''
                  }
                  <ul>${side.points.map((pt) => `<li>${escapeHtml(pt)}</li>`).join('')}</ul>
                </div>`
              )
              .join('')}</div>
            ${cmp.verdict ? `<div class="verdict-bar">结论：${escapeHtml(cmp.verdict)}</div>` : ''}
          </article>`
        )
        .join('')}</div>`

    case 'photo_stories':
      return `<div class="photo-grid">${block.data.items
        .map((item) => {
          const thumb = renderImageThumb(item.imageRef, images, item.caption)
          return `<figure class="photo-card">
            ${thumb || `<div class="media-placeholder">图片摘录 · ${escapeHtml(item.sender)}</div>`}
            <figcaption>
              <div class="meta-row"><strong>${escapeHtml(item.sender)}</strong><span class="meta-muted">${escapeHtml(item.time)}</span></div>
              <p>${escapeHtml(item.caption)}</p>
              ${item.ocrExcerpt ? `<div class="ocr-box">OCR：${escapeHtml(item.ocrExcerpt)}</div>` : ''}
              ${item.contextNote ? `<div class="meta-muted">${escapeHtml(item.contextNote)}</div>` : ''}
            </figcaption>
          </figure>`
        })
        .join('')}</div>`

    case 'important_messages':
      return `<div class="card-stack">${block.data.items
        .map(
          (item) => `<div class="notice-card notice-with-avatar">
            ${renderAvatarImg(item.sender, avatars, 'md')}
            <div class="notice-body">
              <div class="meta-row">
                <strong>${escapeHtml(item.sender)}</strong>
                <span class="meta-muted">${escapeHtml(item.time)}</span>
                ${item.reason ? `<span class="chip">${escapeHtml(item.reason)}</span>` : ''}
              </div>
              <p>${escapeHtml(item.content)}</p>
            </div>
          </div>`
        )
        .join('')}</div>`

    case 'tech_intel':
      return `<div class="card-stack">${block.data.items
        .map((item) => {
          const safeUrl = sanitizeSafeHttpUrl(item.url)
          return `<article class="intel-card">
            <div class="meta-row">
              <span class="chip chip-intel">${escapeHtml(item.category)}</span>
              ${item.sender ? `<span class="meta-muted">${escapeHtml(item.sender)}</span>` : ''}
            </div>
            <h4>${escapeHtml(item.title)}</h4>
            <p>${escapeHtml(item.summary)}</p>
            ${
              item.metricsOrParams
                ? `<div class="metric-mono">${escapeHtml(item.metricsOrParams)}</div>`
                : ''
            }
            ${
              safeUrl
                ? `<a class="safe-link" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(safeUrl)}</a>`
                : ''
            }
          </article>`
        })
        .join('')}</div>`

    case 'data_charts':
      return renderDataChartsBlock(block, doc)

    case 'resource_links':
      return `<div class="card-stack">${block.data.items
        .map((item) => {
          const safeUrl = sanitizeSafeHttpUrl(item.url)
          return `<div class="resource-card">
            <div class="meta-row">
              ${item.category ? `<span class="chip">${escapeHtml(item.category)}</span>` : ''}
              <strong>${escapeHtml(item.title)}</strong>
              ${item.sender ? `<span class="meta-muted">由 ${escapeHtml(item.sender)} 分享</span>` : ''}
            </div>
            <p>${escapeHtml(item.description)}</p>
            ${
              safeUrl
                ? `<a class="safe-link" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(safeUrl)}</a>`
                : ''
            }
          </div>`
        })
        .join('')}</div>`

    case 'action_items': {
      const todosHtml = block.data.todos.length
        ? `<div class="action-group"><h4>明确待办</h4><ul>${block.data.todos
            .map(
              (todo) => `<li class="todo-row">
                <span class="todo-box"></span>
                <div>
                  <div class="todo-task">${escapeHtml(todo.task)}</div>
                  <div class="meta-row">
                    ${todo.owner ? `<span class="chip">负责人：${escapeHtml(todo.owner)}</span>` : ''}
                    ${todo.deadline ? `<span class="chip chip-warn">截止：${escapeHtml(todo.deadline)}</span>` : ''}
                    ${todo.note ? `<span class="meta-muted">${escapeHtml(todo.note)}</span>` : ''}
                  </div>
                </div>
              </li>`
            )
            .join('')}</ul></div>`
        : ''
      const unresolvedHtml = block.data.unresolved.length
        ? `<div class="action-group"><h4>待跟进事项</h4><ul>${block.data.unresolved
            .map(
              (u) => `<li class="unresolved-row">
                <div class="unresolved-head">
                  <span class="chip chip-warn">${escapeHtml(u.status)}</span>
                  <div class="todo-task">${escapeHtml(u.question)}</div>
                </div>
                <div class="unresolved-meta">
                  <span>${escapeHtml(u.note)}</span>
                  ${u.owner ? `<span class="unresolved-owner">跟进：${escapeHtml(u.owner)}</span>` : ''}
                </div>
              </li>`
            )
            .join('')}</ul></div>`
        : ''
      return `${todosHtml}${unresolvedHtml}`
    }

    case 'qa_pairs':
      return `<div class="card-stack">${block.data.items
        .map(
          (qa) => `<div class="qa-card">
            <div class="qa-q"><span class="qa-tag q">Q</span><strong>${escapeHtml(qa.question)}</strong></div>
            <div class="qa-a"><span class="qa-tag a">A</span><p>${escapeHtml(qa.answer)}</p></div>
            ${qa.answerer ? `<div class="meta-muted">解答：${escapeHtml(qa.answerer)}</div>` : ''}
          </div>`
        )
        .join('')}</div>`

    case 'fun_dialogues': {
      const quotesHtml = block.data.quotes
        .map(
          (q) => `<div class="fun-card">
            <div class="bubble-list">${q.messages
              .map(
                (m) =>
                  `<div class="chat-msg-row">
                    ${renderAvatarImg(m.sender, avatars, 'md')}
                    <div class="chat-msg-body">
                      <div class="bubble-sender">${escapeHtml(m.sender)}</div>
                      <div class="chat-bubble">${escapeHtml(m.content)}</div>
                    </div>
                  </div>`
              )
              .join('')}</div>
            <div class="fun-note">${escapeHtml(q.note)}</div>
          </div>`
        )
        .join('')
      const badgesHtml = block.data.badges?.length
        ? `<div class="badge-grid">${block.data.badges
            .map(
              (b) =>
                `<div class="fun-badge"><div class="fun-badge-head">${renderAvatarImg(b.owner, avatars, 'sm')}<div><strong>${escapeHtml(b.title)}</strong><span>${escapeHtml(b.owner)}</span></div></div><small>${escapeHtml(b.note)}</small></div>`
            )
            .join('')}</div>`
        : ''
      return `<div class="card-stack">${quotesHtml}${badgesHtml}</div>`
    }

    case 'keywords_cloud':
      return `<div class="kw-cloud">${block.data.keywords
        .map((kw) => `<span class="kw-item kw-w${kw.weight}">#${escapeHtml(kw.text)}</span>`)
        .join('')}</div>`

    case 'custom_richtext':
      return `<div class="richtext-body">${block.data.nodes.map(renderRichTextNode).join('')}</div>`
  }
}

const buildThemeCss = (themeId: ReportV2ThemeId): string => {
  const themeTokens: Record<ReportV2ThemeId, string> = {
    'v2-clean': `
      :root {
        --bg-page: #edf5f0;
        --bg-shell: #ffffff;
        --bg-card: #f7fbf8;
        --bg-subtle: #e7f4ec;
        --text-main: #14281d;
        --text-body: #2c4336;
        --text-muted: #5d7467;
        --border: #d5e7dc;
        --accent: #0f8a5f;
        --accent-soft: rgba(15, 138, 95, 0.12);
        --warn: #b45309;
        --warn-soft: rgba(180, 83, 9, 0.12);
        --brand-bg: linear-gradient(135deg, #0d6e4c 0%, #159469 100%);
        --brand-fg: #ffffff;
        --font-head: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        --font-body: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        --shell-width: 460px;
        --radius: 14px;
      }
    `,
    'v2-editorial': `
      :root {
        --bg-page: #ede7db;
        --bg-shell: #faf7f0;
        --bg-card: #ffffff;
        --bg-subtle: #f2ece0;
        --text-main: #1e1915;
        --text-body: #39312a;
        --text-muted: #75685b;
        --border: #dfd6c7;
        --accent: #8c3b2b;
        --accent-soft: rgba(140, 59, 43, 0.1);
        --warn: #9a4a12;
        --warn-soft: rgba(154, 74, 18, 0.12);
        --brand-bg: #1e1915;
        --brand-fg: #f8f3e9;
        --font-head: "Songti SC", "Noto Serif SC", Georgia, serif;
        --font-body: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        --shell-width: 460px;
        --radius: 6px;
      }
      .hero-title { letter-spacing: 0.02em; }
      .block-section { border-top: 2px solid var(--text-main); border-radius: 4px; }
    `,
    'v2-dark': `
      :root {
        --bg-page: #090d14;
        --bg-shell: #101622;
        --bg-card: #161f30;
        --bg-subtle: #1d283d;
        --text-main: #f1f5f9;
        --text-body: #cbd5e1;
        --text-muted: #8a9bb5;
        --border: #25334d;
        --accent: #34d399;
        --accent-soft: rgba(52, 211, 153, 0.14);
        --warn: #fbbf24;
        --warn-soft: rgba(251, 191, 36, 0.14);
        --brand-bg: linear-gradient(135deg, #0f172a 0%, #132a2e 100%);
        --brand-fg: #ecfdf5;
        --font-head: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        --font-body: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        --shell-width: 460px;
        --radius: 12px;
      }
    `,
    'v2-wide-intel': `
      :root {
        --bg-page: #eef2f6;
        --bg-shell: #ffffff;
        --bg-card: #f8fafc;
        --bg-subtle: #eef3f8;
        --text-main: #0f172a;
        --text-body: #334155;
        --text-muted: #64748b;
        --border: #dbe3ed;
        --accent: #0f766e;
        --accent-soft: rgba(15, 118, 110, 0.11);
        --warn: #b45309;
        --warn-soft: rgba(180, 83, 9, 0.11);
        --brand-bg: linear-gradient(135deg, #0f172a 0%, #0f4c5c 100%);
        --brand-fg: #f8fafc;
        --font-head: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        --font-body: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        --shell-width: 1120px;
        --radius: 12px;
      }
      .blocks-flow {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 16px;
        align-items: start;
      }
      .block-section.is-wide { grid-column: 1 / -1; }
      .stats-strip { grid-template-columns: repeat(4, minmax(0, 1fr)); }
    `
  }

  return `
    ${themeTokens[themeId]}
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: var(--bg-page);
      color: var(--text-main);
      font-family: var(--font-body);
      font-size: 14px;
      line-height: 1.65;
      -webkit-font-smoothing: antialiased;
    }
    .report-canvas {
      width: var(--shell-width);
      max-width: 100%;
      margin: 0 auto;
      background: var(--bg-shell);
      min-height: 100vh;
    }
    .host-brand-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 14px 20px;
      background: var(--brand-bg);
      color: var(--brand-fg);
    }
    .brand-left { display: flex; align-items: center; gap: 9px; font-weight: 700; font-size: 15px; letter-spacing: 0.01em; }
    .brand-kicker { font-size: 11px; opacity: 0.85; padding: 3px 9px; border-radius: 999px; background: rgba(255,255,255,0.14); }
    .hero-panel { padding: 20px 20px 16px; border-bottom: 1px solid var(--border); }
    .hero-meta { display: flex; flex-wrap: wrap; gap: 8px; font-size: 12px; color: var(--text-muted); margin-bottom: 8px; }
    .hero-title { margin: 0 0 8px; font-family: var(--font-head); font-size: 22px; line-height: 1.3; font-weight: 800; color: var(--text-main); }
    .hero-summary { margin: 0; font-size: 14px; color: var(--text-body); }
    .hero-takeaway { margin-top: 12px; padding: 10px 12px; border-radius: 10px; background: var(--accent-soft); color: var(--text-main); font-size: 13px; border-left: 3px solid var(--accent); }
    .stats-strip { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; padding: 14px 20px; background: var(--bg-card); border-bottom: 1px solid var(--border); }
    .stat-cell { text-align: center; padding: 8px 6px; border-radius: 10px; background: var(--bg-shell); border: 1px solid var(--border); }
    .stat-num { font-size: 17px; font-weight: 800; color: var(--accent); line-height: 1.2; }
    .stat-lbl { font-size: 11px; color: var(--text-muted); margin-top: 2px; }
    .blocks-flow { padding: 16px 20px 20px; display: flex; flex-direction: column; gap: 14px; }
    .block-section { background: var(--bg-card); border: 1px solid var(--border); border-radius: var(--radius); padding: 15px; }
    .block-header { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; margin-bottom: 12px; padding-bottom: 8px; border-bottom: 1px solid var(--border); }
    .block-header h2 { margin: 0; font-family: var(--font-head); font-size: 16px; font-weight: 750; color: var(--text-main); }
    .block-subtitle { font-size: 11px; color: var(--text-muted); }
    .card-stack { display: flex; flex-direction: column; gap: 10px; }
    .headline-item, .topic-card, .compare-card, .notice-card, .intel-card, .resource-card, .qa-card, .fun-card, .chart-card {
      background: var(--bg-shell);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px;
    }
    .headline-item.is-lead { border-left: 3px solid var(--accent); }
    .headline-item h3, .topic-card h3, .intel-card h4, .compare-card h4 { margin: 4px 0 6px; font-size: 15px; line-height: 1.4; color: var(--text-main); }
    .headline-item p, .topic-summary, .notice-card p, .intel-card p, .resource-card p, .qa-a p { margin: 0; font-size: 13.5px; color: var(--text-body); }
    .meta-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 6px; font-size: 12px; }
    .meta-muted { color: var(--text-muted); font-size: 12px; }
    .idx-pill { display: inline-flex; align-items: center; justify-content: center; font-weight: 800; font-size: 11px; padding: 1px 6px; border-radius: 6px; background: var(--accent); color: #fff; }
    .chip { display: inline-flex; align-items: center; flex-shrink: 0; white-space: nowrap; font-size: 11px; line-height: 1.3; padding: 2px 8px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); font-weight: 600; }
    .chip-warn { background: var(--warn-soft); color: var(--warn); }
    .chip-intel { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .tm-avatar { display: inline-block; flex-shrink: 0; object-fit: cover; border-radius: 7px; border: 1px solid var(--border); background: var(--bg-subtle); }
    .tm-avatar-sm { width: 18px; height: 18px; border-radius: 5px; }
    .tm-avatar-md { width: 32px; height: 32px; border-radius: 8px; }
    .tm-avatar-hero { width: 26px; height: 26px; border-radius: 7px; border: 2px solid var(--bg-shell); margin-left: -6px; }
    .tm-avatar-hero:first-child { margin-left: 0; }
    .hero-avatars { display: flex; align-items: center; margin-top: 10px; gap: 8px; }
    .hero-avatar-stack { display: inline-flex; align-items: center; }
    .participant-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    .person-chip { display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px 2px 3px; border-radius: 999px; background: var(--bg-subtle); font-size: 11.5px; color: var(--text-body); }
    .notice-with-avatar { display: flex; gap: 10px; align-items: flex-start; }
    .notice-body { min-width: 0; flex: 1; }
    .impact-line { margin-top: 6px; font-size: 12.5px; color: var(--accent); font-weight: 600; }
    .topic-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
    .heat-badge { flex-shrink: 0; font-size: 11px; padding: 2px 7px; border-radius: 999px; font-weight: 600; }
    .badge-high { background: rgba(220, 38, 38, 0.14); color: #dc2626; }
    .badge-mid { background: var(--warn-soft); color: var(--warn); }
    .badge-low { background: var(--bg-subtle); color: var(--text-muted); }
    .conclusion-box { margin-top: 8px; padding: 8px 10px; border-radius: 8px; background: var(--bg-subtle); font-size: 12.5px; }
    .conclusion-box ul { margin: 4px 0 0; padding-left: 16px; }
    .tag-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    .tag-pill { font-size: 11px; padding: 2px 7px; border-radius: 6px; background: var(--bg-subtle); color: var(--text-muted); }
    .timeline-list { list-style: none; margin: 0; padding: 0 0 0 14px; border-left: 2px solid var(--border); display: flex; flex-direction: column; gap: 12px; }
    .timeline-item { position: relative; padding-left: 12px; }
    .timeline-dot { position: absolute; left: -21px; top: 5px; width: 10px; height: 10px; border-radius: 50%; background: var(--accent); border: 2px solid var(--bg-card); }
    .timeline-time { font-size: 11.5px; font-weight: 700; color: var(--accent); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .timeline-content h4 { margin: 2px 0 4px; font-size: 14px; color: var(--text-main); }
    .timeline-content p { margin: 0; font-size: 13px; color: var(--text-body); }
    .timeline-outcome { margin-top: 4px; font-size: 12px; color: var(--accent); font-weight: 600; }
    .actor-row { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 5px; }
    .actor-chip { font-size: 11px; padding: 1px 6px; border-radius: 4px; background: var(--bg-subtle); color: var(--text-muted); }
    .sides-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 8px; margin-top: 8px; }
    .side-box { padding: 9px; border-radius: 8px; background: var(--bg-subtle); }
    .side-title { font-weight: 700; font-size: 13px; margin-bottom: 4px; }
    .side-speakers { font-size: 11.5px; color: var(--text-muted); margin-bottom: 4px; }
    .side-box ul { margin: 0; padding-left: 16px; font-size: 12.5px; color: var(--text-body); }
    .verdict-bar { margin-top: 8px; padding: 7px 10px; border-radius: 8px; background: var(--accent-soft); font-size: 12.5px; font-weight: 600; color: var(--text-main); }
    .photo-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; }
    .photo-card { margin: 0; background: var(--bg-shell); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; }
    .photo-card figcaption { padding: 10px; font-size: 12.5px; color: var(--text-body); }
    .media-frame img { display: block; width: 100%; max-height: 220px; object-fit: cover; border-radius: 8px; }
    .photo-card .media-frame img { border-radius: 0; }
    .media-placeholder { padding: 18px 12px; text-align: center; background: var(--bg-subtle); color: var(--text-muted); font-size: 12px; }
    .ocr-box { margin-top: 6px; padding: 6px 8px; border-radius: 6px; background: var(--bg-subtle); font-size: 11.5px; color: var(--text-muted); }
    .metric-mono { margin-top: 6px; padding: 6px 8px; border-radius: 6px; background: var(--bg-subtle); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: var(--accent); }
    .safe-link { display: inline-block; margin-top: 6px; font-size: 12px; color: var(--accent); word-break: break-all; text-decoration: underline; }
    .action-group + .action-group { margin-top: 10px; }
    .action-group h4 { margin: 0 0 6px; font-size: 13px; color: var(--text-muted); }
    .action-group ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
    .todo-row { display: flex; gap: 8px; align-items: flex-start; background: var(--bg-shell); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; }
    .unresolved-row { display: flex; flex-direction: column; gap: 6px; background: var(--bg-shell); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; }
    .unresolved-head { display: flex; align-items: flex-start; gap: 8px; }
    .unresolved-head .todo-task { margin-bottom: 0; line-height: 1.45; }
    .unresolved-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12px; color: var(--text-muted); padding-left: 2px; }
    .unresolved-owner { display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 999px; background: var(--bg-subtle); color: var(--text-body); font-size: 11px; white-space: nowrap; }
    .todo-box { flex-shrink: 0; width: 14px; height: 14px; border: 2px solid var(--accent); border-radius: 4px; margin-top: 3px; }
    .todo-task { font-size: 13.5px; font-weight: 600; color: var(--text-main); margin-bottom: 4px; }
    .qa-q, .qa-a { display: flex; gap: 8px; align-items: flex-start; }
    .qa-a { margin-top: 6px; }
    .qa-tag { flex-shrink: 0; width: 20px; height: 20px; border-radius: 6px; display: inline-flex; align-items: center; justify-content: center; font-size: 11px; font-weight: 800; }
    .qa-tag.q { background: var(--accent); color: #fff; }
    .qa-tag.a { background: var(--bg-subtle); color: var(--accent); }
    .bubble-list { display: flex; flex-direction: column; gap: 10px; }
    .chat-msg-row { display: flex; gap: 9px; align-items: flex-start; }
    .chat-msg-body { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 3px; }
    .bubble-sender { font-size: 11.5px; font-weight: 600; color: var(--text-muted); line-height: 1.2; }
    .chat-bubble { display: inline-block; max-width: 100%; padding: 7px 11px; border-radius: 2px 11px 11px 11px; background: var(--bg-subtle); font-size: 13px; color: var(--text-main); line-height: 1.5; word-break: break-word; }
    .fun-note { margin-top: 9px; padding-top: 7px; border-top: 1px dashed var(--border); font-size: 12px; color: var(--text-muted); }
    .badge-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; }
    .fun-badge { padding: 9px; border-radius: 8px; background: var(--bg-shell); border: 1px dashed var(--border); display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
    .fun-badge-head { display: flex; align-items: center; gap: 7px; }
    .fun-badge-head > div { display: flex; flex-direction: column; min-width: 0; }
    .kw-cloud { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .kw-item { padding: 4px 10px; border-radius: 999px; background: var(--bg-shell); border: 1px solid var(--border); color: var(--text-body); }
    .kw-w3 { font-size: 15px; font-weight: 750; color: var(--accent); border-color: var(--accent); background: var(--accent-soft); }
    .kw-w2 { font-size: 13.5px; font-weight: 650; }
    .kw-w1 { font-size: 12px; color: var(--text-muted); }
    .bar-list { display: flex; flex-direction: column; gap: 7px; }
    .bar-row { display: grid; grid-template-columns: 18px 104px minmax(0, 1fr) 36px; gap: 8px; align-items: center; font-size: 12.5px; }
    .bar-person { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
    .bar-rank { font-weight: 700; color: var(--text-muted); }
    .bar-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bar-track { height: 8px; border-radius: 999px; background: var(--bg-subtle); overflow: hidden; }
    .bar-fill { height: 100%; border-radius: 999px; background: var(--accent); }
    .bar-val { text-align: right; font-weight: 700; color: var(--text-muted); }
    .hour-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(12px, 1fr)); gap: 4px; align-items: end; height: 78px; padding-top: 8px; }
    .hour-col { display: flex; flex-direction: column; align-items: center; gap: 3px; height: 100%; }
    .hour-bar-wrap { flex: 1; width: 100%; display: flex; align-items: flex-end; }
    .hour-bar { width: 100%; border-radius: 3px 3px 0 0; background: var(--accent); opacity: 0.85; }
    .hour-label { font-size: 9px; color: var(--text-muted); }
    .chart-card h4 { margin: 0 0 8px; font-size: 13.5px; }
    .chart-sub { font-size: 12px; color: var(--text-muted); margin-bottom: 6px; }
    .kv-line { display: flex; justify-content: space-between; font-size: 12.5px; padding: 4px 0; border-bottom: 1px dashed var(--border); }
    .rt-p { margin: 0 0 8px; font-size: 13.5px; color: var(--text-body); }
    .rt-ul { margin: 0 0 8px; padding-left: 18px; font-size: 13.5px; color: var(--text-body); }
    .rt-quote { margin: 0 0 8px; padding: 8px 12px; border-left: 3px solid var(--accent); background: var(--bg-subtle); border-radius: 6px; }
    .rt-callout { padding: 9px 11px; border-radius: 8px; background: var(--accent-soft); margin-bottom: 8px; font-size: 13px; }
    .rt-callout.tone-warn { background: var(--warn-soft); }
    .rt-kv { margin: 0; display: flex; flex-direction: column; gap: 6px; }
    .rt-kv div { display: flex; justify-content: space-between; gap: 12px; font-size: 13px; padding-bottom: 4px; border-bottom: 1px dashed var(--border); }
    .rt-kv dt { color: var(--text-muted); }
    .rt-kv dd { margin: 0; font-weight: 600; }
    .host-footer {
      padding: 16px 20px 22px;
      border-top: 1px solid var(--border);
      background: var(--bg-card);
      display: flex;
      flex-direction: column;
      gap: 6px;
      font-size: 12px;
      color: var(--text-muted);
    }
    .footer-brand { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
    .footer-brand strong { color: var(--text-main); }
    .footer-repo { color: var(--accent); text-decoration: none; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; }
    .footer-meta { font-size: 11px; opacity: 0.85; }
  `
}

export interface RenderReportV2Options {
  themeId?: ReportV2ThemeId
  showRepoUrlInFooter?: boolean
}

export const getReportV2ThemeDefinition = (themeId?: string): ReportV2ThemeDefinition =>
  REPORT_V2_THEMES.find((item) => item.id === themeId) || REPORT_V2_THEMES[0]

/** 将受控 ReportDocumentV2 渲染为纯静态无脚本 HTML，切换主题无需重新调用 AI。 */
export const renderReportDocumentV2Html = (
  doc: ReportDocumentV2,
  options: RenderReportV2Options = {}
): string => {
  const theme = getReportV2ThemeDefinition(options.themeId || doc.meta.generationConfig.themeId)
  const showRepoUrl =
    typeof options.showRepoUrlInFooter === 'boolean'
      ? options.showRepoUrlInFooter
      : doc.meta.generationConfig.showRepoUrlInFooter !== false

  const densityLabel =
    doc.meta.generationConfig.density === 'concise'
      ? '简洁'
      : doc.meta.generationConfig.density === 'deep'
        ? '深度'
        : '标准'

  const wideBlockTypes = new Set(['headline_news', 'topic_discussions', 'viewpoint_comparison'])
  const blocksHtml = doc.blocks
    .map((block) => {
      const body = renderBlockBody(block, doc)
      if (!body.trim()) return ''
      const wideClass =
        theme.id === 'v2-wide-intel' && wideBlockTypes.has(block.type) ? 'is-wide' : ''
      return `<section class="block-section ${wideClass}" data-block-type="${escapeHtml(block.type)}" id="${escapeHtml(block.id)}">
        <div class="block-header">
          <h2>${escapeHtml(block.title)}</h2>
          ${block.subtitle ? `<span class="block-subtitle">${escapeHtml(block.subtitle)}</span>` : ''}
        </div>
        ${body}
      </section>`
    })
    .filter(Boolean)
    .join('\n')

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(doc.header.title)} - TraceMemo</title>
  <style>${buildThemeCss(theme.id)}</style>
</head>
<body data-report-schema="2" data-theme="${escapeHtml(theme.id)}">
  <div class="report-canvas">
    <header class="host-brand-bar" data-host-brand="header">
      <div class="brand-left">${TRACEMEMO_LOGO_SVG}<span>TraceMemo</span></div>
      <span class="brand-kicker">${escapeHtml(doc.header.kicker || doc.meta.generationConfig.strategyName)}</span>
    </header>

    <section class="hero-panel">
      <div class="hero-meta">
        <span>${escapeHtml(doc.meta.groupName)}</span>
        <span>·</span>
        <span>${escapeHtml(doc.meta.reportDate)}</span>
        <span>·</span>
        <span>${escapeHtml(doc.meta.generationConfig.strategyName)} / ${densityLabel}</span>
      </div>
      <h1 class="hero-title">${escapeHtml(doc.header.title)}</h1>
      <p class="hero-summary">${escapeHtml(doc.header.summary)}</p>
      ${
        doc.header.keyTakeaway
          ? `<div class="hero-takeaway">核心结论：${escapeHtml(doc.header.keyTakeaway)}</div>`
          : ''
      }
      ${
        doc.meta.heroParticipants?.length
          ? `<div class="hero-avatars"><span class="hero-avatar-stack">${doc.meta.heroParticipants
              .slice(0, 6)
              .map((name) => renderAvatarImg(name, doc.evidenceIndex.avatars || {}, 'hero'))
              .join(
                ''
              )}</span><span class="meta-muted">今日活跃：${escapeHtml(doc.meta.heroParticipants.slice(0, 5).join('、'))}</span></div>`
          : ''
      }
    </section>

    <section class="stats-strip">
      <div class="stat-cell"><div class="stat-num">${doc.meta.messageCount}</div><div class="stat-lbl">消息总数</div></div>
      <div class="stat-cell"><div class="stat-num">${doc.meta.activeUsers}</div><div class="stat-lbl">活跃成员</div></div>
      <div class="stat-cell"><div class="stat-num">${doc.meta.imageCount}</div><div class="stat-lbl">图片消息</div></div>
      <div class="stat-cell"><div class="stat-num">${doc.blocks.length}</div><div class="stat-lbl">动态模块</div></div>
    </section>

    <main class="blocks-flow">
      ${blocksHtml}
    </main>

    <footer class="host-footer" data-host-brand="footer">
      <div class="footer-brand">
        <strong>Powered by TraceMemo</strong>
        ${
          showRepoUrl
            ? `<a class="footer-repo" href="${TRACEMEMO_REPO_URL}" target="_blank" rel="noopener noreferrer">${TRACEMEMO_REPO_LABEL}</a>`
            : ''
        }
      </div>
      <div class="footer-meta">${escapeHtml(doc.meta.footerNote)} · 主题：${escapeHtml(theme.name)} · 协议 v2</div>
    </footer>
  </div>
</body>
</html>`
}
