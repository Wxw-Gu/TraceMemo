import type { SettingsCategoryId } from './types'

export interface SettingsNavigationGroup {
  label: string
  items: { id: SettingsCategoryId; label: string }[]
}

export const SETTINGS_NAVIGATION: SettingsNavigationGroup[] = [
  {
    label: '连接',
    items: [
      { id: 'account-database', label: '账号与数据库' },
      { id: 'database-key', label: '数据库密钥' },
      { id: 'image-key', label: '图片解密' }
    ]
  },
  {
    label: '智能能力',
    items: [
      { id: 'wechat-send', label: '微信发送' },
      { id: 'wechat-action-logs', label: '发送日志' },
      { id: 'auto-download-original-image', label: '下载原图视频文件' },
      { id: 'voice-recognition', label: '语音转文字' },
      { id: 'text-to-speech', label: '文字转语音' },
      { id: 'ai-model', label: 'AI 模型' }
    ]
  },
  {
    label: '数据管理',
    items: [
      // “存储与导出”暂不开放；保留 category/render case 以兼容已有页面状态。
      // { id: 'storage-export', label: '存储与导出' },
      // 「本地索引」= 问问微信的聊天记录索引 + 图片文字索引。
      // 放在设置里是因为它属于「本地数据管理」，而原来只藏在问问微信页面里，
      // 用户根本不知道它是什么、更不知道还要手动同步。
      { id: 'local-index', label: '本地索引' },
      { id: 'cache-cleanup', label: '缓存与清理' }
    ]
  },
  {
    label: '应用',
    items: [
      // “防撤回”已下线，不再在设置里暴露；保留 category/render case 以兼容已有页面状态。
      // { id: 'recall-protection', label: '防撤回' },
      { id: 'appearance', label: '外观与行为' },
      { id: 'advanced', label: '高级' },
      { id: 'about', label: '关于' }
    ]
  }
]

export const SETTINGS_CATEGORY_LABELS = {
  ...Object.fromEntries(
    SETTINGS_NAVIGATION.flatMap((group) => group.items.map((item) => [item.id, item.label]))
  ),
  'personal-wechat-send': '微信发送',
  'storage-export': '存储与导出',
  'recall-protection': '防撤回'
} as Record<SettingsCategoryId, string>
