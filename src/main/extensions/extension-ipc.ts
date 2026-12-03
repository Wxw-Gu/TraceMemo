import fs from 'fs-extra'
import path from 'node:path'
import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { EXTENSION_IPC } from '../../shared/extensions/ipc'
import type {
  ExtensionActionInfo,
  ExtensionInstallResult,
  ExtensionProjectResult,
  ExtensionLogEntry,
  ExtensionNotificationItem,
  ExtensionNotificationSummary,
  ExtensionOperationResult,
  ExtensionPageDescriptor,
  ExtensionPageRequest,
  ExtensionPageResponse,
  InstalledExtension,
  PinnedExtensionNavItem
} from '../../shared/extensions/types'
import type { ExtensionManager } from './extension-manager'
import type { ExtensionPaths } from './extension-paths'

export interface ExtensionIpcOptions {
  /** 懒取：扩展系统在窗口创建之后才完成初始化。 */
  getManager: () => ExtensionManager
  paths: ExtensionPaths
  /** 扩展页面 IPC 的调用方必须是主窗口；其它 webContents 一律拒绝。 */
  isTrustedSender: (senderId: number) => boolean
}

/**
 * 注册扩展中心的 IPC。
 *
 * 所有入参都在这一层收敛类型与长度：渲染层与扩展页面都是「不可信输入」，
 * 不能把未校验的对象直接交给 manager。
 */
export function registerExtensionIpc(options: ExtensionIpcOptions): void {
  const { paths } = options
  const manager = (): ExtensionManager => options.getManager()
  const guard = <Args extends unknown[], Result>(
    handler: (...args: Args) => Promise<Result> | Result
  ): ((
    event: Electron.IpcMainInvokeEvent,
    ...args: Args
  ) => Promise<Result | { success: false; error: { code: string; message: string } }>) => {
    return async (event, ...args) => {
      if (!options.isTrustedSender(event.sender.id)) {
        return { success: false, error: { code: 'PERMISSION_DENIED', message: '不受信任的调用方' } }
      }
      try {
        return await handler(...args)
      } catch (error) {
        return {
          success: false,
          error: {
            code: 'ACTION_FAILED',
            message: error instanceof Error ? error.message : '扩展操作失败'
          }
        }
      }
    }
  }

  ipcMain.handle(
    EXTENSION_IPC.list,
    guard((): InstalledExtension[] => manager().list())
  )

  ipcMain.handle(
    EXTENSION_IPC.detail,
    guard((extensionId: unknown): InstalledExtension | null =>
      manager().get(requireId(extensionId))
    )
  )

  ipcMain.handle(
    EXTENSION_IPC.pickDirectory,
    guard(async (): Promise<string | null> => {
      const window = BrowserWindow.getFocusedWindow()
      const result = window
        ? await dialog.showOpenDialog(window, { properties: ['openDirectory'] })
        : await dialog.showOpenDialog({ properties: ['openDirectory'] })
      return result.canceled || !result.filePaths.length ? null : result.filePaths[0]
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.pickPackage,
    guard(async (): Promise<string | null> => {
      const window = BrowserWindow.getFocusedWindow()
      const options: Electron.OpenDialogOptions = {
        properties: ['openFile'],
        filters: [
          { name: 'TraceMemo 扩展包', extensions: ['zip', 'tmext'] },
          { name: '全部文件', extensions: ['*'] }
        ]
      }
      const result = window
        ? await dialog.showOpenDialog(window, options)
        : await dialog.showOpenDialog(options)
      return result.canceled || !result.filePaths.length ? null : result.filePaths[0]
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.installDirectory,
    guard(
      (directory: unknown): Promise<ExtensionInstallResult> =>
        manager().installFromDirectory(requirePath(directory))
    )
  )

  ipcMain.handle(
    EXTENSION_IPC.installPackage,
    guard(
      (packagePath: unknown): Promise<ExtensionInstallResult> =>
        manager().installFromPackage(requirePath(packagePath))
    )
  )

  ipcMain.handle(
    EXTENSION_IPC.setEnabled,
    guard((payload: unknown): Promise<ExtensionOperationResult> => {
      const input = (payload ?? {}) as { id?: unknown; enabled?: unknown }
      return manager().setEnabled(requireId(input.id), input.enabled === true)
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.health,
    guard(() => manager().getHealth())
  )

  ipcMain.handle(
    EXTENSION_IPC.grantPermissions,
    guard((payload: unknown): Promise<ExtensionOperationResult> => {
      const input = (payload ?? {}) as { id?: unknown; permissions?: unknown }
      const permissions = Array.isArray(input.permissions)
        ? input.permissions.filter((item): item is string => typeof item === 'string')
        : []
      return manager().grantPermissions(
        requireId(input.id),
        permissions as Parameters<ExtensionManager['grantPermissions']>[1]
      )
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.revokePermission,
    guard((payload: unknown): Promise<ExtensionOperationResult> => {
      const input = (payload ?? {}) as { id?: unknown; permission?: unknown }
      const permission = String(input.permission || '').trim()
      if (!permission) throw new Error('权限名不合法')
      return manager().revokePermission(
        requireId(input.id),
        permission as Parameters<ExtensionManager['revokePermission']>[1]
      )
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.resetStorage,
    guard(
      (extensionId: unknown): ExtensionOperationResult =>
        manager().resetStorage(requireId(extensionId))
    )
  )

  ipcMain.handle(
    EXTENSION_IPC.templates,
    guard(() => manager().listTemplates())
  )

  ipcMain.handle(
    EXTENSION_IPC.installTemplate,
    guard(
      (templateId: unknown): Promise<ExtensionInstallResult> =>
        manager().installTemplate(requireTemplateId(templateId))
    )
  )

  ipcMain.handle(
    EXTENSION_IPC.acknowledgeRecovery,
    guard((): ExtensionOperationResult => manager().acknowledgeRegistryRecovery())
  )

  ipcMain.handle(
    EXTENSION_IPC.acknowledgeStorage,
    guard(
      (extensionId: unknown): ExtensionOperationResult =>
        manager().acknowledgeStorageRecovery(requireId(extensionId))
    )
  )

  ipcMain.handle(
    EXTENSION_IPC.adoptInstalledCode,
    guard(
      (extensionId: unknown): ExtensionOperationResult =>
        manager().adoptInstalledCode(requireId(extensionId))
    )
  )

  ipcMain.handle(
    EXTENSION_IPC.pickProjectDirectory,
    guard(async (): Promise<string | null> => {
      const window = BrowserWindow.getFocusedWindow()
      const options: Electron.OpenDialogOptions = {
        properties: ['openDirectory', 'createDirectory'],
        title: '选择扩展项目目录'
      }
      const result = window
        ? await dialog.showOpenDialog(window, options)
        : await dialog.showOpenDialog(options)
      return result.canceled || !result.filePaths.length ? null : result.filePaths[0]
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.linkDevelopment,
    guard(
      (directory: unknown): Promise<ExtensionInstallResult> =>
        manager().linkDevelopmentProject(requirePath(directory))
    )
  )

  ipcMain.handle(
    EXTENSION_IPC.reloadDevelopment,
    guard(
      (extensionId: unknown): Promise<ExtensionOperationResult> =>
        manager().reloadDevelopment(requireId(extensionId))
    )
  )

  ipcMain.handle(
    EXTENSION_IPC.unlinkDevelopment,
    guard((payload: unknown): Promise<ExtensionOperationResult> => {
      const input = (payload ?? {}) as { id?: unknown; keepData?: unknown }
      return manager().unlinkDevelopment(requireId(input.id), {
        keepData: input.keepData !== false
      })
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.convertDevelopment,
    guard(
      (extensionId: unknown): Promise<ExtensionOperationResult> =>
        manager().convertDevelopmentToInstalled(requireId(extensionId))
    )
  )

  ipcMain.handle(
    EXTENSION_IPC.createProjectFromTemplate,
    guard((payload: unknown): Promise<ExtensionProjectResult> => {
      const input = (payload ?? {}) as {
        templateId?: unknown
        targetDirectory?: unknown
        extensionId?: unknown
        name?: unknown
      }
      return manager().createProjectFromTemplate(
        requireTemplateId(input.templateId),
        requirePath(input.targetDirectory),
        {
          extensionId: requireId(input.extensionId),
          ...(typeof input.name === 'string' && input.name.trim()
            ? { name: input.name.trim().slice(0, 60) }
            : {})
        }
      )
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.exportInstalledAsProject,
    guard((payload: unknown): Promise<ExtensionProjectResult> => {
      const input = (payload ?? {}) as { id?: unknown; targetDirectory?: unknown }
      return manager().exportInstalledAsProject(
        requireId(input.id),
        requirePath(input.targetDirectory)
      )
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.actions,
    guard((): ExtensionActionInfo[] => manager().listActions())
  )

  ipcMain.handle(
    EXTENSION_IPC.openDevelopmentSource,
    guard(async (extensionId: unknown): Promise<ExtensionOperationResult> => {
      const extension = manager().get(requireId(extensionId))
      if (!extension?.development?.available) {
        return {
          success: false,
          error: { code: 'EXTENSION_SOURCE_MISSING', message: '源码目录不可用' }
        }
      }
      // 路径来自主进程的 registry，渲染层只能传 id，无法指定任意目录。
      const error = await shell.openPath(extension.development.sourcePath)
      return error
        ? { success: false, error: { code: 'ACTION_FAILED', message: error } }
        : { success: true }
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.rollbackUpgrade,
    guard(
      (extensionId: unknown): Promise<ExtensionOperationResult> =>
        manager().rollbackInterruptedUpgrade(requireId(extensionId))
    )
  )

  ipcMain.handle(
    EXTENSION_IPC.uninstall,
    guard((payload: unknown): Promise<ExtensionOperationResult> => {
      const input = (payload ?? {}) as { id?: unknown; keepData?: unknown }
      return manager().uninstall(requireId(input.id), input.keepData !== false)
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.logs,
    guard((payload: unknown): ExtensionLogEntry[] => {
      const input = (payload ?? {}) as { id?: unknown; limit?: unknown }
      const limit = Number(input.limit)
      return manager().getLogs(requireId(input.id), Number.isFinite(limit) ? limit : 100)
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.clearLogs,
    guard((extensionId: unknown): { success: true } => {
      manager().clearLogs(requireId(extensionId))
      return { success: true }
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.pageUrl,
    guard((payload: unknown): ExtensionPageDescriptor => {
      const input = (payload ?? {}) as { id?: unknown; pageId?: unknown }
      const pageId =
        typeof input.pageId === 'string' && input.pageId.trim() ? input.pageId.trim() : undefined
      return manager().pageUrl(requireId(input.id), pageId)
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.pageRequest,
    guard((payload: unknown): Promise<ExtensionPageResponse> => {
      const request = (payload ?? {}) as Partial<ExtensionPageRequest>
      const extensionId = requireId(request.extensionId)
      const method = String(request.method || '')
      const params =
        request.params && typeof request.params === 'object' && !Array.isArray(request.params)
          ? (request.params as Record<string, unknown>)
          : {}
      return manager().pageRequest(extensionId, method, params)
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.openDataDir,
    guard(async (extensionId: unknown): Promise<{ success: boolean; error?: string }> => {
      const id = requireId(extensionId)
      const directory = paths.extensionDataDir(id)
      fs.ensureDirSync(directory)
      const error = await shell.openPath(directory)
      return error ? { success: false, error } : { success: true }
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.pinnedNavigation,
    guard((): PinnedExtensionNavItem[] => manager().listPinnedNavigation())
  )

  ipcMain.handle(
    EXTENSION_IPC.pinNavigation,
    guard((payload: unknown): ExtensionOperationResult => {
      const input = (payload ?? {}) as { id?: unknown; pageId?: unknown }
      const pageId =
        typeof input.pageId === 'string' && input.pageId.trim() ? input.pageId.trim() : undefined
      return manager().pinNavigation(requireId(input.id), pageId)
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.unpinNavigation,
    guard(
      (extensionId: unknown): ExtensionOperationResult =>
        manager().unpinNavigation(requireId(extensionId))
    )
  )

  ipcMain.handle(
    EXTENSION_IPC.reorderNavigation,
    guard((extensionIds: unknown): ExtensionOperationResult => {
      const ids = Array.isArray(extensionIds)
        ? extensionIds.filter((item): item is string => typeof item === 'string')
        : []
      return manager().reorderPinnedNavigation(ids)
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.notificationsList,
    guard((extensionId?: unknown): ExtensionNotificationItem[] => {
      const id =
        typeof extensionId === 'string' && extensionId.trim() ? requireId(extensionId) : undefined
      return manager().listNotifications(id)
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.notificationsSummary,
    guard((): ExtensionNotificationSummary => manager().getNotificationSummary())
  )

  ipcMain.handle(
    EXTENSION_IPC.notificationsMarkRead,
    guard((payload: unknown): { changed: number } => {
      const input = (payload ?? {}) as { id?: unknown; extensionId?: unknown; all?: unknown }
      const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : undefined
      const extensionId =
        typeof input.extensionId === 'string' && input.extensionId.trim()
          ? requireId(input.extensionId)
          : undefined
      return {
        changed: manager().markNotificationsRead({
          ...(id ? { id } : {}),
          ...(extensionId ? { extensionId } : {}),
          all: input.all === true
        })
      }
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.routingSnapshot,
    guard(() => manager().getRoutingSnapshot())
  )

  ipcMain.handle(
    EXTENSION_IPC.routingSetEnabled,
    guard((payload: unknown) => {
      const input = (payload ?? {}) as { enabled?: unknown }
      return manager().setRoutingEnabled(input.enabled === true)
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.routingUpdateEntry,
    guard((payload: unknown) => {
      const input = (payload ?? {}) as {
        extensionId?: unknown
        mode?: unknown
        priority?: unknown
      }
      const mode =
        typeof input.mode === 'string' && ['exclusive', 'observer', 'fallback'].includes(input.mode)
          ? (input.mode as 'exclusive' | 'observer' | 'fallback')
          : undefined
      const priority = Number.isFinite(Number(input.priority))
        ? Math.trunc(Number(input.priority))
        : undefined
      return manager().updateRoutingEntry(requireId(input.extensionId), {
        ...(mode ? { mode } : {}),
        ...(priority === undefined ? {} : { priority })
      })
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.routingReorder,
    guard((payload: unknown) => {
      const input = (payload ?? {}) as { entries?: unknown }
      const entries = Array.isArray(input.entries)
        ? input.entries
            .filter((entry): entry is Record<string, unknown> =>
              Boolean(entry && typeof entry === 'object')
            )
            .map((entry) => ({
              extensionId: requireId(entry.extensionId),
              mode:
                typeof entry.mode === 'string' &&
                ['exclusive', 'observer', 'fallback'].includes(entry.mode)
                  ? (entry.mode as 'exclusive' | 'observer' | 'fallback')
                  : 'exclusive',
              priority: Number.isFinite(Number(entry.priority))
                ? Math.trunc(Number(entry.priority))
                : 999
            }))
        : []
      return manager().reorderRouting(entries)
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.routingReset,
    guard(() => manager().resetRouting())
  )

  ipcMain.handle(
    EXTENSION_IPC.routingRecords,
    guard((payload: unknown) => {
      const input = (payload ?? {}) as { limit?: unknown }
      const limit = Number.isFinite(Number(input.limit)) ? Math.trunc(Number(input.limit)) : 50
      return manager().listRoutingRecords(Math.max(1, Math.min(limit, 200)))
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.routingClearRecords,
    guard(() => {
      manager().clearRoutingRecords()
      return { cleared: true }
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.routingSimulate,
    guard((payload: unknown) => {
      const input = (payload ?? {}) as {
        conversationId?: unknown
        text?: unknown
        mentionsMe?: unknown
        type?: unknown
        ignoreScope?: unknown
      }
      const allowed = ['text', 'image', 'voice', 'video', 'link', 'file', 'system', 'sticker']
      return manager().simulateRouting({
        conversationId: typeof input.conversationId === 'string' ? input.conversationId : '',
        text: typeof input.text === 'string' ? input.text : '',
        mentionsMe: input.mentionsMe === true,
        ignoreScope: input.ignoreScope !== false,
        ...(typeof input.type === 'string' && allowed.includes(input.type)
          ? {
              type: input.type as
                | 'text'
                | 'image'
                | 'voice'
                | 'video'
                | 'link'
                | 'file'
                | 'system'
                | 'sticker'
            }
          : {})
      })
    })
  )

  ipcMain.handle(
    EXTENSION_IPC.notificationsClear,
    guard((extensionId?: unknown): { removed: number } => {
      const id =
        typeof extensionId === 'string' && extensionId.trim() ? requireId(extensionId) : undefined
      return { removed: manager().clearNotifications(id) }
    })
  )
}

function requireId(value: unknown): string {
  const id = String(value || '').trim()
  if (!/^[a-z0-9.-]{3,128}$/.test(id)) throw new Error('扩展 id 不合法')
  return id
}

/** 模板 id 只允许稳定的短标识，不允许携带路径片段。 */
function requireTemplateId(value: unknown): string {
  const id = String(value || '').trim()
  if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(id)) throw new Error('模板 id 不合法')
  return id
}

function requirePath(value: unknown): string {
  const target = String(value || '').trim()
  if (!target || target.length > 4_096) throw new Error('路径不合法')
  if (!path.isAbsolute(target)) throw new Error('必须使用绝对路径')
  return target
}
