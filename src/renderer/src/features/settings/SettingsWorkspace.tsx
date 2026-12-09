import { SettingsEmptyState } from './components/SettingsEmptyState'
import { SettingsSidebar } from './components/SettingsSidebar'
import { SETTINGS_CATEGORY_LABELS } from './model/settingsNavigation'
import type { SettingsCategoryId, SettingsSelfInfo } from './model/types'
import { AccountDatabasePage } from './pages/AccountDatabasePage'
import { DatabaseKeyPage } from './pages/DatabaseKeyPage'
import { ImageDecryptionPage } from './pages/ImageDecryptionPage'
import { AIModelPage } from './pages/AIModelPage'
import { RecallProtectionPage } from './pages/RecallProtectionPage'
import { AdvancedPage } from './pages/AdvancedPage'
import { CacheCleanupPage } from './pages/CacheCleanupPage'
import { LocalIndexPage } from './pages/LocalIndexPage'
import { AppearancePage } from './pages/AppearancePage'
import { AboutPage } from './pages/AboutPage'
import { VoiceRecognitionPage } from './pages/VoiceRecognitionPage'
import { TextToSpeechPage } from './pages/TextToSpeechPage'
import { PersonalWechatSendPage } from './pages/PersonalWechatSendPage'
import { AutoDownloadOriginalImagePage } from './pages/AutoDownloadOriginalImagePage'
import { LogsWorkspace } from '../logs/LogsWorkspace'
import type { Contact } from '../../../../shared/types'
import type { AIRuntimeModelConfig } from '../../../../shared/ai-provider'

export function SettingsWorkspace({
  selectedCategory,
  onCategoryChange,
  selfInfo,
  dbReady,
  dbConnecting = false,
  dbKey,
  onDbKeyChange,
  onDatabaseConnectionChange,
  onSelfInfoChange,
  onContactsChange,
  onFilteredContactsChange,
  onReturnToLogin,
  onAIRuntimeChange,
  onNotice,
  onOpenSettings,
  onOpenTextToSpeechSettings,
  onAppearanceChange,
  onSwitchAccount
}: {
  selectedCategory: SettingsCategoryId
  onCategoryChange: (id: SettingsCategoryId) => void
  selfInfo: SettingsSelfInfo | null
  dbReady: boolean
  dbConnecting?: boolean
  dbKey: string
  onDbKeyChange: (key: string) => void
  onDatabaseConnectionChange: (connected: boolean) => void
  onSelfInfoChange: (info: SettingsSelfInfo | null) => void
  onContactsChange: (contacts: Contact[]) => void
  onFilteredContactsChange: (contacts: Contact[]) => void
  onReturnToLogin: () => void
  onAIRuntimeChange: (config: AIRuntimeModelConfig) => void
  onNotice: (message: string) => void
  onOpenSettings: () => void
  onOpenTextToSpeechSettings?: () => void
  onAppearanceChange: (settings: {
    theme: 'system' | 'light' | 'dark'
    compactMode: boolean
  }) => void
  onSwitchAccount: (
    account: import('../../../../shared/database-key').WechatAccountCandidate
  ) => Promise<void>
}): React.ReactElement {
  const renderSelectedPage = (): React.ReactElement => {
    switch (selectedCategory) {
      case 'account-database':
        return (
          <AccountDatabasePage
            dbKey={dbKey}
            dbReady={dbReady}
            dbConnecting={dbConnecting}
            selfInfo={selfInfo}
            onNotice={onNotice}
            onSwitchAccount={onSwitchAccount}
          />
        )
      case 'database-key':
        return (
          <DatabaseKeyPage
            dbKey={dbKey}
            dbReady={dbReady}
            selfInfo={selfInfo}
            onDbKeyChange={onDbKeyChange}
            onDatabaseConnectionChange={onDatabaseConnectionChange}
            onSelfInfoChange={onSelfInfoChange}
            onContactsChange={onContactsChange}
            onFilteredContactsChange={onFilteredContactsChange}
            onReturnToLogin={onReturnToLogin}
            onNotice={onNotice}
          />
        )
      case 'image-key':
        return <ImageDecryptionPage selfInfo={selfInfo} onNotice={onNotice} />
      case 'ai-model':
        return <AIModelPage onRuntimeChange={onAIRuntimeChange} onNotice={onNotice} />
      case 'voice-recognition':
        return <VoiceRecognitionPage onNotice={onNotice} />
      case 'wechat-send':
        return (
          <PersonalWechatSendPage
            onNotice={onNotice}
            onOpenTextToSpeechSettings={onOpenTextToSpeechSettings}
          />
        )
      case 'wechat-action-logs':
        return <LogsWorkspace />
      case 'auto-download-original-image':
        return (
          <AutoDownloadOriginalImagePage
            dbReady={dbReady}
            onNotice={onNotice}
            onOpenWechatSend={() => onCategoryChange('wechat-send')}
          />
        )
      case 'text-to-speech':
        return <TextToSpeechPage onNotice={onNotice} />
      case 'personal-wechat-send':
        return (
          <PersonalWechatSendPage
            onNotice={onNotice}
            onOpenTextToSpeechSettings={onOpenTextToSpeechSettings}
          />
        )
      case 'recall-protection':
        return <RecallProtectionPage onNotice={onNotice} />
      case 'advanced':
        return <AdvancedPage onNotice={onNotice} />
      case 'cache-cleanup':
        return <CacheCleanupPage onNotice={onNotice} />
      case 'local-index':
        return <LocalIndexPage onNotice={onNotice} dbReady={dbReady} />
      case 'storage-export':
        return (
          <SettingsEmptyState
            label={SETTINGS_CATEGORY_LABELS[selectedCategory]}
            description="导出格式与范围请前往「导出」工作区设置。"
          />
        )
      case 'appearance':
        return <AppearancePage onNotice={onNotice} onAppearanceChange={onAppearanceChange} />
      case 'about':
        return <AboutPage onNotice={onNotice} />
      default:
        return <SettingsEmptyState label={SETTINGS_CATEGORY_LABELS[selectedCategory]} />
    }
  }

  return (
    <div className="settings-workspace">
      <SettingsSidebar
        selectedId={selectedCategory}
        onSelect={onCategoryChange}
        selfInfo={selfInfo}
        dbReady={dbReady}
        dbConnecting={dbConnecting}
        onOpenSettings={onOpenSettings}
      />
      <div className="settings-page-panel active">{renderSelectedPage()}</div>
    </div>
  )
}
