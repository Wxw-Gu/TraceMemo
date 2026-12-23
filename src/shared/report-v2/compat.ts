import type { GroupDailyReport, GroupReportMetadata } from '../group-report'
import type { GeneratedReportRecord } from '../report-history'
import type {
  DataChartKind,
  ReportBlock,
  ReportDigestMeta,
  ReportDocumentV2,
  ReportEvidenceImage,
  ReportV2ThemeId
} from './document'
import { REPORT_DOCUMENT_SCHEMA_VERSION } from './document'
import { extractDigestMetaFromBlocks } from './block-registry'
import { createDefaultReportGenerationConfig } from './strategies'
import { hashPromptText } from './prompt-compiler'

/** 将旧版 V1 GroupDailyReport 无损投影为只读 ReportDocumentV2，无需重新调用 AI。 */
export const adaptV1ReportToV2 = (
  report: GroupDailyReport,
  metadata: GroupReportMetadata,
  options: { id?: string; themeId?: ReportV2ThemeId } = {}
): ReportDocumentV2 => {
  const images: Record<string, ReportEvidenceImage> = {}
  const blocks: ReportBlock[] = []

  ;(report.media?.visionGallery || []).forEach((item, idx) => {
    const ref = `legacy_img_${idx + 1}`
    images[ref] = {
      imageHash: item.imageHash,
      sender: item.sender,
      time: item.time,
      aiDescription: item.description,
      ocrText: item.ocrText,
      tags: item.tags || [],
      category: item.category || 'other',
      importance: item.importance || 'medium',
      ...(item.imageUrl ? { dataUrl: item.imageUrl } : {})
    }
  })

  if (report.topics?.length) {
    blocks.push({
      id: 'legacy_topics',
      type: 'topic_discussions',
      title: '今日讨论热点',
      data: {
        topics: report.topics.map((topic) => ({
          title: topic.title,
          timeRange: topic.timeRange,
          heat: topic.heat,
          summary: topic.summary,
          conclusions: topic.conclusions?.length
            ? topic.conclusions
            : topic.conclusion
              ? [{ text: topic.conclusion }]
              : undefined,
          participants: topic.participants || [],
          keywords: topic.keywords || [],
          sourceMessageIds: topic.sourceMessageIds
        }))
      }
    })
  }

  if (report.importantMessages?.length) {
    blocks.push({
      id: 'legacy_important',
      type: 'important_messages',
      title: '重要消息',
      data: {
        items: report.importantMessages.map((m) => ({
          sender: m.sender,
          time: m.time,
          content: m.content,
          reason: m.note,
          importance: m.importance,
          sourceMessageIds: m.sourceMessageIds
        }))
      }
    })
  }

  if ((report.todos?.length || 0) + (report.unresolved?.length || 0) > 0) {
    blocks.push({
      id: 'legacy_actions',
      type: 'action_items',
      title: '待办事项与未解决问题',
      data: {
        todos: (report.todos || []).map((t) => ({
          task: t.task,
          owner: t.owner,
          deadline: t.deadline,
          topic: t.topic,
          note: t.note,
          sourceMessageIds: t.sourceMessageIds
        })),
        unresolved: (report.unresolved || []).map((u) => ({
          question: u.question,
          owner: u.owner,
          status: u.status,
          note: u.note,
          lastDiscussedAt: u.lastDiscussedAt,
          sourceMessageIds: u.sourceMessageIds
        }))
      }
    })
  }

  if (report.storylines?.length) {
    const events = report.storylines.flatMap((line) =>
      line.stages.map((stage) => ({
        time: stage.time || '--:--',
        title: line.title,
        detail: stage.event,
        outcome: line.result,
        sourceMessageIds: stage.sourceMessageIds
      }))
    )
    if (events.length) {
      blocks.push({
        id: 'legacy_timeline',
        type: 'event_timeline',
        title: '今日事件脉络',
        data: { events }
      })
    }
  }

  if (report.reversals?.length) {
    blocks.push({
      id: 'legacy_compare',
      type: 'viewpoint_comparison',
      title: '观点反转',
      data: {
        comparisons: report.reversals.map((r) => ({
          topic: r.topic,
          kind: 'reversal' as const,
          sides: [
            { label: '最初观点', speakers: [], points: [r.initialView] },
            { label: '最终观点', speakers: [], points: [r.finalView] }
          ],
          verdict: r.note,
          sourceMessageIds: r.sourceMessageIds
        }))
      }
    })
  }

  if (Object.keys(images).length) {
    blocks.push({
      id: 'legacy_photos',
      type: 'photo_stories',
      title: 'AI 识别图片精选',
      data: {
        items: Object.entries(images).map(([imageRef, img]) => ({
          imageRef,
          sender: img.sender,
          time: img.time,
          caption: img.aiDescription,
          ocrExcerpt: img.ocrText,
          tags: img.tags
        }))
      }
    })
  }

  if (report.qa?.length) {
    blocks.push({
      id: 'legacy_qa',
      type: 'qa_pairs',
      title: '问题与解答',
      data: {
        items: report.qa.map((item) => ({
          question: item.question,
          answer: item.answer,
          answerer: item.answerer,
          resolved: true,
          sourceMessageIds: item.sourceMessageIds
        }))
      }
    })
  }

  if (report.resources?.length) {
    blocks.push({
      id: 'legacy_resources',
      type: 'resource_links',
      title: '实用信息与资源',
      data: {
        items: report.resources.map((item) => ({
          title: item.title,
          description: item.description,
          sender: item.sender,
          sourceMessageIds: item.sourceMessageIds
        }))
      }
    })
  }

  if ((report.quotes?.length || 0) + (report.media?.funBadges?.length || 0) > 0) {
    blocks.push({
      id: 'legacy_fun',
      type: 'fun_dialogues',
      title: '精彩对话与趣味人设',
      data: {
        quotes: report.quotes || [],
        badges: report.media?.funBadges
      }
    })
  }

  const charts: DataChartKind[] = []
  if (report.analytics?.topSpeakers?.length) charts.push('top_speakers')
  if (report.analytics?.voiceLeaderboard?.length) charts.push('voice_leaderboard')
  if (charts.length) {
    blocks.push({
      id: 'legacy_charts',
      type: 'data_charts',
      title: '活跃成员统计',
      data: { charts }
    })
  }

  if (report.keywords?.length) {
    blocks.push({
      id: 'legacy_keywords',
      type: 'keywords_cloud',
      title: '关键词',
      data: {
        keywords: report.keywords.map((text, idx) => ({
          text,
          weight: idx < 2 ? 3 : idx < 6 ? 2 : 1
        }))
      }
    })
  }

  const defaultCfg = createDefaultReportGenerationConfig('general')
  const summary = report.hero?.summary || report.overview || '旧版历史群聊日报。'
  const digestMeta = extractDigestMetaFromBlocks(summary, blocks, images)

  return {
    schemaVersion: REPORT_DOCUMENT_SCHEMA_VERSION,
    id: options.id || `legacy_${Date.now()}`,
    meta: {
      groupName: metadata.groupName,
      talker: metadata.talker,
      reportDate: metadata.reportDate,
      dateRange: metadata.dateRange,
      timeSpan: metadata.timeSpan,
      generatedAt: metadata.generatedAt,
      messageCount: metadata.messageCount,
      activeUsers: metadata.activeUsers,
      imageCount: metadata.imageCount || 0,
      voiceCount: metadata.voiceCount || 0,
      stickerCount: metadata.stickerCount || 0,
      recordNote: metadata.recordNote,
      footerNote: metadata.footerNote,
      heroParticipants: metadata.heroParticipants || [],
      warnings: metadata.warnings,
      generationConfig: {
        strategyId: 'general',
        strategyName: '旧版标准日报',
        density: report.mode === 'compact' ? 'concise' : 'standard',
        moduleMode: 'auto',
        selectedModules: defaultCfg.modules,
        effectiveAllowedBlocks: blocks.map((b) => b.type),
        contentPromptSnapshot: defaultCfg.customContentPrompt || '',
        contentPromptHash: hashPromptText(defaultCfg.customContentPrompt || ''),
        themeId: options.themeId || 'v2-clean',
        showRepoUrlInFooter: true
      }
    },
    header: {
      kicker: 'LEGACY ARCHIVE · 经典日报',
      title: report.hero?.headline || `${metadata.groupName}日报`,
      summary,
      keyTakeaway: report.hero?.keyTakeaway,
      pendingNote: report.hero?.pendingNote,
      statusLine: report.hero?.statusLine
    },
    digestMeta,
    blocks,
    facts: {
      topSpeakers: report.analytics?.topSpeakers || [],
      hourlyActivity: [],
      activeTimeline: report.analytics?.activeTimeline || '',
      voiceLeaderboard: report.analytics?.voiceLeaderboard || [],
      topicHeat: report.analytics?.topicHeat
    },
    evidenceIndex: {
      avatars: metadata.avatars || {},
      images
    }
  }
}

/** 供历史时间轴投影旧记录摘要：不重调 AI，也不强制加载整张 PNG。 */
export const projectRecordToDigestMeta = (record: GeneratedReportRecord): ReportDigestMeta => {
  if (record.digestMeta) return record.digestMeta
  if (record.documentV2) {
    return (
      record.documentV2.digestMeta ||
      extractDigestMetaFromBlocks(
        record.documentV2.header.summary,
        record.documentV2.blocks,
        record.documentV2.evidenceIndex.images
      )
    )
  }
  if (record.reportSnapshot && record.reportMetadata) {
    return adaptV1ReportToV2(record.reportSnapshot, record.reportMetadata, { id: record.id })
      .digestMeta
  }
  return {
    leadSummary: `${record.contactName} · ${record.dateRange}（共 ${record.messageCount} 条消息）`,
    headlines: [],
    categories: [],
    previewImages: [],
    totalItems: 0
  }
}

/** 将 V2 文档单向投影为旧版 GroupDailyReport，保证与现有模板和社区市场协议兼容。 */
export const projectV2ToLegacyReport = (
  doc: ReportDocumentV2
): { report: GroupDailyReport; metadata: GroupReportMetadata } => {
  const topics: GroupDailyReport['topics'] = []
  const importantMessages: GroupDailyReport['importantMessages'] = []
  const todos: GroupDailyReport['todos'] = []
  const unresolved: GroupDailyReport['unresolved'] = []
  const quotes: GroupDailyReport['quotes'] = []
  const qa: GroupDailyReport['qa'] = []
  const resources: GroupDailyReport['resources'] = []
  const storylines: GroupDailyReport['storylines'] = []
  const reversals: GroupDailyReport['reversals'] = []
  const funBadges: GroupDailyReport['media']['funBadges'] = []
  const keywords: string[] = []

  for (const block of doc.blocks) {
    switch (block.type) {
      case 'headline_news':
        for (const item of block.data.items) {
          topics.push({
            title: item.title,
            timeRange: item.timeLabel || '',
            heat: '高',
            participants: [],
            summary: item.lead,
            conclusion: item.impact,
            keywords: item.tag ? [item.tag] : [],
            sourceMessageIds: item.sourceMessageIds
          })
        }
        break
      case 'topic_discussions':
        for (const t of block.data.topics) {
          topics.push({
            title: t.title,
            timeRange: t.timeRange || '',
            heat: t.heat,
            participants: t.participants,
            summary: t.summary,
            conclusions: t.conclusions,
            keywords: t.keywords || [],
            sourceMessageIds: t.sourceMessageIds
          })
        }
        break
      case 'tech_intel':
        for (const it of block.data.items) {
          topics.push({
            title: it.title,
            timeRange: '',
            heat: '高',
            participants: it.sender ? [it.sender] : [],
            summary: it.summary,
            conclusion: it.metricsOrParams,
            keywords: [it.category],
            sourceMessageIds: it.sourceMessageIds
          })
        }
        break
      case 'important_messages':
        for (const m of block.data.items) {
          importantMessages.push({
            sender: m.sender,
            time: m.time,
            content: m.content,
            note: m.reason,
            importance: m.importance,
            sourceMessageIds: m.sourceMessageIds
          })
        }
        break
      case 'action_items':
        todos.push(...block.data.todos)
        unresolved.push(
          ...block.data.unresolved.map((u) => ({
            question: u.question,
            owner: u.owner || undefined,
            status: u.status,
            note: u.note,
            lastDiscussedAt: u.lastDiscussedAt,
            sourceMessageIds: u.sourceMessageIds
          }))
        )
        break
      case 'qa_pairs':
        qa.push(...block.data.items)
        break
      case 'resource_links':
        resources.push(...block.data.items)
        break
      case 'fun_dialogues':
        quotes.push(...block.data.quotes)
        if (block.data.badges) funBadges.push(...block.data.badges)
        break
      case 'event_timeline':
        storylines.push({
          title: block.title,
          stages: block.data.events.map((ev) => ({
            time: ev.time,
            event: `${ev.title}：${ev.detail}`,
            sourceMessageIds: ev.sourceMessageIds
          }))
        })
        break
      case 'viewpoint_comparison':
        for (const c of block.data.comparisons) {
          reversals.push({
            topic: c.topic,
            initialView: `${c.sides[0]?.label || ''}：${c.sides[0]?.points.join('；') || ''}`,
            finalView: `${c.sides[1]?.label || ''}：${c.sides[1]?.points.join('；') || ''}`,
            note: c.verdict,
            sourceMessageIds: c.sourceMessageIds
          })
        }
        break
      case 'keywords_cloud':
        keywords.push(...block.data.keywords.map((k) => k.text))
        break
      case 'custom_richtext':
        topics.push({
          title: block.title,
          timeRange: '',
          heat: '中',
          participants: [],
          summary: block.data.nodes
            .map((n) => (n.kind === 'bullets' ? n.items.join('；') : n.text))
            .join(' '),
          keywords: []
        })
        break
      case 'photo_stories':
      case 'data_charts':
        break
    }
  }

  const visionGallery = Object.entries(doc.evidenceIndex.images).map(([id, img]) => ({
    messageId: id,
    imageHash: img.imageHash,
    sender: img.sender,
    time: img.time,
    description: img.aiDescription,
    ocrText: img.ocrText,
    tags: img.tags,
    category: img.category,
    importance: img.importance,
    imageUrl: img.dataUrl
  }))

  const report: GroupDailyReport = {
    overview: doc.header.summary,
    mode: doc.meta.generationConfig.density === 'concise' ? 'compact' : 'full',
    hero: {
      headline: doc.header.title,
      summary: doc.header.summary,
      keyTakeaway: doc.header.keyTakeaway,
      pendingNote: doc.header.pendingNote,
      statusLine: doc.header.statusLine
    },
    topics,
    resources,
    importantMessages,
    quotes,
    qa,
    todos,
    unresolved,
    storylines,
    reversals,
    participantChains: [],
    analytics: {
      topicHeat:
        doc.facts.topicHeat ||
        topics.map((t) => ({ topic: t.title, score: t.heat === '高' ? 100 : 65 })),
      activeTimeline: doc.facts.activeTimeline || '暂无可用时间统计',
      topSpeakers: doc.facts.topSpeakers,
      voiceLeaderboard: doc.facts.voiceLeaderboard
    },
    keywords: Array.from(new Set(keywords)).slice(0, 15),
    media: {
      gallery: [],
      visionGallery,
      voiceHighlights: [],
      funBadges
    }
  }

  const metadata: GroupReportMetadata = {
    groupName: doc.meta.groupName,
    reportDate: doc.meta.reportDate,
    dateRange: doc.meta.dateRange,
    messageCount: doc.meta.messageCount,
    activeUsers: doc.meta.activeUsers,
    imageCount: doc.meta.imageCount,
    voiceCount: doc.meta.voiceCount,
    stickerCount: doc.meta.stickerCount,
    mediaMessageCount: doc.meta.imageCount + doc.meta.voiceCount + doc.meta.stickerCount,
    timeSpan: doc.meta.timeSpan,
    generatedAt: doc.meta.generatedAt,
    recordNote: doc.meta.recordNote,
    footerNote: doc.meta.footerNote,
    heroParticipants: doc.meta.heroParticipants,
    avatars: doc.evidenceIndex.avatars,
    reportMode: report.mode,
    talker: doc.meta.talker,
    warnings: doc.meta.warnings
  }

  return { report, metadata }
}
