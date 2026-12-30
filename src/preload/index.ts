import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import type {
  GroupReportExportRequest,
  GroupReportRenderSnapshotExportRequest
} from '../shared/group-report'
import type {
  ReportEngineGenerateRequest,
  ReportEngineProgressEvent,
  ReportGenerationConfig
} from '../shared/report-v2'
import type { ReportTemplateOperationResult } from '../shared/report-template-package'
import type { MessagesAroundResult } from '../shared/types'
import type {
  ReportTemplateCatalogInstallResult,
  ReportTemplateCatalogResult
} from '../shared/report-template-market'
import type {
  SaveGeneratedReportRequest,
  UpdateGeneratedReportTemplateRequest
} from '../shared/report-history'
import type { MacLicenseStatus } from '../shared/personal-wechat-mac-license'
import type {
  MacWechatResidualCleanupResult,
  MacWechatResidualProcess,
  MacWechatRuntimeSnapshot,
  MacWechatSendRuntimeAvailabilityResult
} from '../shared/personal-wechat-mac-runtime'
import type {
  AIChatRequestOptions,
  AiSearchExternalAuthorizationRequest,
  AiSearchExternalAuthorizationResult,
  AiSearchProviderStatus,
  AIProviderConfig,
  AIVisionTestRequest,
  LegacyAIConfig
} from '../shared/ai-provider'
import type {
  ImageAnalysisRequest,
  ImageAnalysisResponse,
  ImageCandidate,
  ImageCandidateQuery,
  ImageInsight
} from '../shared/image-insight'
import type { SystemOcrCapability, SystemOcrRequest, SystemOcrResult } from '../shared/system-ocr'
import type {
  ImageTextIndexCountResult,
  ImageTextIndexRepairResult,
  ImageTextIndexStartOptions,
  ImageTextIndexStatus
} from '../shared/image-text-index'
import type { AgentHubLogEntry, AgentHubStatus } from '../shared/agent-hub'
import type {
  AgentHubConversationMessage,
  AgentHubConversationSummary
} from '../shared/agent-hub-conversation'
import type {
  PersonalWechatGeneratedTtsVoiceRequest,
  PersonalWechatGeneratedTtsVoiceResult,
  PersonalWechatSendRequest,
  PersonalWechatSendResult,
  PersonalWechatSenderStatus,
  PersonalWechatVoiceDiagnostic
} from '../shared/personal-wechat'
import type { PersonalWechatSendCapability } from '../shared/personal-wechat'
import type {
  ScheduledReportExecution,
  ScheduledReportNotification,
  ScheduledReportNotificationCapability,
  ScheduledReportNotificationSettings,
  ScheduledReportNotificationSettingsResult,
  ScheduledReportResult
} from '../shared/scheduled-report'
import type {
  PersonalWechatVoiceEncodingEnvironment,
  PersonalWechatVoiceEncodingEnvironmentResult
} from '../shared/personal-wechat-voice-runtime'
import type { AppLogEntry } from '../shared/app-log'
import type { AppUpdateState } from '../shared/app-update'
import type { GroupExitMonitorEvent, GroupExitMonitorState } from '../shared/group-exit-monitor'
import type {
  AutomationExecution,
  AutomationRule,
  AutomationRuleDraft,
  AutomationStatusSummary,
  ScheduledRuleRunOutcome
} from '../shared/automation'
import type { GroupMemberStatsQuery, GroupMemberStatsResult } from '../shared/group-stats'
import type {
  GroupMemoryBackgroundTask,
  GroupMemoryClearScope,
  GroupMemoryConflictResolution,
  GroupMemoryDataChangedEvent,
  GroupMemoryEntry,
  GroupMemoryExtractPreflight,
  GroupMemoryExtractProgress,
  GroupMemoryExtractRequest,
  GroupMemoryExtractResult,
  GroupMemoryKind,
  GroupMemoryOverview,
  GroupMemoryPreflightProgress,
  GroupMemoryPreviewRequest,
  GroupMemoryPreviewResult,
  GroupMemoryReplyContextResult,
  GroupMemoryResolvedEvidenceItem,
  GroupMemorySettingsPatch,
  GroupMemorySettingsSnapshot,
  GroupMemorySubject,
  GroupMemorySubjectDetail,
  GroupMemoryTag,
  GroupMemoryTaskNotification
} from '../shared/group-memory'
import type { ActionLogEntry } from '../shared/action-log'
import type {
  MsgInsertApplyResult,
  MsgInsertSwitchName,
  MsgInsertSwitchesSnapshot
} from '../shared/msg-insert-switch'
import type { CacheClearScope, CacheSummary } from '../shared/cache'
import type {
  IndexStorageActionResult,
  IndexStoragePrepareOutcome,
  IndexStorageSelectDirectoryResult,
  IndexStorageSummary
} from '../shared/index-storage'
import type { ExportRequest, ExportJobProgress } from '../shared/export'
import type { ImageDecoderSelectionResult, ImageDecoderStatus } from '../shared/image-decryption'
import type { ImageDebugInfoRequest, ImageDebugInfoResult } from '../shared/image-debug-info'
import type {
  AutoDownloadOriginalImageScope,
  AutoDownloadOriginalImageStatus,
  DownloadFileRequest,
  DownloadFileResult,
  DownloadOriginalImageRequest,
  DownloadOriginalImageResult,
  DownloadVideoRequest,
  DownloadVideoResult,
  FileDownloadedEvent,
  ImageMessageXmlRequest,
  ImageMessageXmlResult,
  OriginalImageDownloadedEvent,
  ResolveFileRequest,
  ResolveFileResult,
  SetAutoDownloadOriginalImageResult,
  VideoDownloadedEvent
} from '../shared/image-message-xml'
import type { AccountDiscoveryResult } from '../shared/database-key'
import type {
  VoiceBatchConversationSummary,
  VoiceBatchPreflight,
  VoiceBatchProgress,
  VoiceBatchRequest,
  VoiceMessageReference,
  VoiceModelDownloadResult,
  VoiceModelProgressEvent,
  VoiceModelStatus,
  VoiceRecognitionResult,
  VoiceTranscriptSnapshot
} from '../shared/voice-recognition'
import type {
  AiSearchCancelResult,
  AiSearchPipelineRequest,
  AiSearchPipelineResult,
  AiSearchProgressEvent
} from '../shared/ai-search'
import type {
  AskWechatConfig,
  AskWechatQueryRequest,
  AskWechatQueryResult,
  QueryAgentProgressEvent
} from '../shared/query-agent'
import type {
  KnowledgeIndexScope,
  KnowledgeRuntimeStatus,
  KnowledgeSearchIpcRequest,
  KnowledgeSearchIpcResult
} from '../shared/knowledge'
import type {
  ConversationMessageCountEntry,
  ConversationMessageCountSnapshot
} from '../shared/conversation-message-count'
import type {
  PublishWechatShareCardRequest,
  WechatShareServiceConfig
} from '../shared/wechat-share-card'
import type {
  ListTextToSpeechVoicesRequest,
  SaveTextToSpeechSettingsRequest,
  SynthesizeTextToSpeechRequest
} from '../shared/text-to-speech'
import type { ExtensionChangedEvent } from '../shared/extensions/ipc'
import type {
  ExtensionInstallResult,
  ExtensionLogEntry,
  ExtensionNotificationItem,
  ExtensionNotificationSummary,
  ExtensionOperationResult,
  ExtensionPageDescriptor,
  ExtensionPageRequest,
  ExtensionPageResponse,
  ExtensionActionInfo,
  ExtensionProjectResult,
  ExtensionSystemHealth,
  InstalledExtension,
  PinnedExtensionNavItem
} from '../shared/extensions/types'
import type { ExtensionTemplateStatus } from '../shared/extensions/templates'
import type {
  ExtensionRouteRecord,
  ExtensionRoutingEntry,
  ExtensionRoutingMode,
  ExtensionRoutingSnapshot
} from '../shared/extensions/routing'

// 渲染器的自定义 API
const api = {
  writeAppLog: (entry: AppLogEntry) => ipcRenderer.invoke('app-log:write', entry),
  getAppLogPath: () => ipcRenderer.invoke('app-log:getPath'),
  revealAppLog: () => ipcRenderer.invoke('app-log:reveal'),
  getAppUpdateState: (): Promise<AppUpdateState> => ipcRenderer.invoke('app-update:getState'),
  checkAppUpdate: () => ipcRenderer.invoke('app-update:check'),
  confirmAppUpdateStartup: () => ipcRenderer.send('app-update:ready'),
  cancelAppUpdate: () => ipcRenderer.invoke('app-update:cancel'),
  downloadAppUpdate: () => ipcRenderer.invoke('app-update:download'),
  installAppUpdate: () => ipcRenderer.invoke('app-update:install'),
  openAppUpdateDownloadPage: () => ipcRenderer.invoke('app-update:openDownloadPage'),
  getIgnoredUpdateVersion: (): Promise<string> =>
    ipcRenderer.invoke('app-update:getIgnoredVersion'),
  /** 传 `null` 清除忽略记录并恢复启动提示；返回写入后的值（非法版本会被收敛成空串）。 */
  setIgnoredUpdateVersion: (version: string | null): Promise<string> =>
    ipcRenderer.invoke('app-update:setIgnoredVersion', version),
  onAppUpdateState: (callback: (state: AppUpdateState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: AppUpdateState): void =>
      callback(state)
    ipcRenderer.on('app-update:state', listener)
    return () => ipcRenderer.removeListener('app-update:state', listener)
  },
  getCacheSummary: (): Promise<CacheSummary> => ipcRenderer.invoke('cache:getSummary'),
  clearCache: (scope: CacheClearScope): Promise<CacheSummary> =>
    ipcRenderer.invoke('cache:clear', scope),
  openKnowledgeDirectory: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('cache:openKnowledgeDirectory'),
  // ---- 本地索引存储位置（Issue #86）----
  getIndexStorageSummary: (): Promise<IndexStorageSummary> =>
    ipcRenderer.invoke('index-storage:getSummary'),
  chooseIndexStorageDirectory: (): Promise<IndexStorageSelectDirectoryResult> =>
    ipcRenderer.invoke('index-storage:chooseDirectory'),
  prepareIndexStorageMigration: (parentDirectory: string): Promise<IndexStoragePrepareOutcome> =>
    ipcRenderer.invoke('index-storage:prepare', parentDirectory),
  prepareIndexStorageRestoreDefault: (): Promise<IndexStoragePrepareOutcome> =>
    ipcRenderer.invoke('index-storage:prepareRestoreDefault'),
  discardIndexStoragePlan: (): Promise<IndexStorageActionResult> =>
    ipcRenderer.invoke('index-storage:discard'),
  restartForIndexStorageMigration: (): Promise<IndexStorageActionResult> =>
    ipcRenderer.invoke('index-storage:restart'),
  cleanupIndexStorageSource: (): Promise<IndexStorageActionResult> =>
    ipcRenderer.invoke('index-storage:cleanupSource'),
  rebindIndexStorage: (): Promise<IndexStorageActionResult> =>
    ipcRenderer.invoke('index-storage:rebind'),
  openIndexStorageDirectory: (): Promise<IndexStorageActionResult> =>
    ipcRenderer.invoke('index-storage:openDirectory'),
  initDb: (key: string, accountRoot: string) => ipcRenderer.invoke('db:init', key, accountRoot),
  discoverAccounts: (inputPath: string): Promise<AccountDiscoveryResult> =>
    ipcRenderer.invoke('accounts:discover', inputPath),
  getBootstrapCache: () => ipcRenderer.invoke('db:getBootstrapCache'),
  getStartupCache: () => ipcRenderer.invoke('db:getStartupCache'),
  getContacts: (filter?: string) => ipcRenderer.invoke('db:getContacts', filter),
  getConversationActivity: (): Promise<Record<string, number>> =>
    ipcRenderer.invoke('db:conversationActivity'),
  getContactAvatars: (usernames: string[], options?: { refresh?: boolean }) =>
    ipcRenderer.invoke('db:getContactAvatars', usernames, options),
  getCachedMessages: (userMd5: string, startTime?: number, endTime?: number) =>
    ipcRenderer.invoke('db:getCachedMessages', userMd5, startTime, endTime),
  getCachedMessagePage: (userMd5: string, startTime?: number, endTime?: number) =>
    ipcRenderer.invoke('db:getCachedMessagePage', userMd5, startTime, endTime),
  getMessages: (
    userMd5: string,
    startTime?: number,
    endTime?: number,
    options?: { limit?: number }
  ) => ipcRenderer.invoke('db:getMessages', userMd5, startTime, endTime, options),
  /**
   * 跳转到证据的锚点读取：按稳定消息 id 在有界时间窗口内精确定位，
   * 返回 `found` 让 UI 能诚实降级（而不是假装跳成功）。
   */
  getMessagesAround: (
    userMd5: string,
    messageId: string,
    anchorSeconds?: number,
    radiusSeconds?: number
  ): Promise<MessagesAroundResult> =>
    ipcRenderer.invoke('db:getMessagesAround', userMd5, messageId, anchorSeconds, radiusSeconds),
  getGroupSnapshot: (userMd5: string) => ipcRenderer.invoke('db:getGroupSnapshot', userMd5),
  getGroupMemberStats: (request: GroupMemberStatsQuery): Promise<GroupMemberStatsResult> =>
    ipcRenderer.invoke('group-stats:getMemberStats', request),
  groupMemoryCard: (request: import('../shared/memory-atlas').FriendCardData) =>
    ipcRenderer.invoke('group-memory:card', request),
  groupMemoryProfile: (request: import('../shared/memory-profile').ProfileAction) => ipcRenderer.invoke('group-memory:profile',request),
  groupMemoryGetOverview: (conversationKey: string): Promise<GroupMemoryOverview> =>
    ipcRenderer.invoke('group-memory:getOverview', conversationKey),
  groupMemoryGetSubjectDetail: (payload: {
    conversationKey: string
    subject: GroupMemorySubject
  }): Promise<GroupMemorySubjectDetail> =>
    ipcRenderer.invoke('group-memory:getSubjectDetail', payload),
  groupMemoryResolveEvidence: (payload: {
    conversationKey: string
    entryId: string
  }): Promise<GroupMemoryResolvedEvidenceItem[]> =>
    ipcRenderer.invoke('group-memory:resolveEvidence', payload),
  groupMemoryCreateManualEntry: (payload: {
    conversationKey: string
    subject: GroupMemorySubject
    kind: GroupMemoryKind
    summary: string
    expiresAtMs?: number
    pinned?: boolean
  }): Promise<GroupMemoryEntry> => ipcRenderer.invoke('group-memory:createManualEntry', payload),
  groupMemoryConfirmEntry: (payload: {
    conversationKey: string
    entryId: string
    expectedRevision: number
  }): Promise<GroupMemoryEntry> => ipcRenderer.invoke('group-memory:confirmEntry', payload),
  groupMemoryConfirmEntriesBatch: (payload: {
    conversationKey: string
    entryIds: string[]
  }): Promise<GroupMemoryEntry[]> =>
    ipcRenderer.invoke('group-memory:confirmEntriesBatch', payload),
  groupMemoryRepairZeroOutputHistory: (payload: {
    conversationKey: string
    subject?: GroupMemorySubject
  }): Promise<{ resetMessageCount: number; clearedRunCount: number }> =>
    ipcRenderer.invoke('group-memory:repairZeroOutputHistory', payload),
  groupMemoryUpdateEntry: (payload: {
    conversationKey: string
    entryId: string
    expectedRevision: number
    summary?: string
    kind?: GroupMemoryKind
    locked?: boolean
    pinned?: boolean
    expiresAtMs?: number | null
    needsExpiryDate?: boolean
  }): Promise<GroupMemoryEntry> => ipcRenderer.invoke('group-memory:updateEntry', payload),
  groupMemorySetAllowReply: (payload: {
    conversationKey: string
    entryId: string
    allowReply: boolean
    expectedRevision: number
  }): Promise<GroupMemoryEntry> => ipcRenderer.invoke('group-memory:setAllowReply', payload),
  groupMemoryResolveConflict: (payload: {
    conversationKey: string
    resolution: GroupMemoryConflictResolution
  }): Promise<{ primary: GroupMemoryEntry | null; peer: GroupMemoryEntry | null }> =>
    ipcRenderer.invoke('group-memory:resolveConflict', payload),
  groupMemoryForgetEntry: (payload: {
    conversationKey: string
    entryId: string
    expectedRevision?: number
    reason?: 'forgotten' | 'ignored'
  }): Promise<boolean> => ipcRenderer.invoke('group-memory:forgetEntry', payload),
  groupMemoryUpsertTag: (payload: {
    conversationKey: string
    subject: GroupMemorySubject
    tagId?: string
    name: string
  }): Promise<GroupMemoryTag> => ipcRenderer.invoke('group-memory:upsertTag', payload),
  groupMemoryDeleteTag: (payload: { conversationKey: string; tagId: string }): Promise<boolean> =>
    ipcRenderer.invoke('group-memory:deleteTag', payload),
  groupMemoryGetSettings: (payload: {
    conversationKey: string
    senderId?: string
  }): Promise<GroupMemorySettingsSnapshot> =>
    ipcRenderer.invoke('group-memory:getSettings', payload),
  groupMemorySaveSettings: (payload: {
    scopeType: 'account' | 'group' | 'member'
    conversationKey: string
    senderId?: string
    patch: GroupMemorySettingsPatch
  }): Promise<GroupMemorySettingsSnapshot> =>
    ipcRenderer.invoke('group-memory:saveSettings', payload),
  groupMemoryResetSettingsKey: (payload: {
    scopeType: 'group' | 'member'
    conversationKey: string
    senderId?: string
    keys: Array<keyof GroupMemorySettingsPatch>
  }): Promise<GroupMemorySettingsSnapshot> =>
    ipcRenderer.invoke('group-memory:resetSettingsKey', payload),
  groupMemoryClearScope: (scope: GroupMemoryClearScope): Promise<{ success: true }> =>
    ipcRenderer.invoke('group-memory:clearScope', scope),
  groupMemoryPreflightExtract: (
    request: GroupMemoryExtractRequest
  ): Promise<GroupMemoryExtractPreflight> =>
    ipcRenderer.invoke('group-memory:preflightExtract', request),
  groupMemoryRunExtract: (payload: {
    request: GroupMemoryExtractRequest
    taskId?: string
  }): Promise<GroupMemoryExtractResult> => ipcRenderer.invoke('group-memory:runExtract', payload),
  groupMemoryCancelExtract: (taskId: string): Promise<boolean> =>
    ipcRenderer.invoke('group-memory:cancelExtract', taskId),
  groupMemoryPauseExtract: (taskId: string): Promise<boolean> =>
    ipcRenderer.invoke('group-memory:pauseExtract', taskId),
  groupMemoryStartPreflightTask: (
    request: GroupMemoryExtractRequest
  ): Promise<GroupMemoryBackgroundTask> =>
    ipcRenderer.invoke('group-memory:startPreflightTask', request),
  groupMemoryStartBackgroundExtractTask: (payload: {
    request: GroupMemoryExtractRequest
    preflightTaskId?: string
  }): Promise<GroupMemoryBackgroundTask> =>
    ipcRenderer.invoke('group-memory:startBackgroundExtractTask', payload),
  groupMemoryResumeBackgroundTask: (payload: {
    taskId: string
    retryFailedOnly?: boolean
    additionalAiCalls?: number
    additionalTokens?: number
  }): Promise<GroupMemoryBackgroundTask> =>
    ipcRenderer.invoke('group-memory:resumeBackgroundTask', payload),
  groupMemoryPauseBackgroundTask: (taskId: string): Promise<GroupMemoryBackgroundTask | null> =>
    ipcRenderer.invoke('group-memory:pauseBackgroundTask', taskId),
  groupMemoryCancelBackgroundTask: (taskId: string): Promise<GroupMemoryBackgroundTask | null> =>
    ipcRenderer.invoke('group-memory:cancelBackgroundTask', taskId),
  groupMemoryListBackgroundTasks: (
    conversationKey?: string
  ): Promise<GroupMemoryBackgroundTask[]> =>
    ipcRenderer.invoke('group-memory:listBackgroundTasks', conversationKey),
  groupMemoryGetBackgroundTask: (taskId: string): Promise<GroupMemoryBackgroundTask | null> =>
    ipcRenderer.invoke('group-memory:getBackgroundTask', taskId),
  groupMemoryInspectReplyContext: (payload: {
    conversationKey: string
    senderId?: string
    question: string
    ignoredEntryIds?: string[]
  }): Promise<GroupMemoryReplyContextResult> =>
    ipcRenderer.invoke('group-memory:inspectReplyContext', payload),
  groupMemoryGenerateReplyPreview: (
    request: GroupMemoryPreviewRequest
  ): Promise<GroupMemoryPreviewResult> =>
    ipcRenderer.invoke('group-memory:generateReplyPreview', request),
  onGroupMemoryExtractProgress: (
    callback: (progress: GroupMemoryExtractProgress) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      progress: GroupMemoryExtractProgress
    ): void => callback(progress)
    ipcRenderer.on('group-memory:extractProgress', listener)
    return () => ipcRenderer.removeListener('group-memory:extractProgress', listener)
  },
  onGroupMemoryPreflightProgress: (
    callback: (progress: GroupMemoryPreflightProgress) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      progress: GroupMemoryPreflightProgress
    ): void => callback(progress)
    ipcRenderer.on('group-memory:preflightProgress', listener)
    return () => ipcRenderer.removeListener('group-memory:preflightProgress', listener)
  },
  onGroupMemoryTaskUpdated: (
    callback: (task: GroupMemoryBackgroundTask) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      task: GroupMemoryBackgroundTask
    ): void => callback(task)
    ipcRenderer.on('group-memory:taskUpdated', listener)
    return () => ipcRenderer.removeListener('group-memory:taskUpdated', listener)
  },
  onGroupMemoryDataChanged: (
    callback: (event: GroupMemoryDataChangedEvent) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      evt: GroupMemoryDataChangedEvent
    ): void => callback(evt)
    ipcRenderer.on('group-memory:dataChanged', listener)
    return () => ipcRenderer.removeListener('group-memory:dataChanged', listener)
  },
  onGroupMemoryTaskNotification: (
    callback: (notification: GroupMemoryTaskNotification) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      notif: GroupMemoryTaskNotification
    ): void => callback(notif)
    ipcRenderer.on('group-memory:taskNotification', listener)
    return () => ipcRenderer.removeListener('group-memory:taskNotification', listener)
  },
  getGroupExitMonitorState: (): Promise<GroupExitMonitorState> =>
    ipcRenderer.invoke('group-exit-monitor:getState'),
  listGroupExitMonitorEvents: (query?: {
    roomId?: string
    sinceMs?: number
    untilMs?: number
    limit?: number
  }): Promise<GroupExitMonitorEvent[]> =>
    ipcRenderer.invoke('group-exit-monitor:listEvents', query),
  setGroupExitMonitorEnabled: (enabled: boolean): Promise<GroupExitMonitorState> =>
    ipcRenderer.invoke('group-exit-monitor:setEnabled', enabled),
  /** 保存**监控范围**。通知配置已迁到自动化规则，这里不再有第二个参数。 */
  setGroupExitMonitorGroups: (roomIds: string[]): Promise<GroupExitMonitorState> =>
    ipcRenderer.invoke('group-exit-monitor:setGroups', roomIds),
  checkGroupExitMonitorNow: (): Promise<GroupExitMonitorState> =>
    ipcRenderer.invoke('group-exit-monitor:checkNow'),
  clearGroupExitMonitorEvents: (): Promise<GroupExitMonitorState> =>
    ipcRenderer.invoke('group-exit-monitor:clearEvents'),
  markGroupExitMonitorRead: (readAt?: number): Promise<GroupExitMonitorState> =>
    ipcRenderer.invoke('group-exit-monitor:markRead', readAt),
  listWechatActionLogs: (): Promise<ActionLogEntry[]> =>
    ipcRenderer.invoke('wechat-action-log:list'),
  // ---- Automation v1（@我生成日报）。命名与既有扁平风格一致。 ----
  getAutomationStatus: (): Promise<AutomationStatusSummary> =>
    ipcRenderer.invoke('automation:getStatus'),
  listAutomationRules: (): Promise<AutomationRule[]> => ipcRenderer.invoke('automation:listRules'),
  createAutomationRule: (draft: AutomationRuleDraft): Promise<AutomationRule> =>
    ipcRenderer.invoke('automation:createRule', draft),
  updateAutomationRule: (id: string, draft: AutomationRuleDraft): Promise<AutomationRule | null> =>
    ipcRenderer.invoke('automation:updateRule', { id, draft }),
  deleteAutomationRule: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('automation:deleteRule', id),
  setAutomationRuleEnabled: (id: string, enabled: boolean): Promise<AutomationRule | null> =>
    ipcRenderer.invoke('automation:setRuleEnabled', { id, enabled }),
  listAutomationExecutions: (query?: { limit?: number }): Promise<AutomationExecution[]> =>
    ipcRenderer.invoke('automation:listExecutions', query),
  clearAutomationExecutions: (): Promise<boolean> =>
    ipcRenderer.invoke('automation:clearExecutions'),
  /** 「在哪些聊天生效」的可选项。`id` 为 `xxx@chatroom`，与规则内 conversationIds 同口径。 */
  listAutomationGroups: (): Promise<Array<{ id: string; name: string }>> =>
    ipcRenderer.invoke('automation:listGroups'),
  /**
   * 保存「退群通知」规则（singleton upsert，id 由 main 侧固定，渲染层不拼 id）。
   */
  saveLeaveNotificationRule: (draft: AutomationRuleDraft): Promise<AutomationRule> =>
    ipcRenderer.invoke('automation:saveLeaveNotificationRule', draft),
  /**
   * 「指定好友」的可选项。已在 main 侧过滤掉群聊 / 公众号 / 文件传输助手 / 自己。
   */
  listSendableContacts: (): Promise<Array<{ id: string; name: string }>> =>
    ipcRenderer.invoke('automation:listSendableContacts'),
  /**
   * 微信消息插入开关 —— 读取当前状态。
   *
   * 返回的是**逐目标会话**的状态：desiredEnabled（开关值）与 effectiveEnabled
   * （真的会生效）是两个概念，界面不能只看前者。数据库未连接时 `success=false`。
   */
  getMsgInsertSwitches: (): Promise<MsgInsertSwitchesSnapshot> =>
    ipcRenderer.invoke('automation:getMsgInsertSwitches'),
  /** 运行期刷新：允许在消息分片集合变化时补一次规则，再返回最新状态。 */
  refreshMsgInsertSwitches: (): Promise<MsgInsertSwitchesSnapshot> =>
    ipcRenderer.invoke('automation:refreshMsgInsertSwitches'),
  /**
   * 微信消息插入开关 —— 打开 / 关闭。
   *
   * 开的时候会先把目标会话的规则补齐、确认 ready 才写开关值；写不进本进程，
   * 由一次性 helper 子进程完成。失败不伪装成功：`status.failedShards > 0`
   * 表示真的有分片写失败，`status.readyTargetRooms < status.totalTargetRooms`
   * 表示只是规则没装齐。
   */
  setMsgInsertSwitch: (
    name: MsgInsertSwitchName,
    enabled: boolean
  ): Promise<MsgInsertApplyResult> =>
    ipcRenderer.invoke('automation:setMsgInsertSwitch', { name, enabled }),
  listExtensions: (): Promise<InstalledExtension[]> => ipcRenderer.invoke('extension:list'),
  getExtension: (extensionId: string): Promise<InstalledExtension | null> =>
    ipcRenderer.invoke('extension:get', extensionId),
  pickExtensionDirectory: (): Promise<string | null> =>
    ipcRenderer.invoke('extension:pickDirectory'),
  pickExtensionPackage: (): Promise<string | null> => ipcRenderer.invoke('extension:pickPackage'),
  installExtensionFromDirectory: (directory: string): Promise<ExtensionInstallResult> =>
    ipcRenderer.invoke('extension:installDirectory', directory),
  installExtensionFromPackage: (packagePath: string): Promise<ExtensionInstallResult> =>
    ipcRenderer.invoke('extension:installPackage', packagePath),
  setExtensionEnabled: (extensionId: string, enabled: boolean): Promise<ExtensionOperationResult> =>
    ipcRenderer.invoke('extension:setEnabled', { id: extensionId, enabled }),
  getExtensionHealth: (): Promise<ExtensionSystemHealth> => ipcRenderer.invoke('extension:health'),
  grantExtensionPermissions: (
    extensionId: string,
    permissions: string[]
  ): Promise<ExtensionOperationResult> =>
    ipcRenderer.invoke('extension:grantPermissions', { id: extensionId, permissions }),
  revokeExtensionPermission: (
    extensionId: string,
    permission: string
  ): Promise<ExtensionOperationResult> =>
    ipcRenderer.invoke('extension:revokePermission', { id: extensionId, permission }),
  resetExtensionStorage: (extensionId: string): Promise<ExtensionOperationResult> =>
    ipcRenderer.invoke('extension:resetStorage', extensionId),
  listExtensionTemplates: (): Promise<ExtensionTemplateStatus[]> =>
    ipcRenderer.invoke('extension:templates'),
  installExtensionTemplate: (templateId: string): Promise<ExtensionInstallResult> =>
    ipcRenderer.invoke('extension:installTemplate', templateId),
  acknowledgeExtensionRecovery: (): Promise<ExtensionOperationResult> =>
    ipcRenderer.invoke('extension:acknowledgeRecovery'),
  acknowledgeExtensionStorage: (extensionId: string): Promise<ExtensionOperationResult> =>
    ipcRenderer.invoke('extension:acknowledgeStorage', extensionId),
  adoptExtensionCode: (extensionId: string): Promise<ExtensionOperationResult> =>
    ipcRenderer.invoke('extension:adoptInstalledCode', extensionId),
  rollbackExtensionUpgrade: (extensionId: string): Promise<ExtensionOperationResult> =>
    ipcRenderer.invoke('extension:rollbackUpgrade', extensionId),
  pickExtensionProjectDirectory: (): Promise<string | null> =>
    ipcRenderer.invoke('extension:pickProjectDirectory'),
  linkExtensionDevelopment: (directory: string): Promise<ExtensionInstallResult> =>
    ipcRenderer.invoke('extension:linkDevelopment', directory),
  reloadExtensionDevelopment: (extensionId: string): Promise<ExtensionOperationResult> =>
    ipcRenderer.invoke('extension:reloadDevelopment', extensionId),
  unlinkExtensionDevelopment: (
    extensionId: string,
    keepData = true
  ): Promise<ExtensionOperationResult> =>
    ipcRenderer.invoke('extension:unlinkDevelopment', { id: extensionId, keepData }),
  convertExtensionDevelopment: (extensionId: string): Promise<ExtensionOperationResult> =>
    ipcRenderer.invoke('extension:convertDevelopment', extensionId),
  createExtensionProject: (input: {
    templateId: string
    targetDirectory: string
    extensionId: string
    name?: string
  }): Promise<ExtensionProjectResult> =>
    ipcRenderer.invoke('extension:createProjectFromTemplate', input),
  listExtensionActions: (): Promise<ExtensionActionInfo[]> =>
    ipcRenderer.invoke('extension:actions'),
  openExtensionDevelopmentSource: (extensionId: string): Promise<ExtensionOperationResult> =>
    ipcRenderer.invoke('extension:openDevelopmentSource', extensionId),
  exportExtensionAsProject: (
    extensionId: string,
    targetDirectory: string
  ): Promise<ExtensionProjectResult> =>
    ipcRenderer.invoke('extension:exportInstalledAsProject', {
      id: extensionId,
      targetDirectory
    }),
  uninstallExtension: (extensionId: string, keepData = true): Promise<ExtensionOperationResult> =>
    ipcRenderer.invoke('extension:uninstall', { id: extensionId, keepData }),
  getExtensionLogs: (extensionId: string, limit?: number): Promise<ExtensionLogEntry[]> =>
    ipcRenderer.invoke('extension:getLogs', { id: extensionId, limit }),
  clearExtensionLogs: (extensionId: string): Promise<{ success: true }> =>
    ipcRenderer.invoke('extension:clearLogs', extensionId),
  getExtensionPageUrl: (extensionId: string, pageId?: string): Promise<ExtensionPageDescriptor> =>
    ipcRenderer.invoke('extension:getPageUrl', { id: extensionId, pageId }),
  extensionPageRequest: (request: ExtensionPageRequest): Promise<ExtensionPageResponse> =>
    ipcRenderer.invoke('extension:pageRequest', request),
  openExtensionDataDir: (extensionId: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('extension:openDataDir', extensionId),
  listPinnedExtensionNav: (): Promise<PinnedExtensionNavItem[]> =>
    ipcRenderer.invoke('extension:pinnedNavigation'),
  pinExtensionNav: (extensionId: string, pageId?: string): Promise<ExtensionOperationResult> =>
    ipcRenderer.invoke('extension:pinNavigation', { id: extensionId, pageId }),
  unpinExtensionNav: (extensionId: string): Promise<ExtensionOperationResult> =>
    ipcRenderer.invoke('extension:unpinNavigation', extensionId),
  reorderPinnedExtensionNav: (extensionIds: string[]): Promise<ExtensionOperationResult> =>
    ipcRenderer.invoke('extension:reorderNavigation', extensionIds),
  listExtensionNotifications: (extensionId?: string): Promise<ExtensionNotificationItem[]> =>
    ipcRenderer.invoke('extension:notificationsList', extensionId),
  getExtensionNotificationSummary: (): Promise<ExtensionNotificationSummary> =>
    ipcRenderer.invoke('extension:notificationsSummary'),
  markExtensionNotificationsRead: (payload: {
    id?: string
    extensionId?: string
    all?: boolean
  }): Promise<{ changed: number }> =>
    ipcRenderer.invoke('extension:notificationsMarkRead', payload),
  clearExtensionNotifications: (extensionId?: string): Promise<{ removed: number }> =>
    ipcRenderer.invoke('extension:notificationsClear', extensionId),
  getExtensionRoutingSnapshot: (): Promise<ExtensionRoutingSnapshot> =>
    ipcRenderer.invoke('extension:routingSnapshot'),
  setExtensionRoutingEnabled: (enabled: boolean): Promise<ExtensionRoutingSnapshot> =>
    ipcRenderer.invoke('extension:routingSetEnabled', { enabled }),
  updateExtensionRoutingEntry: (payload: {
    extensionId: string
    mode?: ExtensionRoutingMode
    priority?: number
  }): Promise<ExtensionRoutingSnapshot> =>
    ipcRenderer.invoke('extension:routingUpdateEntry', payload),
  reorderExtensionRouting: (
    entries: Array<Pick<ExtensionRoutingEntry, 'extensionId' | 'mode' | 'priority'>>
  ): Promise<ExtensionRoutingSnapshot> =>
    ipcRenderer.invoke('extension:routingReorder', { entries }),
  resetExtensionRouting: (): Promise<ExtensionRoutingSnapshot> =>
    ipcRenderer.invoke('extension:routingReset'),
  listExtensionRoutingRecords: (limit?: number): Promise<ExtensionRouteRecord[]> =>
    ipcRenderer.invoke('extension:routingRecords', { limit }),
  clearExtensionRoutingRecords: (): Promise<{ cleared: true }> =>
    ipcRenderer.invoke('extension:routingClearRecords'),
  simulateExtensionRouting: (payload: {
    conversationId: string
    text: string
    mentionsMe: boolean
    type?: string
    ignoreScope?: boolean
  }): Promise<ExtensionRouteRecord> => ipcRenderer.invoke('extension:routingSimulate', payload),
  onExtensionChanged: (callback: (event: ExtensionChangedEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: ExtensionChangedEvent): void =>
      callback(payload)
    ipcRenderer.on('extension:changed', listener)
    return () => ipcRenderer.removeListener('extension:changed', listener)
  },
  onGroupExitMonitorState: (callback: (state: GroupExitMonitorState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: GroupExitMonitorState): void =>
      callback(state)
    ipcRenderer.on('group-exit-monitor:state', listener)
    return () => ipcRenderer.removeListener('group-exit-monitor:state', listener)
  },
  search: (keyword: string) => ipcRenderer.invoke('db:search', keyword),
  searchKnowledge: (request: KnowledgeSearchIpcRequest): Promise<KnowledgeSearchIpcResult> =>
    ipcRenderer.invoke('knowledge:search', request),
  runAiSearch: (request: AiSearchPipelineRequest): Promise<AiSearchPipelineResult> =>
    ipcRenderer.invoke('ai-search:run', request),
  cancelAiSearch: (requestId: string): Promise<AiSearchCancelResult> =>
    ipcRenderer.invoke('ai-search:cancel', requestId),
  onAiSearchProgress: (callback: (progress: AiSearchProgressEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: AiSearchProgressEvent): void =>
      callback(progress)
    ipcRenderer.on('ai-search:progress', listener)
    return () => ipcRenderer.removeListener('ai-search:progress', listener)
  },
  getAskWechatConfig: (): Promise<AskWechatConfig> => ipcRenderer.invoke('ask-wechat:getConfig'),
  runAskWechatQuery: (request: AskWechatQueryRequest): Promise<AskWechatQueryResult> =>
    ipcRenderer.invoke('ask-wechat:query', request),
  /**
   * 订阅「问问微信」的真实进度事件。
   *
   * 事件带 requestId：UI 必须只认自己那一次请求，否则用户连问两次时阶段文案会串台。
   */
  onAskWechatProgress: (callback: (requestId: string, event: QueryAgentProgressEvent) => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      requestId: string,
      progress: QueryAgentProgressEvent
    ): void => callback(requestId, progress)
    ipcRenderer.on('ask-wechat:progress', listener)
    return () => ipcRenderer.removeListener('ask-wechat:progress', listener)
  },
  forgetAskWechatConversation: (): Promise<void> =>
    ipcRenderer.invoke('ask-wechat:forgetConversation'),
  getKnowledgeStatus: (): Promise<KnowledgeRuntimeStatus> =>
    ipcRenderer.invoke('knowledge:getStatus'),
  startKnowledgeIndex: (): Promise<KnowledgeRuntimeStatus> =>
    ipcRenderer.invoke('knowledge:startIndex'),
  /**
   * 取消正在跑的索引 pass。返回 `cancelled: false` 表示请求时已经没有可取消的任务
   * （例如刚好自己跑完了）——UI 必须如实反映，而不是无条件显示"已取消"。
   */
  cancelKnowledgeIndex: (): Promise<{ cancellable: boolean; cancelled: boolean }> =>
    ipcRenderer.invoke('knowledge:cancelIndex'),
  onKnowledgeStatus: (callback: (status: KnowledgeRuntimeStatus) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: KnowledgeRuntimeStatus): void =>
      callback(status)
    ipcRenderer.on('knowledge:status', listener)
    return () => ipcRenderer.removeListener('knowledge:status', listener)
  },
  /** 立即返回已知快照，未知项由 `onConversationMessageCounts` 补齐；null 是未知不是 0。 */
  getConversationMessageCounts: (
    conversationIds: string[]
  ): Promise<ConversationMessageCountSnapshot> =>
    ipcRenderer.invoke('knowledge:getConversationCounts', conversationIds),
  cancelConversationMessageCounts: (): Promise<void> =>
    ipcRenderer.invoke('knowledge:cancelConversationCounts'),
  getKnowledgeIndexScope: (): Promise<KnowledgeIndexScope> =>
    ipcRenderer.invoke('knowledge:getIndexScope'),
  setKnowledgeIndexScope: (scope: KnowledgeIndexScope): Promise<KnowledgeIndexScope> =>
    ipcRenderer.invoke('knowledge:setIndexScope', scope),
  onConversationMessageCounts: (callback: (entries: ConversationMessageCountEntry[]) => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      entries: ConversationMessageCountEntry[]
    ): void => callback(entries)
    ipcRenderer.on('knowledge:conversationCounts', listener)
    return () => ipcRenderer.removeListener('knowledge:conversationCounts', listener)
  },
  aiChat: (messages: { role: string; content: string }[], options?: AIChatRequestOptions) =>
    ipcRenderer.invoke('ai:chat', messages, options),
  listAIProviders: () => ipcRenderer.invoke('ai:listProviders'),
  getAIRuntimeConfig: () => ipcRenderer.invoke('ai:getRuntimeConfig'),
  getAIVisionRuntimeConfig: () => ipcRenderer.invoke('ai:getVisionRuntimeConfig'),
  getAiSearchProviderStatus: (): Promise<AiSearchProviderStatus> =>
    ipcRenderer.invoke('ai-search:getProviderStatus'),
  authorizeAiSearchExternalProvider: (
    request: AiSearchExternalAuthorizationRequest
  ): Promise<AiSearchExternalAuthorizationResult> =>
    ipcRenderer.invoke('ai-search:authorizeExternalProvider', request),
  saveAIProvider: (provider: AIProviderConfig) => ipcRenderer.invoke('ai:saveProvider', provider),
  deleteAIProvider: (providerId: string) => ipcRenderer.invoke('ai:deleteProvider', providerId),
  setDefaultAIProvider: (providerId: string) =>
    ipcRenderer.invoke('ai:setDefaultProvider', providerId),
  testAIProvider: (providerId: string) => ipcRenderer.invoke('ai:testProvider', providerId),
  testAIVision: (request: AIVisionTestRequest) => ipcRenderer.invoke('ai:testVision', request),
  migrateLegacyAIConfig: (config: LegacyAIConfig) => ipcRenderer.invoke('ai:migrateLegacy', config),
  getTextToSpeechSettings: () => ipcRenderer.invoke('tts:getSettings'),
  saveTextToSpeechSettings: (request: SaveTextToSpeechSettingsRequest) =>
    ipcRenderer.invoke('tts:saveSettings', request),
  listTextToSpeechVoices: (request?: ListTextToSpeechVoicesRequest) =>
    ipcRenderer.invoke('tts:listVoices', request),
  synthesizeTextToSpeech: (request: SynthesizeTextToSpeechRequest) =>
    ipcRenderer.invoke('tts:synthesize', request),
  removeGeneratedTextToSpeechAudio: (filePath: string) =>
    ipcRenderer.invoke('tts:removeGeneratedAudio', filePath),
  openFishAudioApiKeys: () => ipcRenderer.invoke('tts:openApiKeys'),
  copyImage: (base64String) => ipcRenderer.invoke('copy-image', base64String),
  getVoiceData: (sessionId: string, localId: number, createTime: number, svrId?: string | number) =>
    ipcRenderer.invoke('db:getVoiceData', sessionId, localId, createTime, svrId),
  showVoiceSourceContextMenu: (reference: VoiceMessageReference) =>
    ipcRenderer.invoke('voice:showSourceContextMenu', reference),
  getVoiceModelStatus: (): Promise<VoiceModelStatus> => ipcRenderer.invoke('voice:getModelStatus'),
  downloadVoiceModel: (): Promise<VoiceModelDownloadResult> =>
    ipcRenderer.invoke('voice:downloadModel'),
  cancelVoiceModelDownload: (): Promise<{ success: boolean }> =>
    ipcRenderer.invoke('voice:cancelModelDownload'),
  removeVoiceModel: (): Promise<VoiceModelStatus> => ipcRenderer.invoke('voice:removeModel'),
  openVoiceModelDirectory: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('voice:openModelDirectory'),
  recognizeVoice: (
    reference: VoiceMessageReference,
    options?: { force?: boolean }
  ): Promise<VoiceRecognitionResult> => ipcRenderer.invoke('voice:recognize', reference, options),
  getVoiceTranscriptSnapshot: (
    reference: VoiceMessageReference
  ): Promise<VoiceTranscriptSnapshot> =>
    ipcRenderer.invoke('voice:getTranscriptSnapshot', reference),
  cancelVoiceRecognition: (reference: VoiceMessageReference): Promise<{ success: boolean }> =>
    ipcRenderer.invoke('voice:cancelRecognition', reference),
  getVoiceBatchPreflight: (request: VoiceBatchRequest): Promise<VoiceBatchPreflight> =>
    ipcRenderer.invoke('voice:getBatchPreflight', request),
  getVoiceBatchConversationSummaries: (
    request: VoiceBatchRequest
  ): Promise<VoiceBatchConversationSummary[]> =>
    ipcRenderer.invoke('voice:getBatchConversationSummaries', request),
  getVoiceBatchProgress: (): Promise<VoiceBatchProgress | undefined> =>
    ipcRenderer.invoke('voice:getBatchProgress'),
  startVoiceBatch: (request: VoiceBatchRequest): Promise<VoiceBatchProgress> =>
    ipcRenderer.invoke('voice:startBatch', request),
  cancelVoiceBatch: (): Promise<{ success: boolean }> => ipcRenderer.invoke('voice:cancelBatch'),
  retryFailedVoiceBatch: (): Promise<VoiceBatchProgress> =>
    ipcRenderer.invoke('voice:retryFailedBatch'),
  onVoiceBatchProgress: (callback: (progress: VoiceBatchProgress) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: VoiceBatchProgress): void =>
      callback(progress)
    ipcRenderer.on('voice:batchProgress', listener)
    return () => ipcRenderer.removeListener('voice:batchProgress', listener)
  },
  onVoiceModelProgress: (callback: (status: VoiceModelProgressEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: VoiceModelProgressEvent): void =>
      callback(status)
    ipcRenderer.on('voice:modelProgress', listener)
    return () => ipcRenderer.removeListener('voice:modelProgress', listener)
  },
  parseMessage: (content: string, messageType: number) =>
    ipcRenderer.invoke('db:parseMessage', content, messageType),
  getImage: (
    imageMd5?: string,
    imageDatNameOrThumb?: string | boolean,
    sessionId?: string,
    options?: {
      force?: boolean
      preferThumbnail?: boolean
      priority?: number
      includeData?: boolean
    }
  ) => ipcRenderer.invoke('db:getImage', imageMd5, imageDatNameOrThumb, sessionId, options),
  getImageDebugInfo: (request: ImageDebugInfoRequest): Promise<ImageDebugInfoResult> =>
    ipcRenderer.invoke('image:getDebugInfo', request),
  /** 图片消息原始 XML。 */
  getImageMessageXml: (request: ImageMessageXmlRequest): Promise<ImageMessageXmlResult> =>
    ipcRenderer.invoke('image:getMessageXml', request),
  /** 触发微信进程下载图片原图并刷新缓存。 */
  downloadOriginalImage: (
    request: DownloadOriginalImageRequest
  ): Promise<DownloadOriginalImageResult> => ipcRenderer.invoke('image:downloadOriginal', request),
  /** 查询自动下载原图开关状态与发送能力门禁。 */
  getAutoDownloadOriginalImageStatus: (): Promise<AutoDownloadOriginalImageStatus> =>
    ipcRenderer.invoke('image:getAutoDownloadOriginalStatus'),
  /** 切换自动下载原图开关（开启时主进程强校验发送能力）。 */
  setAutoDownloadOriginalImage: (enabled: boolean): Promise<SetAutoDownloadOriginalImageResult> =>
    ipcRenderer.invoke('image:setAutoDownloadOriginal', enabled),
  /** 切换自动下载视频开关（开启时主进程强校验发送能力）。 */
  setAutoDownloadVideo: (enabled: boolean): Promise<SetAutoDownloadOriginalImageResult> =>
    ipcRenderer.invoke('image:setAutoDownloadVideo', enabled),
  /** 切换自动下载文件开关（开启时主进程强校验发送能力）。 */
  setAutoDownloadFile: (enabled: boolean): Promise<SetAutoDownloadOriginalImageResult> =>
    ipcRenderer.invoke('image:setAutoDownloadFile', enabled),
  /** 保存自动下载原图的群聊/联系人过滤范围。 */
  setAutoDownloadOriginalImageScope: (
    scope: AutoDownloadOriginalImageScope
  ): Promise<SetAutoDownloadOriginalImageResult> =>
    ipcRenderer.invoke('image:setAutoDownloadOriginalScope', scope),
  /** 订阅后台自动下载原图完成事件，实时升级已渲染的图片气泡。 */
  onOriginalImageDownloaded: (
    callback: (event: OriginalImageDownloadedEvent) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: OriginalImageDownloadedEvent) =>
      callback(payload)
    ipcRenderer.on('image:originalDownloaded', listener)
    return () => ipcRenderer.removeListener('image:originalDownloaded', listener)
  },
  /** 订阅后台自动下载视频完成事件，实时更新已渲染的视频气泡。 */
  onVideoDownloaded: (callback: (event: VideoDownloadedEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: VideoDownloadedEvent) =>
      callback(payload)
    ipcRenderer.on('video:downloaded', listener)
    return () => ipcRenderer.removeListener('video:downloaded', listener)
  },
  /** 订阅后台自动下载文件完成事件，实时更新已渲染的文件气泡。 */
  onFileDownloaded: (callback: (event: FileDownloadedEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: FileDownloadedEvent) =>
      callback(payload)
    ipcRenderer.on('file:downloaded', listener)
    return () => ipcRenderer.removeListener('file:downloaded', listener)
  },
  /** 触发微信进程下载聊天视频并刷新本地视频索引。 */
  downloadVideo: (request: DownloadVideoRequest): Promise<DownloadVideoResult> =>
    ipcRenderer.invoke('video:download', request),
  resolveFile: (request: ResolveFileRequest): Promise<ResolveFileResult> =>
    ipcRenderer.invoke('file:resolve', request),
  downloadFile: (request: DownloadFileRequest): Promise<DownloadFileResult> =>
    ipcRenderer.invoke('file:download', request),
  openLocalFile: (filePath: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('file:open', filePath),
  revealLocalFile: (filePath: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('file:reveal', filePath),
  getVideo: (
    hashes: string[],
    options?: {
      createTime?: number
      byteLength?: number
      duration?: number
      width?: number
      height?: number
    }
  ) => ipcRenderer.invoke('db:getVideo', hashes, options),
  getSticker: (cdnUrl?: string, md5?: string) => ipcRenderer.invoke('db:getSticker', cdnUrl, md5),
  startExport: (request: ExportRequest) => ipcRenderer.invoke('export:start', request),
  cancelExport: (jobId: string) => ipcRenderer.invoke('export:cancel', jobId),
  revealExport: (path: string) => ipcRenderer.invoke('export:reveal', path),
  selectExportDirectory: () => ipcRenderer.invoke('export:selectDirectory'),
  onExportProgress: (callback: (progress: ExportJobProgress) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: ExportJobProgress): void =>
      callback(progress)
    ipcRenderer.on('export:progress', listener)
    return () => ipcRenderer.removeListener('export:progress', listener)
  },
  exportGroupReport: (request: GroupReportExportRequest) =>
    ipcRenderer.invoke('report:export', request),
  generateReportViaEngine: (request: ReportEngineGenerateRequest) =>
    ipcRenderer.invoke('report:generateEngine', request),
  cancelReportGeneration: (runId: string) => ipcRenderer.invoke('report:cancelEngine', runId),
  exportReportV2: (payload: {
    document: import('../shared/report-v2').ReportDocumentV2
    themeId?: import('../shared/report-v2').ReportV2ThemeId
    showRepoUrlInFooter?: boolean
  }) => ipcRenderer.invoke('report:exportV2', payload),
  switchGeneratedReportThemeV2: (payload: {
    reportId: string
    themeId: import('../shared/report-v2').ReportV2ThemeId
    showRepoUrlInFooter?: boolean
  }) => ipcRenderer.invoke('report:switchThemeV2', payload),
  onReportGenerationProgress: (callback: (progress: ReportEngineProgressEvent) => void) => {
    const listener = (_: Electron.IpcRendererEvent, progress: ReportEngineProgressEvent): void =>
      callback(progress)
    ipcRenderer.on('report:generationProgress', listener)
    return () => ipcRenderer.removeListener('report:generationProgress', listener)
  },
  getReportConfigStore: () => ipcRenderer.invoke('report:getConfigStore'),
  saveLastUsedReportConfig: (config: Partial<ReportGenerationConfig>) =>
    ipcRenderer.invoke('report:saveLastUsedConfig', config),
  saveReportPreset: (input: {
    id?: string
    name: string
    description?: string
    config: Partial<ReportGenerationConfig>
  }) => ipcRenderer.invoke('report:savePreset', input),
  deleteReportPreset: (presetId: string) => ipcRenderer.invoke('report:deletePreset', presetId),
  setReportGroupBinding: (input: {
    groupId: string
    groupName?: string
    presetId?: string | null
    config?: Partial<ReportGenerationConfig> | null
  }) => ipcRenderer.invoke('report:setGroupBinding', input),
  exportGroupReportSnapshot: (request: GroupReportRenderSnapshotExportRequest) =>
    ipcRenderer.invoke('report:exportSnapshot', request),
  listReportTemplates: () => ipcRenderer.invoke('report-template:list'),
  installReportTemplate: (packagePath: string): Promise<ReportTemplateOperationResult> =>
    ipcRenderer.invoke('report-template:install', packagePath),
  uninstallReportTemplate: (id: string, version: string): Promise<ReportTemplateOperationResult> =>
    ipcRenderer.invoke('report-template:uninstall', id, version),
  listReportTemplateCatalog: (): Promise<ReportTemplateCatalogResult> =>
    ipcRenderer.invoke('report-template-market:list'),
  installReportTemplateFromCatalog: (
    id: string,
    version: string
  ): Promise<ReportTemplateCatalogInstallResult> =>
    ipcRenderer.invoke('report-template-market:install', id, version),
  prepareGeneratedReportTemplateSwitch: (reportId: string) =>
    ipcRenderer.invoke('report:prepareTemplateSwitch', { reportId }),
  listGeneratedReports: () => ipcRenderer.invoke('report:listGenerated'),
  saveGeneratedReport: (request: SaveGeneratedReportRequest) =>
    ipcRenderer.invoke('report:saveGenerated', request),
  updateGeneratedReportTemplate: (request: UpdateGeneratedReportTemplateRequest) =>
    ipcRenderer.invoke('report:updateGeneratedTemplate', request),
  deleteGeneratedReport: (reportId: string) =>
    ipcRenderer.invoke('report:deleteGenerated', reportId),
  revealGroupReport: (filePath: string) => ipcRenderer.invoke('report:reveal', filePath),
  getWechatShareConfig: () => ipcRenderer.invoke('wechat-share:getConfig'),
  saveWechatShareConfig: (config: WechatShareServiceConfig) =>
    ipcRenderer.invoke('wechat-share:saveConfig', config),
  publishWechatShareCard: (request: PublishWechatShareCardRequest) =>
    ipcRenderer.invoke('wechat-share:publish', request),
  getSavedDbKey: (accountRoot: string) => ipcRenderer.invoke('key:getSavedDbKey', accountRoot),
  getDatabaseKeyEnvironment: () => ipcRenderer.invoke('key:getEnvironment'),
  readDatabaseKeyClipboard: () => ipcRenderer.invoke('key:readClipboardDbKey'),
  installIntelMacKeyRuntime: () => ipcRenderer.invoke('key:installIntelMacRuntime'),
  autoGetDbKey: (accountRoot: string, options?: { save?: boolean }) =>
    ipcRenderer.invoke('key:autoGetDbKey', accountRoot, options),
  autoGetImageKey: (options?: { save?: boolean }) =>
    ipcRenderer.invoke('key:autoGetImageKey', options),
  getImageKeyConfig: () => ipcRenderer.invoke('image:getConfig'),
  getImageDecryptionStatus: () => ipcRenderer.invoke('image:getStatus'),
  selectImageDecoder: (): Promise<ImageDecoderSelectionResult> =>
    ipcRenderer.invoke('image:selectDecoder'),
  getImageDecoderStatus: (): Promise<ImageDecoderStatus> =>
    ipcRenderer.invoke('image:getDecoderStatus'),
  openImageDecoderDownload: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('image:openDecoderDownload'),
  saveImageKeyConfig: (request) => ipcRenderer.invoke('image:saveConfig', request),
  testImageDecryption: (request) => ipcRenderer.invoke('image:testConfig', request),
  clearImageKeyConfig: () => ipcRenderer.invoke('image:clearConfig'),
  pasteAndSaveDbKey: (accountRoot: string) =>
    ipcRenderer.invoke('key:pasteAndSaveDbKey', accountRoot),
  saveDbKey: (accountRoot: string, key: string) =>
    ipcRenderer.invoke('key:saveDbKey', accountRoot, key),
  clearSavedDbKey: (accountRoot: string) => ipcRenderer.invoke('key:clearSavedDbKey', accountRoot),
  onWcdbChange: (callback: (payload: { type: string; json: string }) => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { type: string; json: string }
    ): void => callback(payload)
    ipcRenderer.on('wcdb-change', listener)
    return () => ipcRenderer.removeListener('wcdb-change', listener)
  },
  onDbKeyStatus: (callback: (payload: { message: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { message: string }): void =>
      callback(payload)
    ipcRenderer.on('key:dbKeyStatus', listener)
    return () => ipcRenderer.removeListener('key:dbKeyStatus', listener)
  },
  onImageKeyStatus: (callback: (payload: { message: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { message: string }): void =>
      callback(payload)
    ipcRenderer.on('key:imageKeyStatus', listener)
    return () => ipcRenderer.removeListener('key:imageKeyStatus', listener)
  },
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  getSelf: () => ipcRenderer.invoke('settings:getSelf'),
  testConnection: (key: string, accountRoot?: string) =>
    ipcRenderer.invoke('db:testConnection', key, accountRoot),
  reopenWithRoot: (accountRoot: string) => ipcRenderer.invoke('db:reopenWithRoot', accountRoot),
  selectDbRoot: () => ipcRenderer.invoke('settings:selectDbRoot'),
  openAccountRoot: () => ipcRenderer.invoke('settings:openAccountRoot'),
  disconnectDb: (options?: { closeNative?: boolean }) =>
    ipcRenderer.invoke('db:disconnect', options),
  apiStatus: () => ipcRenderer.invoke('api:getStatus'),
  apiTokenStatus: () => ipcRenderer.invoke('api:tokenStatus'),
  revealApiToken: () => ipcRenderer.invoke('api:revealToken'),
  copyApiToken: () => ipcRenderer.invoke('api:copyToken'),
  rotateApiToken: () => ipcRenderer.invoke('api:rotateToken'),
  apiStart: (host?: string, port?: number) => ipcRenderer.invoke('api:start', host, port),
  apiStop: () => ipcRenderer.invoke('api:stop'),
  apiToggle: (enabled: boolean) => ipcRenderer.invoke('api:toggle', enabled),
  getReaderSkillStatus: () => ipcRenderer.invoke('api:skillStatus'),
  readReaderSkill: () => ipcRenderer.invoke('api:readSkill'),
  revealReaderSkill: () => ipcRenderer.invoke('api:revealSkill'),
  openReaderSkillGithub: () => ipcRenderer.invoke('api:openSkillGithub'),
  testLocalApiRequest: (request) => ipcRenderer.invoke('api:testLocalRequest', request),
  copyLocalApiCurl: (request) => ipcRenderer.invoke('api:copyCurl', request),
  copyText: (text: string) => ipcRenderer.invoke('api:copyText', text),
  // ============================================================
  // AI 图片理解基础设施(ImageInsightService)
  // ============================================================
  imageListCandidates: (
    query: ImageCandidateQuery
  ): Promise<{
    success: boolean
    candidates: ImageCandidate[]
    error?: string
  }> => ipcRenderer.invoke('image:listCandidates', query),
  imageAnalyze: (request: ImageAnalysisRequest): Promise<ImageAnalysisResponse> =>
    ipcRenderer.invoke('image:analyze', request),
  getImageInsight: (imageHash: string): Promise<{ success: boolean; insight?: ImageInsight }> =>
    ipcRenderer.invoke('image:getInsight', imageHash),
  listImageInsights: (
    sessionId: string,
    limit?: number
  ): Promise<{ success: boolean; insights: ImageInsight[] }> =>
    ipcRenderer.invoke('image:listInsights', sessionId, limit),
  // 本地图片文字识别（System OCR，本地 Runtime，非 AI Provider）
  getSystemOcrCapability: (): Promise<SystemOcrCapability> =>
    ipcRenderer.invoke('system-ocr:getCapability'),
  recognizeLocalImageText: (request: SystemOcrRequest): Promise<SystemOcrResult> =>
    ipcRenderer.invoke('system-ocr:recognize', request),

  // 图片文字索引（微信图片 → 本地解密 → System OCR → 派生文本 → Knowledge）
  getImageTextIndexStatus: (): Promise<ImageTextIndexStatus> =>
    ipcRenderer.invoke('image-text-index:getStatus'),
  /** 点击索引前的快速统计（SQL COUNT，不解密图片）。 */
  countImageMessages: (sinceMs?: number): Promise<ImageTextIndexCountResult> =>
    ipcRenderer.invoke('image-text-index:count', sinceMs),
  startImageTextIndex: (
    options?: ImageTextIndexStartOptions
  ): Promise<{ started: boolean; state: string }> =>
    ipcRenderer.invoke('image-text-index:start', options),
  pauseImageTextIndex: (): Promise<{ paused: boolean; state: string }> =>
    ipcRenderer.invoke('image-text-index:pause'),
  resumeImageTextIndex: (
    options?: ImageTextIndexStartOptions
  ): Promise<{ started: boolean; state: string }> =>
    ipcRenderer.invoke('image-text-index:resume', options),
  cancelImageTextIndex: (): Promise<{ cancellable: boolean; cancelled: boolean }> =>
    ipcRenderer.invoke('image-text-index:cancel'),
  clearImageTextIndex: (): Promise<{ removed: boolean; removedBytes: number }> =>
    ipcRenderer.invoke('image-text-index:clear'),
  /** 只重置失败记录（成功记录与其它数据不动），供"修好代码后重跑"。 */
  resetImageTextIndexFailures: (): Promise<{ reset: number }> =>
    ipcRenderer.invoke('image-text-index:resetFailures'),
  /**
   * 派生索引修复：只重建 Knowledge 里的图片派生条目与 FTS。
   *
   * 已有的 OCR 结果（L1）一条都不动 —— 修复索引问题永远不该让几万张图片重算。
   */
  repairImageTextIndex: (): Promise<ImageTextIndexRepairResult> =>
    ipcRenderer.invoke('image-text-index:repair'),
  onImageTextIndexStatus: (callback: (status: ImageTextIndexStatus) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: ImageTextIndexStatus): void =>
      callback(status)
    ipcRenderer.on('image-text-index:status', listener)
    return () => ipcRenderer.removeListener('image-text-index:status', listener)
  },
  getPersonalWechatSenderStatus: (): Promise<PersonalWechatSenderStatus> =>
    ipcRenderer.invoke('wechat-personal:getStatus'),
  getMacLicenseStatus: (): Promise<MacLicenseStatus> =>
    ipcRenderer.invoke('wechat-personal:getMacLicenseStatus'),
  getMacSendRuntimeAvailability: (): Promise<MacWechatSendRuntimeAvailabilityResult> =>
    ipcRenderer.invoke('wechat-personal:getMacSendRuntimeAvailability'),
  startMacSendRuntime: (): Promise<MacWechatRuntimeSnapshot> =>
    ipcRenderer.invoke('wechat-personal:startMacSendRuntime'),
  listMacWechatResidualProcesses: (): Promise<MacWechatResidualProcess[]> =>
    ipcRenderer.invoke('wechat-personal:listMacResidualProcesses'),
  cleanupMacWechatResidualProcesses: (
    targets: Array<Pick<MacWechatResidualProcess, 'pid' | 'confirmationToken'>>
  ): Promise<MacWechatResidualCleanupResult> =>
    ipcRenderer.invoke('wechat-personal:cleanupMacResidualProcesses', targets),
  refreshMacLicense: (): Promise<MacLicenseStatus> =>
    ipcRenderer.invoke('wechat-personal:refreshMacLicense'),
  getPersonalWechatSendCapability: (): Promise<PersonalWechatSendCapability> =>
    ipcRenderer.invoke('wechat-personal:getSendCapability'),
  checkPersonalWechatSenderStatus: (port?: string): Promise<PersonalWechatSenderStatus> =>
    ipcRenderer.invoke('wechat-personal:checkStatus', port),
  checkPersonalWechatVoiceEncodingEnvironment:
    (): Promise<PersonalWechatVoiceEncodingEnvironment> =>
      ipcRenderer.invoke('wechat-personal:checkVoiceEnvironment'),
  installPersonalWechatPilk: (): Promise<PersonalWechatVoiceEncodingEnvironmentResult> =>
    ipcRenderer.invoke('wechat-personal:installPilk'),
  openPersonalWechatVoicePythonDownload: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('wechat-personal:openVoicePythonDownload'),
  openPersonalWechatVoiceFfmpegDownload: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('wechat-personal:openVoiceFfmpegDownload'),
  rebindPersonalWechatSender: (): Promise<PersonalWechatSenderStatus> =>
    ipcRenderer.invoke('wechat-personal:rebind'),
  sendGeneratedTtsVoice: (
    request: PersonalWechatGeneratedTtsVoiceRequest
  ): Promise<PersonalWechatGeneratedTtsVoiceResult> =>
    ipcRenderer.invoke('wechat-personal:sendGeneratedTtsVoice', request),
  // 日报图片发送仍使用现有业务发送链路；普通聊天 Composer 不暴露此入口。
  sendPersonalWechatMessage: (
    request: PersonalWechatSendRequest
  ): Promise<PersonalWechatSendResult> => ipcRenderer.invoke('wechat-personal:send', request),
  selectPersonalWechatFile: (): Promise<{
    canceled: boolean
    path?: string
    name?: string
    size?: number
  }> => ipcRenderer.invoke('wechat-personal:selectFile'),
  /**
   * 定时日报（Automation 的 `scheduled_report` 规则类型）。
   *
   * 规则 CRUD 复用上面的 `automation:*` 通道；这里只暴露三块专属能力：
   * 立即执行、微信异常通知、旧执行记录只读存档。
   */
  runScheduledReportRule: (
    ruleId: string
  ): Promise<{ success: boolean; error?: string; data?: ScheduledRuleRunOutcome }> =>
    ipcRenderer.invoke('automation:runScheduledReportRule', ruleId),
  listScheduledReportLegacyExecutions: (ruleId?: string): Promise<ScheduledReportExecution[]> =>
    ipcRenderer.invoke('automation:listScheduledReportLegacyExecutions', ruleId),
  getScheduledReportNotificationSettings: (): Promise<ScheduledReportNotificationSettings> =>
    ipcRenderer.invoke('automation:getScheduledReportNotificationSettings'),
  getScheduledReportNotificationCapability: (): Promise<ScheduledReportNotificationCapability> =>
    ipcRenderer.invoke('automation:getScheduledReportNotificationCapability'),
  setScheduledReportNotificationEnabled: (
    enabled: boolean
  ): Promise<ScheduledReportNotificationSettingsResult> =>
    ipcRenderer.invoke('automation:setScheduledReportNotificationEnabled', enabled),
  testScheduledReportErrorNotification: (
    ruleId: string
  ): Promise<ScheduledReportResult<ScheduledReportNotification>> =>
    ipcRenderer.invoke('automation:testScheduledReportErrorNotification', ruleId),
  getPersonalWechatVoiceDiagnostic: (): Promise<PersonalWechatVoiceDiagnostic | null> =>
    ipcRenderer.invoke('wechat-personal:getVoiceDiagnostic'),
  getAgentHubStatus: () => ipcRenderer.invoke('agent-hub:getStatus'),
  getAgentHubLogs: () => ipcRenderer.invoke('agent-hub:getLogs'),
  clearAgentHubLogs: () => ipcRenderer.invoke('agent-hub:clearLogs'),
  startAgentHubLogin: () => ipcRenderer.invoke('agent-hub:startLogin'),
  cancelAgentHubLogin: () => ipcRenderer.invoke('agent-hub:cancelLogin'),
  reconnectAgentHub: () => ipcRenderer.invoke('agent-hub:reconnect'),
  disconnectAgentHub: () => ipcRenderer.invoke('agent-hub:disconnect'),
  selectAgentHubTestImage: () => ipcRenderer.invoke('agent-hub:selectTestImage'),
  getAgentHubConversations: () => ipcRenderer.invoke('agent-hub:getConversations'),
  getAgentHubConversation: (userId: string) =>
    ipcRenderer.invoke('agent-hub:getConversation', userId),
  clearAgentHubConversations: () => ipcRenderer.invoke('agent-hub:clearConversations'),
  onAgentHubConversation: (
    callback: (payload: {
      summary: AgentHubConversationSummary
      message: AgentHubConversationMessage
    }) => void
  ) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { summary: AgentHubConversationSummary; message: AgentHubConversationMessage }
    ): void => callback(payload)
    ipcRenderer.on('agent-hub:conversation', listener)
    return () => ipcRenderer.removeListener('agent-hub:conversation', listener)
  },
  onAgentHubConversationsCleared: (callback: () => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('agent-hub:conversationsCleared', listener)
    return () => ipcRenderer.removeListener('agent-hub:conversationsCleared', listener)
  },
  onAgentHubStatus: (callback: (status: AgentHubStatus) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: AgentHubStatus): void =>
      callback(status)
    ipcRenderer.on('agent-hub:status', listener)
    return () => ipcRenderer.removeListener('agent-hub:status', listener)
  },
  onAgentHubLog: (callback: (entry: AgentHubLogEntry) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, entry: AgentHubLogEntry): void =>
      callback(entry)
    ipcRenderer.on('agent-hub:log', listener)
    return () => ipcRenderer.removeListener('agent-hub:log', listener)
  }
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.api = api
}
