import { ElectronAPI } from '@electron-toolkit/preload'
import { Contact, Message, MessagesAroundResult } from '../shared/types'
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
import type {
  ExtensionChangedEvent,
  ExtensionPageRequest
} from '../shared/extensions/ipc'
import type {
  ExtensionInstallResult,
  ExtensionLogEntry,
  ExtensionNotificationItem,
  ExtensionNotificationSummary,
  ExtensionOperationResult,
  ExtensionPageDescriptor,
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
import {
  GroupReportExportRequest,
  GroupReportExportResult,
  GroupReportRenderSnapshotExportRequest
} from '../shared/group-report'
import type {
  ReportEngineGenerateRequest,
  ReportEngineGenerateResult,
  ReportEngineProgressEvent,
  ReportGenerationConfig,
  ReportPreset,
  ReportUserConfigStoreData
} from '../shared/report-v2'
import type {
  InstalledReportTemplate,
  ReportTemplateOperationResult
} from '../shared/report-template-package'
import type {
  ReportTemplateCatalogInstallResult,
  ReportTemplateCatalogResult
} from '../shared/report-template-market'
import { LocalApiTestRequest, LocalApiTestResponse } from '../shared/local-api-test'
import {
  DeleteGeneratedReportResult,
  ReportHistoryResult,
  SaveGeneratedReportRequest,
  SaveGeneratedReportResult,
  PrepareGeneratedReportTemplateSwitchResult,
  UpdateGeneratedReportTemplateRequest,
  UpdateGeneratedReportTemplateResult
} from '../shared/report-history'
import type {
  DatabaseKeyEnvironment,
  DatabaseInitResult,
  DatabaseKeyStorageResult,
  DatabaseKeyValidationResult,
  AccountDiscoveryResult
} from '../shared/database-key'
import type {
  ImageDecoderSelectionResult,
  ImageDecoderStatus,
  ImageDecryptionStatus,
  ImageDecryptionTestResult,
  ImageKeyConfigResult,
  SaveImageKeyRequest,
  TestImageDecryptionRequest
} from '../shared/image-decryption'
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
import type {
  AIChatRequestOptions,
  AiSearchExternalAuthorizationRequest,
  AiSearchExternalAuthorizationResult,
  AiSearchProviderStatus,
  AIConnectionTestResult,
  AIProviderConfig,
  AIProviderListResult,
  AIRuntimeModelConfig,
  AIVisionRuntimeConfig,
  AIVisionTestRequest,
  AIVisionTestResult,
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
import type { AgentHubActionResult, AgentHubLogEntry, AgentHubStatus } from '../shared/agent-hub'
import type {
  AgentHubConversation,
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
import type { MacLicenseStatus } from '../shared/personal-wechat-mac-license'
import type {
  MacWechatResidualCleanupResult,
  MacWechatResidualProcess,
  MacWechatRuntimeSnapshot,
  MacWechatSendRuntimeAvailabilityResult
} from '../shared/personal-wechat-mac-runtime'
import type { GroupMemberStatsQuery, GroupMemberStatsResult } from '../shared/group-stats'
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
import type { GroupExitMonitorEvent, GroupExitMonitorState } from '../shared/group-exit-monitor'
import type {
  AutomationExecution,
  AutomationRule,
  AutomationRuleDraft,
  AutomationStatusSummary,
  ScheduledRuleRunOutcome
} from '../shared/automation'
import type { ActionLogEntry } from '../shared/action-log'
import type {
  MsgInsertApplyResult,
  MsgInsertSwitchName,
  MsgInsertSwitchesSnapshot
} from '../shared/msg-insert-switch'
import type {
  AppUpdateCheckResult,
  AppUpdateInstallResult,
  AppUpdateOpenDownloadPageResult,
  AppUpdateState
} from '../shared/app-update'
import type { CacheClearScope, CacheSummary } from '../shared/cache'
import type {
  IndexStorageActionResult,
  IndexStoragePrepareOutcome,
  IndexStorageSelectDirectoryResult,
  IndexStorageSummary
} from '../shared/index-storage'
import type { ExportRequest, ExportJobProgress, ExportResult } from '../shared/export'
import type {
  VoiceBatchPreflight,
  VoiceBatchConversationSummary,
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
  PublishWechatShareCardResult,
  WechatShareServiceConfig,
  WechatShareServiceConfigResult
} from '../shared/wechat-share-card'
import type {
  ListTextToSpeechVoicesRequest,
  ListTextToSpeechVoicesResult,
  SaveTextToSpeechSettingsRequest,
  SynthesizeTextToSpeechRequest,
  SynthesizeTextToSpeechResult,
  TextToSpeechSettingsResult
} from '../shared/text-to-speech'

export type ParsedContent =
  | { type: 'text'; content: string }
  | { type: 'voice'; duration?: number }
  | { type: 'location'; poiname?: string; label?: string; lat: number; lng: number }
  | { type: 'card'; username: string; nickname: string; avatarUrl?: string }
  | {
      type: 'share'
      title: string
      des?: string
      url: string
      appname?: string
      typeVal?: string
    }
  | {
      type: 'miniProgram'
      title: string
      description?: string
      appName?: string
      iconUrl?: string
      thumbMd5?: string
      thumbDatName?: string
      thumbDataUrl?: string
    }
  | { type: 'redPacket'; title: string; description?: string; url?: string }
  | { type: 'voip'; duration?: number; status: string; roomType?: number }
  | { type: 'image'; md5?: string; datName?: string; aeskey?: string; encrypVer?: number }
  | {
      type: 'video'
      md5?: string
      newMd5?: string
      rawMd5?: string
      byteLength?: number
      duration?: number
      width?: number
      height?: number
    }
  | {
      type: 'sticker'
      md5?: string
      url?: string
      thumbUrl?: string
      encryptUrl?: string
      aeskey?: string
    }
  | {
      type: 'quote'
      title?: string
      content?: string
      sender?: string
      quotedContent?: string
      quotedSender?: string
      quotedType?: string
    }
  | { type: 'system'; content: string }
  | { type: 'unknown'; raw: string }

declare global {
  interface Window {
    electron: ElectronAPI
    api: {
      writeAppLog: (entry: AppLogEntry) => Promise<void>
      getAppLogPath: () => Promise<string>
      revealAppLog: () => Promise<void>
      getAppUpdateState: () => Promise<AppUpdateState>
      checkAppUpdate: () => Promise<AppUpdateCheckResult>
      confirmAppUpdateStartup: () => void
      cancelAppUpdate: () => Promise<void>
      downloadAppUpdate: () => Promise<AppUpdateCheckResult>
      installAppUpdate: () => Promise<AppUpdateInstallResult>
      openAppUpdateDownloadPage: () => Promise<AppUpdateOpenDownloadPageResult>
      getIgnoredUpdateVersion: () => Promise<string>
      setIgnoredUpdateVersion: (version: string | null) => Promise<string>
      onAppUpdateState: (callback: (state: AppUpdateState) => void) => () => void
      getCacheSummary: () => Promise<CacheSummary>
      clearCache: (scope: CacheClearScope) => Promise<CacheSummary>
      openKnowledgeDirectory: () => Promise<{ success: boolean; error?: string }>
      getIndexStorageSummary: () => Promise<IndexStorageSummary>
      chooseIndexStorageDirectory: () => Promise<IndexStorageSelectDirectoryResult>
      prepareIndexStorageMigration: (
        parentDirectory: string
      ) => Promise<IndexStoragePrepareOutcome>
      prepareIndexStorageRestoreDefault: () => Promise<IndexStoragePrepareOutcome>
      discardIndexStoragePlan: () => Promise<IndexStorageActionResult>
      restartForIndexStorageMigration: () => Promise<IndexStorageActionResult>
      cleanupIndexStorageSource: () => Promise<IndexStorageActionResult>
      rebindIndexStorage: () => Promise<IndexStorageActionResult>
      openIndexStorageDirectory: () => Promise<IndexStorageActionResult>
      initDb: (key: string, accountRoot: string) => Promise<boolean | DatabaseInitResult>
      discoverAccounts: (inputPath: string) => Promise<AccountDiscoveryResult>
      getBootstrapCache: () => Promise<{
        self?: { wxid: string; nickname: string; avatar?: string; accountRoot: string }
        contacts: Contact[]
        updatedAt: number
      } | null>
      getStartupCache: () => Promise<{
        self?: { wxid: string; nickname: string; avatar?: string; accountRoot: string }
        contacts: Contact[]
        updatedAt: number
      } | null>
      getContacts: (filter?: string) => Promise<Contact[]>
      getContactAvatars: (
        usernames: string[],
        options?: { refresh?: boolean }
      ) => Promise<Record<string, string>>
      getCachedMessages: (
        userMd5: string,
        startTime?: number,
        endTime?: number
      ) => Promise<Message[]>
      getCachedMessagePage: (
        userMd5: string,
        startTime?: number,
        endTime?: number
      ) => Promise<{
        hit: boolean
        messages: Message[]
        groupSnapshot?: {
          roomId: string
          memberCount: number
          members: {
            wxid: string
            nickname: string
            groupNickname: string
            wechatNickname: string
            remark: string
            avatar: string
          }[]
        }
      }>
      getMessages: (
        userMd5: string,
        startTime?: number,
        endTime?: number,
        options?: { limit?: number }
      ) => Promise<Message[]>
      getMessagesAround: (
        userMd5: string,
        messageId: string,
        anchorSeconds?: number,
        radiusSeconds?: number
      ) => Promise<MessagesAroundResult>
      getGroupSnapshot: (userMd5: string) => Promise<{
        roomId: string
        memberCount: number
        members: {
          wxid: string
          nickname: string
          groupNickname: string
          wechatNickname: string
          remark: string
          avatar: string
        }[]
      } | null>
      getGroupMemberStats: (request: GroupMemberStatsQuery) => Promise<GroupMemberStatsResult>
      getGroupExitMonitorState: () => Promise<GroupExitMonitorState>
      listGroupExitMonitorEvents: (query?: {
        roomId?: string
        sinceMs?: number
        untilMs?: number
        limit?: number
      }) => Promise<GroupExitMonitorEvent[]>
      setGroupExitMonitorEnabled: (enabled: boolean) => Promise<GroupExitMonitorState>
      /** 保存**监控范围**。通知配置已迁到「自动化 → 退群通知」。 */
      setGroupExitMonitorGroups: (roomIds: string[]) => Promise<GroupExitMonitorState>
      checkGroupExitMonitorNow: () => Promise<GroupExitMonitorState>
      clearGroupExitMonitorEvents: () => Promise<GroupExitMonitorState>
      markGroupExitMonitorRead: (readAt?: number) => Promise<GroupExitMonitorState>
      listWechatActionLogs: () => Promise<ActionLogEntry[]>
      getAutomationStatus: () => Promise<AutomationStatusSummary>
      listAutomationRules: () => Promise<AutomationRule[]>
      createAutomationRule: (draft: AutomationRuleDraft) => Promise<AutomationRule>
      updateAutomationRule: (
        id: string,
        draft: AutomationRuleDraft
      ) => Promise<AutomationRule | null>
      deleteAutomationRule: (id: string) => Promise<boolean>
      setAutomationRuleEnabled: (id: string, enabled: boolean) => Promise<AutomationRule | null>
      listAutomationExecutions: (query?: { limit?: number }) => Promise<AutomationExecution[]>
      clearAutomationExecutions: () => Promise<boolean>
      listAutomationGroups: () => Promise<Array<{ id: string; name: string }>>
      /** 保存「退群通知」规则（singleton upsert）。 */
      saveLeaveNotificationRule: (draft: AutomationRuleDraft) => Promise<AutomationRule>
      /** 「指定好友」的可选项；已在 main 侧过滤掉群聊 / 公众号 / 文件传输助手 / 自己。 */
      listSendableContacts: () => Promise<Array<{ id: string; name: string }>>
      /**
       * 微信消息插入开关：读取当前状态。
       *
       * 逐目标会话返回 desiredEnabled / effectiveEnabled —— 开关值写成功不等于
       * 功能真的生效（规则可能没装齐），界面不能只看前者。
       */
      getMsgInsertSwitches: () => Promise<MsgInsertSwitchesSnapshot>
      refreshMsgInsertSwitches: () => Promise<MsgInsertSwitchesSnapshot>
      /**
       * 微信消息插入开关：打开 / 关闭。
       *
       * 开的时候先补规则再写值；写入由一次性 helper 子进程完成，
       * 失败会带 failedShards / notReadyRooms 回来，不伪装成功。
       */
      setMsgInsertSwitch: (
        name: MsgInsertSwitchName,
        enabled: boolean
      ) => Promise<MsgInsertApplyResult>
      onGroupExitMonitorState: (callback: (state: GroupExitMonitorState) => void) => () => void
      search: (keyword: string) => Promise<string | null>
      searchKnowledge: (request: KnowledgeSearchIpcRequest) => Promise<KnowledgeSearchIpcResult>
      runAiSearch: (request: AiSearchPipelineRequest) => Promise<AiSearchPipelineResult>
      cancelAiSearch: (requestId: string) => Promise<AiSearchCancelResult>
      onAiSearchProgress: (callback: (progress: AiSearchProgressEvent) => void) => () => void
      getAskWechatConfig: () => Promise<AskWechatConfig>
      runAskWechatQuery: (request: AskWechatQueryRequest) => Promise<AskWechatQueryResult>
      onAskWechatProgress: (
        callback: (requestId: string, event: QueryAgentProgressEvent) => void
      ) => () => void
      forgetAskWechatConversation: () => Promise<void>
      getKnowledgeStatus: () => Promise<KnowledgeRuntimeStatus>
      getConversationActivity: () => Promise<Record<string, number>>
      getKnowledgeIndexScope: () => Promise<KnowledgeIndexScope>
      setKnowledgeIndexScope: (scope: KnowledgeIndexScope) => Promise<KnowledgeIndexScope>
      startKnowledgeIndex: () => Promise<KnowledgeRuntimeStatus>
      cancelKnowledgeIndex: () => Promise<{ cancellable: boolean; cancelled: boolean }>
      onKnowledgeStatus: (callback: (status: KnowledgeRuntimeStatus) => void) => () => void
      getConversationMessageCounts: (
        conversationIds: string[]
      ) => Promise<ConversationMessageCountSnapshot>
      cancelConversationMessageCounts: () => Promise<void>
      onConversationMessageCounts: (
        callback: (entries: ConversationMessageCountEntry[]) => void
      ) => () => void
      aiChat: (
        messages: { role: string; content: string }[],
        options?: AIChatRequestOptions
      ) => Promise<{
        success: boolean
        data?: string
        finishReason?: string
        usage?: {
          input?: number
          output?: number
          total?: number
          estimated?: boolean
        }
        error?: string
      }>
      listAIProviders: () => Promise<AIProviderListResult>
      getAIRuntimeConfig: () => Promise<AIRuntimeModelConfig>
      getAIVisionRuntimeConfig: () => Promise<AIVisionRuntimeConfig>
      getAiSearchProviderStatus: () => Promise<AiSearchProviderStatus>
      authorizeAiSearchExternalProvider: (
        request: AiSearchExternalAuthorizationRequest
      ) => Promise<AiSearchExternalAuthorizationResult>
      saveAIProvider: (provider: AIProviderConfig) => Promise<AIProviderListResult>
      deleteAIProvider: (providerId: string) => Promise<AIProviderListResult>
      setDefaultAIProvider: (providerId: string) => Promise<AIProviderListResult>
      testAIProvider: (providerId: string) => Promise<AIConnectionTestResult>
      testAIVision: (request: AIVisionTestRequest) => Promise<AIVisionTestResult>
      migrateLegacyAIConfig: (config: LegacyAIConfig) => Promise<AIProviderListResult>
      getTextToSpeechSettings: () => Promise<TextToSpeechSettingsResult>
      saveTextToSpeechSettings: (
        request: SaveTextToSpeechSettingsRequest
      ) => Promise<TextToSpeechSettingsResult>
      listTextToSpeechVoices: (
        request?: ListTextToSpeechVoicesRequest
      ) => Promise<ListTextToSpeechVoicesResult>
      synthesizeTextToSpeech: (
        request: SynthesizeTextToSpeechRequest
      ) => Promise<SynthesizeTextToSpeechResult>
      removeGeneratedTextToSpeechAudio: (
        filePath: string
      ) => Promise<{ success: boolean; error?: string }>
      openFishAudioApiKeys: () => Promise<{ success: boolean; error?: string }>
      copyImage: (base64String: string) => Promise<{ success: boolean; error?: string }>
      getVoiceData: (
        sessionId: string,
        localId: number,
        createTime: number,
        svrId?: string | number
      ) => Promise<{ success: boolean; data?: string; error?: string }>
      showVoiceSourceContextMenu: (
        reference: VoiceMessageReference
      ) => Promise<{ success: boolean; error?: string }>
      getVoiceModelStatus: () => Promise<VoiceModelStatus>
      downloadVoiceModel: () => Promise<VoiceModelDownloadResult>
      cancelVoiceModelDownload: () => Promise<{ success: boolean }>
      removeVoiceModel: () => Promise<VoiceModelStatus>
      openVoiceModelDirectory: () => Promise<{ success: boolean; error?: string }>
      recognizeVoice: (
        reference: VoiceMessageReference,
        options?: { force?: boolean }
      ) => Promise<VoiceRecognitionResult>
      getVoiceTranscriptSnapshot: (
        reference: VoiceMessageReference
      ) => Promise<VoiceTranscriptSnapshot>
      cancelVoiceRecognition: (reference: VoiceMessageReference) => Promise<{ success: boolean }>
      getVoiceBatchPreflight: (request: VoiceBatchRequest) => Promise<VoiceBatchPreflight>
      getVoiceBatchConversationSummaries: (
        request: VoiceBatchRequest
      ) => Promise<VoiceBatchConversationSummary[]>
      getVoiceBatchProgress: () => Promise<VoiceBatchProgress | undefined>
      startVoiceBatch: (request: VoiceBatchRequest) => Promise<VoiceBatchProgress>
      cancelVoiceBatch: () => Promise<{ success: boolean }>
      retryFailedVoiceBatch: () => Promise<VoiceBatchProgress>
      onVoiceBatchProgress: (callback: (progress: VoiceBatchProgress) => void) => () => void
      onVoiceModelProgress: (callback: (status: VoiceModelProgressEvent) => void) => () => void
      parseMessage: (content: string, messageType: number) => Promise<ParsedContent>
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
      ) => Promise<{
        success: boolean
        data?: string
        error?: string
        isThumb?: boolean
        filePath?: string
      }>
      getImageDebugInfo: (request: ImageDebugInfoRequest) => Promise<ImageDebugInfoResult>
      getImageMessageXml: (request: ImageMessageXmlRequest) => Promise<ImageMessageXmlResult>
      downloadOriginalImage: (
        request: DownloadOriginalImageRequest
      ) => Promise<DownloadOriginalImageResult>
      getAutoDownloadOriginalImageStatus: () => Promise<AutoDownloadOriginalImageStatus>
      setAutoDownloadOriginalImage: (
        enabled: boolean
      ) => Promise<SetAutoDownloadOriginalImageResult>
      setAutoDownloadVideo: (enabled: boolean) => Promise<SetAutoDownloadOriginalImageResult>
      setAutoDownloadFile: (enabled: boolean) => Promise<SetAutoDownloadOriginalImageResult>
      setAutoDownloadOriginalImageScope: (
        scope: AutoDownloadOriginalImageScope
      ) => Promise<SetAutoDownloadOriginalImageResult>
      onOriginalImageDownloaded: (
        callback: (event: OriginalImageDownloadedEvent) => void
      ) => () => void
      onVideoDownloaded: (callback: (event: VideoDownloadedEvent) => void) => () => void
      onFileDownloaded: (callback: (event: FileDownloadedEvent) => void) => () => void
      downloadVideo: (request: DownloadVideoRequest) => Promise<DownloadVideoResult>
      resolveFile: (request: ResolveFileRequest) => Promise<ResolveFileResult>
      downloadFile: (request: DownloadFileRequest) => Promise<DownloadFileResult>
      openLocalFile: (filePath: string) => Promise<{ success: boolean; error?: string }>
      revealLocalFile: (filePath: string) => Promise<{ success: boolean; error?: string }>
      getVideo: (
        hashes: string[],
        options?: {
          createTime?: number
          byteLength?: number
          duration?: number
          width?: number
          height?: number
        }
      ) => Promise<{ success: boolean; url?: string; poster?: string; error?: string }>
      getSticker: (
        cdnUrl?: string,
        md5?: string
      ) => Promise<{
        success: boolean
        data?: string
        error?: string
        failureCode?: import('../shared/sticker').StickerFailureCode
        httpStatus?: number
      }>
      startExport: (request: ExportRequest) => Promise<ExportResult>
      selectExportDirectory: () => Promise<{ canceled: boolean; path?: string }>
      cancelExport: (jobId: string) => Promise<{ success: boolean }>
      revealExport: (path: string) => Promise<{ success: boolean; error?: string }>
      onExportProgress: (callback: (progress: ExportJobProgress) => void) => () => void
      exportGroupReport: (request: GroupReportExportRequest) => Promise<GroupReportExportResult>
      generateReportViaEngine?: (
        request: ReportEngineGenerateRequest
      ) => Promise<ReportEngineGenerateResult>
      cancelReportGeneration?: (runId: string) => Promise<{ success: boolean; cancelled: boolean }>
      exportReportV2?: (payload: {
        document: import('../shared/report-v2').ReportDocumentV2
        themeId?: import('../shared/report-v2').ReportV2ThemeId
        showRepoUrlInFooter?: boolean
      }) => Promise<GroupReportExportResult>
      switchGeneratedReportThemeV2?: (payload: {
        reportId: string
        themeId: import('../shared/report-v2').ReportV2ThemeId
        showRepoUrlInFooter?: boolean
      }) => Promise<UpdateGeneratedReportTemplateResult>
      onReportGenerationProgress?: (
        callback: (progress: ReportEngineProgressEvent) => void
      ) => () => void
      getReportConfigStore?: () => Promise<{
        success: boolean
        data?: ReportUserConfigStoreData
        error?: string
      }>
      saveLastUsedReportConfig?: (config: Partial<ReportGenerationConfig>) => Promise<{
        success: boolean
        data?: ReportUserConfigStoreData
        error?: string
      }>
      saveReportPreset?: (input: {
        id?: string
        name: string
        description?: string
        config: Partial<ReportGenerationConfig>
      }) => Promise<{
        success: boolean
        data?: ReportUserConfigStoreData
        preset?: ReportPreset
        error?: string
      }>
      deleteReportPreset?: (presetId: string) => Promise<{
        success: boolean
        data?: ReportUserConfigStoreData
        error?: string
      }>
      setReportGroupBinding?: (input: {
        groupId: string
        groupName?: string
        presetId?: string | null
        config?: Partial<ReportGenerationConfig> | null
      }) => Promise<{
        success: boolean
        data?: ReportUserConfigStoreData
        error?: string
      }>
      exportGroupReportSnapshot: (
        request: GroupReportRenderSnapshotExportRequest
      ) => Promise<GroupReportExportResult>
      listReportTemplates: () => Promise<InstalledReportTemplate[]>
      installReportTemplate: (packagePath: string) => Promise<ReportTemplateOperationResult>
      uninstallReportTemplate: (
        id: string,
        version: string
      ) => Promise<ReportTemplateOperationResult>
      listReportTemplateCatalog: () => Promise<ReportTemplateCatalogResult>
      installReportTemplateFromCatalog: (
        id: string,
        version: string
      ) => Promise<ReportTemplateCatalogInstallResult>
      prepareGeneratedReportTemplateSwitch: (
        reportId: string
      ) => Promise<PrepareGeneratedReportTemplateSwitchResult>
      listGeneratedReports: () => Promise<ReportHistoryResult>
      saveGeneratedReport: (
        request: SaveGeneratedReportRequest
      ) => Promise<SaveGeneratedReportResult>
      updateGeneratedReportTemplate: (
        request: UpdateGeneratedReportTemplateRequest
      ) => Promise<UpdateGeneratedReportTemplateResult>
      deleteGeneratedReport: (reportId: string) => Promise<DeleteGeneratedReportResult>
      revealGroupReport: (filePath: string) => Promise<{ success: boolean; error?: string }>
      getWechatShareConfig: () => Promise<WechatShareServiceConfigResult>
      saveWechatShareConfig: (
        config: WechatShareServiceConfig
      ) => Promise<WechatShareServiceConfigResult>
      publishWechatShareCard: (
        request: PublishWechatShareCardRequest
      ) => Promise<PublishWechatShareCardResult>
      getSavedDbKey: (accountRoot: string) => Promise<DatabaseKeyStorageResult>
      getDatabaseKeyEnvironment: () => Promise<DatabaseKeyEnvironment>
      readDatabaseKeyClipboard: () => Promise<{
        success: boolean
        value?: string
        error?: string
      }>
      installIntelMacKeyRuntime: () => Promise<{
        success: boolean
        error?: string
        code?: string
      }>
      autoGetDbKey: (
        accountRoot: string,
        options?: { save?: boolean }
      ) => Promise<{
        success: boolean
        key?: string
        error?: string
        code?: string
        saved?: boolean
        warning?: string
        details?: string[]
      }>
      autoGetImageKey: (options?: { save?: boolean }) => Promise<{
        success: boolean
        xorKey?: number
        aesKey?: string
        verified?: boolean
        error?: string
        imageXorKey?: string
        imageAesKey?: string
        settings?: {
          dbRoot: string
          apiEnabled: boolean
          apiHost: string
          apiPort: number
          imageKeyRoot: string
          ffmpegPath: string
          recallProtectionEnabled: boolean
          debugEnabled: boolean
          autoLogin: boolean
          autoLoginPreferenceSet: boolean
          appearanceTheme: 'system' | 'light' | 'dark'
          compactMode: boolean
          showStartupProgress: boolean
          closeAction: 'ask' | 'tray' | 'quit'
          ttsSelectedVoiceId: string
          ttsModel: import('../shared/text-to-speech').TextToSpeechModel
          windowsWechatPort: string
          autoDownloadOriginalImage?: boolean
          autoDownloadVideo?: boolean
          autoDownloadFile?: boolean
          reportImagePostfixText: string
          imageXorKey: string
          imageAesKey: string
        }
      }>
      getImageKeyConfig: () => Promise<ImageKeyConfigResult>
      getImageDecryptionStatus: () => Promise<ImageDecryptionStatus>
      selectImageDecoder: () => Promise<ImageDecoderSelectionResult>
      getImageDecoderStatus: () => Promise<ImageDecoderStatus>
      openImageDecoderDownload: () => Promise<{ success: boolean; error?: string }>
      saveImageKeyConfig: (request: SaveImageKeyRequest) => Promise<ImageKeyConfigResult>
      testImageDecryption: (
        request: TestImageDecryptionRequest
      ) => Promise<ImageDecryptionTestResult>
      clearImageKeyConfig: () => Promise<{ success: boolean; error?: string }>
      pasteAndSaveDbKey: (
        accountRoot: string
      ) => Promise<{ success: boolean; key?: string; error?: string }>
      saveDbKey: (accountRoot: string, key: string) => Promise<DatabaseKeyStorageResult>
      clearSavedDbKey: (accountRoot: string) => Promise<{ success: boolean; error?: string }>
      onWcdbChange: (callback: (payload: { type: string; json: string }) => void) => () => void
      onDbKeyStatus: (callback: (payload: { message: string }) => void) => () => void
      onImageKeyStatus: (callback: (payload: { message: string }) => void) => () => void
      getSettings: () => Promise<{
        settings: {
          dbRoot: string
          apiEnabled: boolean
          apiHost: string
          apiPort: number
          imageKeyRoot: string
          ffmpegPath: string
          recallProtectionEnabled: boolean
          debugEnabled: boolean
          autoLogin: boolean
          autoLoginPreferenceSet: boolean
          appearanceTheme: 'system' | 'light' | 'dark'
          compactMode: boolean
          showStartupProgress: boolean
          closeAction: 'ask' | 'tray' | 'quit'
          ttsSelectedVoiceId: string
          ttsModel: import('../shared/text-to-speech').TextToSpeechModel
          windowsWechatPort: string
          autoDownloadOriginalImage?: boolean
          autoDownloadVideo?: boolean
          autoDownloadFile?: boolean
          reportImagePostfixText: string
          imageXorKey: string
          imageAesKey: string
        }
        settingsPath: string
      }>
      setSettings: (
        patch: Partial<{
          dbRoot: string
          apiEnabled: boolean
          apiHost: string
          apiPort: number
          imageKeyRoot: string
          ffmpegPath: string
          recallProtectionEnabled: boolean
          debugEnabled: boolean
          autoLogin: boolean
          autoLoginPreferenceSet: boolean
          appearanceTheme: 'system' | 'light' | 'dark'
          compactMode: boolean
          showStartupProgress: boolean
          closeAction: 'ask' | 'tray' | 'quit'
          ttsSelectedVoiceId: string
          ttsModel: import('../shared/text-to-speech').TextToSpeechModel
          windowsWechatPort: string
          autoDownloadOriginalImage?: boolean
          autoDownloadVideo?: boolean
          autoDownloadFile?: boolean
          reportImagePostfixText: string
          imageXorKey: string
          imageAesKey: string
        }>
      ) => Promise<{
        settings: {
          dbRoot: string
          apiEnabled: boolean
          apiHost: string
          apiPort: number
          imageKeyRoot: string
          ffmpegPath: string
          recallProtectionEnabled: boolean
          debugEnabled: boolean
          autoLogin: boolean
          autoLoginPreferenceSet: boolean
          appearanceTheme: 'system' | 'light' | 'dark'
          compactMode: boolean
          showStartupProgress: boolean
          closeAction: 'ask' | 'tray' | 'quit'
          windowsWechatPort: string
          autoDownloadOriginalImage?: boolean
          autoDownloadVideo?: boolean
          autoDownloadFile?: boolean
          imageXorKey: string
          imageAesKey: string
        }
        settingsPath: string
      }>
      getSelf: () => Promise<
        | {
            ready: true
            info: { wxid: string; nickname: string; avatar?: string; accountRoot: string }
          }
        | { ready: false }
      >
      testConnection: (key: string, accountRoot?: string) => Promise<DatabaseKeyValidationResult>
      reopenWithRoot: (accountRoot: string) => Promise<{
        success: boolean
        error?: string
        info?: { wxid: string; nickname: string; avatar?: string; accountRoot: string }
      }>
      selectDbRoot: () => Promise<{ canceled: boolean; path?: string }>
      openAccountRoot: () => Promise<{ success: boolean; error?: string }>
      disconnectDb: (options?: {
        closeNative?: boolean
      }) => Promise<{ success: boolean; error?: string }>
      apiStatus: () => Promise<{
        running: boolean
        host: string
        port: number
        error?: string
      }>
      apiTokenStatus: () => Promise<import('../shared/local-api-auth').ApiTokenStatus>
      revealApiToken: () => Promise<import('../shared/local-api-auth').ApiTokenRevealResult>
      copyApiToken: () => Promise<import('../shared/local-api-auth').ApiTokenActionResult>
      rotateApiToken: () => Promise<import('../shared/local-api-auth').ApiTokenActionResult>
      apiStart: (
        host?: string,
        port?: number
      ) => Promise<{ running: boolean; host: string; port: number; error?: string }>
      apiStop: () => Promise<{ running: boolean; host: string; port: number; error?: string }>
      apiToggle: (enabled: boolean) => Promise<{
        running: boolean
        host: string
        port: number
        error?: string
      }>
      getReaderSkillStatus: () => Promise<{
        available: boolean
        version?: string
        filePath?: string
        directoryPath?: string
        source: 'development' | 'bundled'
        githubUrl: string
        error?: string
      }>
      readReaderSkill: () => Promise<{ success: boolean; content?: string; error?: string }>
      revealReaderSkill: () => Promise<{ success: boolean; error?: string }>
      openReaderSkillGithub: () => Promise<{ success: boolean; error?: string }>
      testLocalApiRequest: (request: LocalApiTestRequest) => Promise<LocalApiTestResponse>
      copyLocalApiCurl: (
        request: LocalApiTestRequest
      ) => Promise<import('../shared/local-api-test').LocalApiCurlCopyResult>
      copyText: (text: string) => Promise<{ success: boolean; error?: string }>
      // ============================================================
      // AI 图片理解基础设施(ImageInsightService)
      // ============================================================
      imageListCandidates: (query: ImageCandidateQuery) => Promise<{
        success: boolean
        candidates: ImageCandidate[]
        error?: string
      }>
      imageAnalyze: (request: ImageAnalysisRequest) => Promise<ImageAnalysisResponse>
      getImageInsight: (imageHash: string) => Promise<{ success: boolean; insight?: ImageInsight }>
      listImageInsights: (
        sessionId: string,
        limit?: number
      ) => Promise<{ success: boolean; insights: ImageInsight[] }>
      // 本地图片文字识别（System OCR，本地 Runtime，非 AI Provider）
      getSystemOcrCapability: () => Promise<SystemOcrCapability>
      recognizeLocalImageText: (request: SystemOcrRequest) => Promise<SystemOcrResult>
      getImageTextIndexStatus: () => Promise<ImageTextIndexStatus>
      countImageMessages: (sinceMs?: number) => Promise<ImageTextIndexCountResult>
      startImageTextIndex: (
        options?: ImageTextIndexStartOptions
      ) => Promise<{ started: boolean; state: string }>
      pauseImageTextIndex: () => Promise<{ paused: boolean; state: string }>
      resumeImageTextIndex: (
        options?: ImageTextIndexStartOptions
      ) => Promise<{ started: boolean; state: string }>
      cancelImageTextIndex: () => Promise<{ cancellable: boolean; cancelled: boolean }>
      clearImageTextIndex: () => Promise<{ removed: boolean; removedBytes: number }>
      resetImageTextIndexFailures: () => Promise<{ reset: number }>
      repairImageTextIndex: () => Promise<ImageTextIndexRepairResult>
      onImageTextIndexStatus: (callback: (status: ImageTextIndexStatus) => void) => () => void
      getPersonalWechatSenderStatus: () => Promise<PersonalWechatSenderStatus>
      getMacLicenseStatus: () => Promise<MacLicenseStatus>
      getMacSendRuntimeAvailability: () => Promise<MacWechatSendRuntimeAvailabilityResult>
      startMacSendRuntime: () => Promise<MacWechatRuntimeSnapshot>
      listMacWechatResidualProcesses: () => Promise<MacWechatResidualProcess[]>
      cleanupMacWechatResidualProcesses: (
        targets: Array<Pick<MacWechatResidualProcess, 'pid' | 'confirmationToken'>>
      ) => Promise<MacWechatResidualCleanupResult>
      refreshMacLicense: () => Promise<MacLicenseStatus>
      getPersonalWechatSendCapability: () => Promise<PersonalWechatSendCapability>
      checkPersonalWechatSenderStatus: (port?: string) => Promise<PersonalWechatSenderStatus>
      checkPersonalWechatVoiceEncodingEnvironment: () => Promise<PersonalWechatVoiceEncodingEnvironment>
      installPersonalWechatPilk: () => Promise<PersonalWechatVoiceEncodingEnvironmentResult>
      openPersonalWechatVoicePythonDownload: () => Promise<{ success: boolean; error?: string }>
      openPersonalWechatVoiceFfmpegDownload: () => Promise<{ success: boolean; error?: string }>
      rebindPersonalWechatSender: () => Promise<PersonalWechatSenderStatus>
      sendGeneratedTtsVoice: (
        request: PersonalWechatGeneratedTtsVoiceRequest
      ) => Promise<PersonalWechatGeneratedTtsVoiceResult>
      sendPersonalWechatMessage: (
        request: PersonalWechatSendRequest
      ) => Promise<PersonalWechatSendResult>
      selectPersonalWechatFile: () => Promise<{
        canceled: boolean
        path?: string
        name?: string
        size?: number
      }>
      /** 定时日报：「立即执行」——与 scheduler 走同一条执行链路（manual trigger）。 */
      runScheduledReportRule: (
        ruleId: string
      ) => Promise<{ success: boolean; error?: string; data?: ScheduledRuleRunOutcome }>
      /** 定时日报：旧执行记录**只读存档**（旧记录无法无损转换，原样展示）。 */
      listScheduledReportLegacyExecutions: (ruleId?: string) => Promise<ScheduledReportExecution[]>
      /** 定时日报：微信异常通知开关与能力检测。 */
      getScheduledReportNotificationSettings: () => Promise<ScheduledReportNotificationSettings>
      getScheduledReportNotificationCapability: () => Promise<ScheduledReportNotificationCapability>
      setScheduledReportNotificationEnabled: (
        enabled: boolean
      ) => Promise<ScheduledReportNotificationSettingsResult>
      testScheduledReportErrorNotification: (
        ruleId: string
      ) => Promise<ScheduledReportResult<ScheduledReportNotification>>
      getPersonalWechatVoiceDiagnostic: () => Promise<PersonalWechatVoiceDiagnostic | null>
      getAgentHubStatus: () => Promise<AgentHubStatus>
      getAgentHubLogs: () => Promise<AgentHubLogEntry[]>
      clearAgentHubLogs: () => Promise<void>
      startAgentHubLogin: () => Promise<AgentHubActionResult>
      cancelAgentHubLogin: () => Promise<AgentHubActionResult>
      reconnectAgentHub: () => Promise<AgentHubActionResult>
      disconnectAgentHub: () => Promise<AgentHubActionResult>
      selectAgentHubTestImage: () => Promise<{ canceled: boolean; path?: string }>
      getAgentHubConversations: () => Promise<AgentHubConversationSummary[]>
      getAgentHubConversation: (userId: string) => Promise<AgentHubConversation | null>
      clearAgentHubConversations: () => Promise<{ success: boolean }>
      onAgentHubConversation: (
        callback: (payload: {
          summary: AgentHubConversationSummary
          message: AgentHubConversationMessage
        }) => void
      ) => () => void
      onAgentHubConversationsCleared: (callback: () => void) => () => void
      onAgentHubStatus: (callback: (status: AgentHubStatus) => void) => () => void
      onAgentHubLog: (callback: (entry: AgentHubLogEntry) => void) => () => void
      /* 扩展中心 */
      listExtensions: () => Promise<InstalledExtension[]>
      getExtension: (extensionId: string) => Promise<InstalledExtension | null>
      pickExtensionDirectory: () => Promise<string | null>
      pickExtensionPackage: () => Promise<string | null>
      installExtensionFromDirectory: (directory: string) => Promise<ExtensionInstallResult>
      installExtensionFromPackage: (packagePath: string) => Promise<ExtensionInstallResult>
      setExtensionEnabled: (
        extensionId: string,
        enabled: boolean
      ) => Promise<ExtensionOperationResult>
      getExtensionHealth: () => Promise<ExtensionSystemHealth>
      grantExtensionPermissions: (
        extensionId: string,
        permissions: string[]
      ) => Promise<ExtensionOperationResult>
      revokeExtensionPermission: (
        extensionId: string,
        permission: string
      ) => Promise<ExtensionOperationResult>
      resetExtensionStorage: (extensionId: string) => Promise<ExtensionOperationResult>
      listExtensionTemplates: () => Promise<ExtensionTemplateStatus[]>
      installExtensionTemplate: (templateId: string) => Promise<ExtensionInstallResult>
      acknowledgeExtensionRecovery: () => Promise<ExtensionOperationResult>
      acknowledgeExtensionStorage: (extensionId: string) => Promise<ExtensionOperationResult>
      adoptExtensionCode: (extensionId: string) => Promise<ExtensionOperationResult>
      rollbackExtensionUpgrade: (extensionId: string) => Promise<ExtensionOperationResult>
      pickExtensionProjectDirectory: () => Promise<string | null>
      linkExtensionDevelopment: (directory: string) => Promise<ExtensionInstallResult>
      reloadExtensionDevelopment: (extensionId: string) => Promise<ExtensionOperationResult>
      unlinkExtensionDevelopment: (
        extensionId: string,
        keepData?: boolean
      ) => Promise<ExtensionOperationResult>
      convertExtensionDevelopment: (extensionId: string) => Promise<ExtensionOperationResult>
      createExtensionProject: (input: {
        templateId: string
        targetDirectory: string
        extensionId: string
        name?: string
      }) => Promise<ExtensionProjectResult>
      listExtensionActions: () => Promise<ExtensionActionInfo[]>
      openExtensionDevelopmentSource: (extensionId: string) => Promise<ExtensionOperationResult>
      exportExtensionAsProject: (
        extensionId: string,
        targetDirectory: string
      ) => Promise<ExtensionProjectResult>
      uninstallExtension: (
        extensionId: string,
        keepData?: boolean
      ) => Promise<ExtensionOperationResult>
      getExtensionLogs: (extensionId: string, limit?: number) => Promise<ExtensionLogEntry[]>
      clearExtensionLogs: (extensionId: string) => Promise<{ success: true }>
      getExtensionPageUrl: (
        extensionId: string,
        pageId?: string
      ) => Promise<ExtensionPageDescriptor>
      extensionPageRequest: (request: ExtensionPageRequest) => Promise<ExtensionPageResponse>
      openExtensionDataDir: (extensionId: string) => Promise<{ success: boolean; error?: string }>
      listPinnedExtensionNav: () => Promise<PinnedExtensionNavItem[]>
      pinExtensionNav: (extensionId: string, pageId?: string) => Promise<ExtensionOperationResult>
      unpinExtensionNav: (extensionId: string) => Promise<ExtensionOperationResult>
      reorderPinnedExtensionNav: (extensionIds: string[]) => Promise<ExtensionOperationResult>
      listExtensionNotifications: (extensionId?: string) => Promise<ExtensionNotificationItem[]>
      getExtensionNotificationSummary: () => Promise<ExtensionNotificationSummary>
      markExtensionNotificationsRead: (payload: {
        id?: string
        extensionId?: string
        all?: boolean
      }) => Promise<{ changed: number }>
      clearExtensionNotifications: (extensionId?: string) => Promise<{ removed: number }>
      getExtensionRoutingSnapshot: () => Promise<ExtensionRoutingSnapshot>
      setExtensionRoutingEnabled: (enabled: boolean) => Promise<ExtensionRoutingSnapshot>
      updateExtensionRoutingEntry: (payload: {
        extensionId: string
        mode?: ExtensionRoutingMode
        priority?: number
      }) => Promise<ExtensionRoutingSnapshot>
      reorderExtensionRouting: (
        entries: Array<Pick<ExtensionRoutingEntry, 'extensionId' | 'mode' | 'priority'>>
      ) => Promise<ExtensionRoutingSnapshot>
      resetExtensionRouting: () => Promise<ExtensionRoutingSnapshot>
      listExtensionRoutingRecords: (limit?: number) => Promise<ExtensionRouteRecord[]>
      clearExtensionRoutingRecords: () => Promise<{ cleared: true }>
      simulateExtensionRouting: (payload: {
        conversationId: string
        text: string
        mentionsMe: boolean
        type?: string
        ignoreScope?: boolean
      }) => Promise<ExtensionRouteRecord>
      onExtensionChanged: (callback: (event: ExtensionChangedEvent) => void) => () => void
      groupMemoryCard: (request: import('../shared/memory-atlas').FriendCardData) => Promise<string>
      groupMemoryProfile: (request: import('../shared/memory-profile').ProfileAction) => Promise<import('../shared/memory-profile').ProfileResult>
      groupMemoryGetOverview: (conversationKey: string) => Promise<GroupMemoryOverview>
      groupMemoryGetSubjectDetail: (payload: {
        conversationKey: string
        subject: GroupMemorySubject
      }) => Promise<GroupMemorySubjectDetail>
      groupMemoryResolveEvidence: (payload: {
        conversationKey: string
        entryId: string
      }) => Promise<GroupMemoryResolvedEvidenceItem[]>
      groupMemoryCreateManualEntry: (payload: {
        conversationKey: string
        subject: GroupMemorySubject
        kind: GroupMemoryKind
        summary: string
        expiresAtMs?: number
        pinned?: boolean
      }) => Promise<GroupMemoryEntry>
      groupMemoryConfirmEntry: (payload: {
        conversationKey: string
        entryId: string
        expectedRevision: number
      }) => Promise<GroupMemoryEntry>
      groupMemoryConfirmEntriesBatch: (payload: {
        conversationKey: string
        entryIds: string[]
      }) => Promise<GroupMemoryEntry[]>
      groupMemoryRepairZeroOutputHistory: (payload: {
        conversationKey: string
        subject?: GroupMemorySubject
      }) => Promise<{ resetMessageCount: number; clearedRunCount: number }>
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
      }) => Promise<GroupMemoryEntry>
      groupMemorySetAllowReply: (payload: {
        conversationKey: string
        entryId: string
        allowReply: boolean
        expectedRevision: number
      }) => Promise<GroupMemoryEntry>
      groupMemoryResolveConflict: (payload: {
        conversationKey: string
        resolution: GroupMemoryConflictResolution
      }) => Promise<{ primary: GroupMemoryEntry | null; peer: GroupMemoryEntry | null }>
      groupMemoryForgetEntry: (payload: {
        conversationKey: string
        entryId: string
        expectedRevision?: number
        reason?: 'forgotten' | 'ignored'
      }) => Promise<boolean>
      groupMemoryUpsertTag: (payload: {
        conversationKey: string
        subject: GroupMemorySubject
        tagId?: string
        name: string
      }) => Promise<GroupMemoryTag>
      groupMemoryDeleteTag: (payload: {
        conversationKey: string
        tagId: string
      }) => Promise<boolean>
      groupMemoryGetSettings: (payload: {
        conversationKey: string
        senderId?: string
      }) => Promise<GroupMemorySettingsSnapshot>
      groupMemorySaveSettings: (payload: {
        scopeType: 'account' | 'group' | 'member'
        conversationKey: string
        senderId?: string
        patch: GroupMemorySettingsPatch
      }) => Promise<GroupMemorySettingsSnapshot>
      groupMemoryResetSettingsKey: (payload: {
        scopeType: 'group' | 'member'
        conversationKey: string
        senderId?: string
        keys: Array<keyof GroupMemorySettingsPatch>
      }) => Promise<GroupMemorySettingsSnapshot>
      groupMemoryClearScope: (scope: GroupMemoryClearScope) => Promise<{ success: true }>
      groupMemoryPreflightExtract: (
        request: GroupMemoryExtractRequest
      ) => Promise<GroupMemoryExtractPreflight>
      groupMemoryRunExtract: (payload: {
        request: GroupMemoryExtractRequest
        taskId?: string
      }) => Promise<GroupMemoryExtractResult>
      groupMemoryCancelExtract: (taskId: string) => Promise<boolean>
      groupMemoryPauseExtract: (taskId: string) => Promise<boolean>
      groupMemoryStartPreflightTask: (
        request: GroupMemoryExtractRequest
      ) => Promise<GroupMemoryBackgroundTask>
      groupMemoryStartBackgroundExtractTask: (payload: {
        request: GroupMemoryExtractRequest
        preflightTaskId?: string
      }) => Promise<GroupMemoryBackgroundTask>
      groupMemoryResumeBackgroundTask: (payload: {
        taskId: string
        retryFailedOnly?: boolean
        additionalAiCalls?: number
        additionalTokens?: number
      }) => Promise<GroupMemoryBackgroundTask>
      groupMemoryPauseBackgroundTask: (taskId: string) => Promise<GroupMemoryBackgroundTask | null>
      groupMemoryCancelBackgroundTask: (
        taskId: string
      ) => Promise<GroupMemoryBackgroundTask | null>
      groupMemoryListBackgroundTasks: (
        conversationKey?: string
      ) => Promise<GroupMemoryBackgroundTask[]>
      groupMemoryGetBackgroundTask: (taskId: string) => Promise<GroupMemoryBackgroundTask | null>
      groupMemoryInspectReplyContext: (payload: {
        conversationKey: string
        senderId?: string
        question: string
        ignoredEntryIds?: string[]
      }) => Promise<GroupMemoryReplyContextResult>
      groupMemoryGenerateReplyPreview: (
        request: GroupMemoryPreviewRequest
      ) => Promise<GroupMemoryPreviewResult>
      onGroupMemoryExtractProgress: (
        callback: (progress: GroupMemoryExtractProgress) => void
      ) => () => void
      onGroupMemoryPreflightProgress: (
        callback: (progress: GroupMemoryPreflightProgress) => void
      ) => () => void
      onGroupMemoryTaskUpdated: (
        callback: (task: GroupMemoryBackgroundTask) => void
      ) => () => void
      onGroupMemoryDataChanged: (
        callback: (event: GroupMemoryDataChangedEvent) => void
      ) => () => void
      onGroupMemoryTaskNotification: (
        callback: (notification: GroupMemoryTaskNotification) => void
      ) => () => void
    }
  }
}
