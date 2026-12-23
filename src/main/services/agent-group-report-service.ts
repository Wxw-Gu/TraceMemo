import type { GroupDailyReport, GroupReportMetadata } from '../../shared/group-report'
import type {
  ScheduledReportExecutionStage,
  ScheduledReportMemberNameMode,
  ScheduledReportMessageType
} from '../../shared/scheduled-report'
import type { SelectableReportTemplateId } from '../../shared/report-templates'
import type {
  ReportDigestMeta,
  ReportDocumentV2,
  ReportEngineTelemetry,
  ReportEngineTriggerSource,
  ReportGenerationConfig,
  ReportMediaAnalysisConfig,
  ReportProtocolVersion
} from '../../shared/report-v2'
import type { SummaryDateRange } from '../../renderer/src/utils/group-report'
import { hydrateGroupMemberIdentity, reportGenerationEngine } from './report-generation-engine'

export { hydrateGroupMemberIdentity }

export interface AgentGroupReportRequest {
  group: string
  range?: SummaryDateRange | 'recent24h'
  messageTypes?: ScheduledReportMessageType[]
  templateId?: SelectableReportTemplateId
  memberNameMode?: ScheduledReportMemberNameMode
  timeoutSeconds?: number
  triggerSource?: ReportEngineTriggerSource
  protocolVersion?: ReportProtocolVersion
  presetId?: string
  config?: Partial<ReportGenerationConfig>
  mediaAnalysis?: Partial<ReportMediaAnalysisConfig>
  skipExport?: boolean
}

export interface AgentGroupReportResult {
  success: boolean
  runId?: string
  protocolVersion?: ReportProtocolVersion
  groupName?: string
  htmlPath?: string
  pngPath?: string
  messageCount?: number
  reportSnapshot?: GroupDailyReport
  reportMetadata?: GroupReportMetadata
  documentV2?: ReportDocumentV2
  digestMeta?: ReportDigestMeta
  modelName?: string
  imageModelName?: string
  tokenUsage?: {
    input?: number
    output?: number
    total?: number
    estimated?: boolean
  }
  duration?: number
  warnings?: string[]
  telemetry?: ReportEngineTelemetry
  error?: string
  errorCode?: string
  errorStage?: ScheduledReportExecutionStage
  errorStatus?: number
  errorType?: string
}

export async function generateAgentGroupReport(
  request: AgentGroupReportRequest
): Promise<AgentGroupReportResult> {
  const result = await reportGenerationEngine.generate({
    triggerSource: request.triggerSource || 'agent',
    group: request.group,
    range: request.range,
    messageTypes: request.messageTypes,
    templateId: request.templateId,
    memberNameMode: request.memberNameMode,
    timeoutSeconds: request.timeoutSeconds,
    protocolVersion: request.protocolVersion,
    presetId: request.presetId,
    config: request.config,
    mediaAnalysis: request.mediaAnalysis,
    skipExport: request.skipExport
  })
  return {
    success: result.success,
    runId: result.runId,
    protocolVersion: result.protocolVersion,
    ...(result.groupName ? { groupName: result.groupName } : {}),
    ...(result.htmlPath ? { htmlPath: result.htmlPath } : {}),
    ...(result.pngPath ? { pngPath: result.pngPath } : {}),
    ...(result.messageCount !== undefined ? { messageCount: result.messageCount } : {}),
    ...(result.reportSnapshot ? { reportSnapshot: result.reportSnapshot } : {}),
    ...(result.reportMetadata ? { reportMetadata: result.reportMetadata } : {}),
    ...(result.documentV2 ? { documentV2: result.documentV2 } : {}),
    ...(result.digestMeta ? { digestMeta: result.digestMeta } : {}),
    ...(result.modelName ? { modelName: result.modelName } : {}),
    ...(result.imageModelName ? { imageModelName: result.imageModelName } : {}),
    ...(result.tokenUsage ? { tokenUsage: result.tokenUsage } : {}),
    ...(result.duration !== undefined ? { duration: result.duration } : {}),
    ...(result.warnings ? { warnings: result.warnings } : {}),
    telemetry: result.telemetry,
    ...(result.error ? { error: result.error } : {}),
    ...(result.errorCode ? { errorCode: result.errorCode } : {}),
    ...(result.errorStage ? { errorStage: result.errorStage } : {}),
    ...(result.errorStatus !== undefined ? { errorStatus: result.errorStatus } : {}),
    ...(result.errorType ? { errorType: result.errorType } : {})
  }
}
