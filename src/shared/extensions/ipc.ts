import type { ExtensionErrorPayload } from './errors'

/** 扩展中心 IPC 通道。渲染层只依赖这些常量，不手写通道字符串。 */
export const EXTENSION_IPC = {
  list: 'extension:list',
  detail: 'extension:get',
  installDirectory: 'extension:installDirectory',
  installPackage: 'extension:installPackage',
  pickDirectory: 'extension:pickDirectory',
  pickPackage: 'extension:pickPackage',
  setEnabled: 'extension:setEnabled',
  health: 'extension:health',
  grantPermissions: 'extension:grantPermissions',
  revokePermission: 'extension:revokePermission',
  resetStorage: 'extension:resetStorage',
  templates: 'extension:templates',
  installTemplate: 'extension:installTemplate',
  acknowledgeRecovery: 'extension:acknowledgeRecovery',
  acknowledgeStorage: 'extension:acknowledgeStorage',
  adoptInstalledCode: 'extension:adoptInstalledCode',
  rollbackUpgrade: 'extension:rollbackUpgrade',
  pickProjectDirectory: 'extension:pickProjectDirectory',
  linkDevelopment: 'extension:linkDevelopment',
  reloadDevelopment: 'extension:reloadDevelopment',
  unlinkDevelopment: 'extension:unlinkDevelopment',
  convertDevelopment: 'extension:convertDevelopment',
  createProjectFromTemplate: 'extension:createProjectFromTemplate',
  exportInstalledAsProject: 'extension:exportInstalledAsProject',
  openDevelopmentSource: 'extension:openDevelopmentSource',
  actions: 'extension:actions',
  uninstall: 'extension:uninstall',
  logs: 'extension:getLogs',
  clearLogs: 'extension:clearLogs',
  pageUrl: 'extension:getPageUrl',
  pageRequest: 'extension:pageRequest',
  openDataDir: 'extension:openDataDir',
  pinnedNavigation: 'extension:pinnedNavigation',
  pinNavigation: 'extension:pinNavigation',
  unpinNavigation: 'extension:unpinNavigation',
  reorderNavigation: 'extension:reorderNavigation',
  notificationsList: 'extension:notificationsList',
  notificationsSummary: 'extension:notificationsSummary',
  notificationsMarkRead: 'extension:notificationsMarkRead',
  notificationsClear: 'extension:notificationsClear',
  routingSnapshot: 'extension:routingSnapshot',
  routingSetEnabled: 'extension:routingSetEnabled',
  routingUpdateEntry: 'extension:routingUpdateEntry',
  routingReorder: 'extension:routingReorder',
  routingReset: 'extension:routingReset',
  routingRecords: 'extension:routingRecords',
  routingClearRecords: 'extension:routingClearRecords',
  routingSimulate: 'extension:routingSimulate',
  changed: 'extension:changed'
} as const

export type ExtensionChangeReason =
  | 'installed'
  | 'enabled'
  | 'disabled'
  | 'uninstalled'
  | 'runtime'
  | 'actions'
  | 'navigation'
  | 'notifications'

export interface ExtensionChangedEvent {
  extensionId: string
  reason: ExtensionChangeReason
}

export const EXTENSION_PAGE_MESSAGE_SOURCE = 'tracememo-extension-page'
export const EXTENSION_PAGE_HOST_SOURCE = 'tracememo-extension-host'

export interface ExtensionPageBridgeRequest {
  source: typeof EXTENSION_PAGE_MESSAGE_SOURCE
  extensionId: string
  requestId: string
  method: string
  params?: Record<string, unknown>
}

export interface ExtensionPageBridgeResponse {
  source: typeof EXTENSION_PAGE_HOST_SOURCE
  requestId: string
  ok: boolean
  result?: unknown
  error?: ExtensionErrorPayload
}

export function isExtensionPageBridgeRequest(value: unknown): value is ExtensionPageBridgeRequest {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<ExtensionPageBridgeRequest>
  return (
    candidate.source === EXTENSION_PAGE_MESSAGE_SOURCE &&
    typeof candidate.extensionId === 'string' &&
    typeof candidate.requestId === 'string' &&
    typeof candidate.method === 'string'
  )
}
