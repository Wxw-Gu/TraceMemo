export type SettingsCategoryId =
  | 'account-database'
  | 'database-key'
  | 'image-key'
  | 'voice-recognition'
  | 'wechat-send'
  | 'wechat-action-logs'
  | 'auto-download-original-image'
  | 'text-to-speech'
  | 'personal-wechat-send'
  | 'ai-model'
  | 'recall-protection'
  | 'local-api'
  | 'storage-export'
  | 'cache-cleanup'
  | 'local-index'
  | 'appearance'
  | 'advanced'
  | 'about'

export interface SettingsSelfInfo {
  wxid: string
  nickname: string
  avatar?: string
  accountRoot: string
}
