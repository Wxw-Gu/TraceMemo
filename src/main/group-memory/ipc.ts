import { renderFriendCard } from './card'
import { ipcMain } from 'electron'
import type {
  GroupMemoryClearScope,
  GroupMemoryConflictResolution,
  GroupMemoryExtractRequest,
  GroupMemoryKind,
  GroupMemoryPreviewRequest,
  GroupMemorySettingsPatch,
  GroupMemorySubject
} from '../../shared/group-memory'
import type { GroupMemoryService } from './service'

function requireService(getService: () => GroupMemoryService | null): GroupMemoryService {
  const service = getService()
  if (!service) throw new Error('群记忆服务尚未就绪')
  return service
}

export function registerGroupMemoryIpcHandlers(
  getService: () => GroupMemoryService | null
): void {
  ipcMain.handle('group-memory:card', (_, req) => renderFriendCard(req))
  ipcMain.handle('group-memory:profile', (_,req)=>requireService(getService).profileAction(req))
  ipcMain.handle('group-memory:getOverview', (_, conversationKey: string) =>
    requireService(getService).getOverview(String(conversationKey || '').trim())
  )

  ipcMain.handle(
    'group-memory:getSubjectDetail',
    (_, payload: { conversationKey: string; subject: GroupMemorySubject }) =>
      requireService(getService).getSubjectDetail(
        String(payload?.conversationKey || '').trim(),
        payload.subject,
        false
      )
  )

  ipcMain.handle(
    'group-memory:resolveEvidence',
    (_, payload: { conversationKey: string; entryId: string }) =>
      requireService(getService).resolveEntryEvidence(
        String(payload?.conversationKey || '').trim(),
        String(payload?.entryId || '').trim()
      )
  )

  ipcMain.handle(
    'group-memory:createManualEntry',
    (
      _,
      payload: {
        conversationKey: string
        subject: GroupMemorySubject
        kind: GroupMemoryKind
        summary: string
        expiresAtMs?: number
        pinned?: boolean
      }
    ) => requireService(getService).createManualEntry(payload)
  )

  ipcMain.handle(
    'group-memory:confirmEntry',
    (_, payload: { conversationKey: string; entryId: string; expectedRevision: number }) =>
      requireService(getService).confirmEntry(payload)
  )

  ipcMain.handle(
    'group-memory:confirmEntriesBatch',
    (_, payload: { conversationKey: string; entryIds: string[] }) =>
      requireService(getService).confirmEntriesBatch(payload)
  )

  ipcMain.handle(
    'group-memory:repairZeroOutputHistory',
    (_, payload: { conversationKey: string; subject?: GroupMemorySubject }) =>
      requireService(getService).repairZeroOutputHistory(payload)
  )

  ipcMain.handle(
    'group-memory:updateEntry',
    (
      _,
      payload: {
        conversationKey: string
        entryId: string
        expectedRevision: number
        summary?: string
        kind?: GroupMemoryKind
        locked?: boolean
        pinned?: boolean
        expiresAtMs?: number | null
        needsExpiryDate?: boolean
      }
    ) => requireService(getService).updateEntry(payload)
  )

  ipcMain.handle(
    'group-memory:setAllowReply',
    (
      _,
      payload: {
        conversationKey: string
        entryId: string
        allowReply: boolean
        expectedRevision: number
      }
    ) => requireService(getService).setAllowReply(payload)
  )

  ipcMain.handle(
    'group-memory:resolveConflict',
    (_, payload: { conversationKey: string; resolution: GroupMemoryConflictResolution }) =>
      requireService(getService).resolveConflict(payload.conversationKey, payload.resolution)
  )

  ipcMain.handle(
    'group-memory:forgetEntry',
    (
      _,
      payload: {
        conversationKey: string
        entryId: string
        expectedRevision?: number
        reason?: 'forgotten' | 'ignored'
      }
    ) => requireService(getService).forgetEntry(payload)
  )

  ipcMain.handle(
    'group-memory:upsertTag',
    (
      _,
      payload: {
        conversationKey: string
        subject: GroupMemorySubject
        tagId?: string
        name: string
      }
    ) => requireService(getService).upsertTag(payload)
  )

  ipcMain.handle(
    'group-memory:deleteTag',
    (_, payload: { conversationKey: string; tagId: string }) =>
      requireService(getService).deleteTag(payload.conversationKey, payload.tagId)
  )

  ipcMain.handle(
    'group-memory:getSettings',
    (_, payload: { conversationKey: string; senderId?: string }) =>
      requireService(getService).getSettings(payload.conversationKey, payload.senderId)
  )

  ipcMain.handle(
    'group-memory:saveSettings',
    (
      _,
      payload: {
        scopeType: 'account' | 'group' | 'member'
        conversationKey: string
        senderId?: string
        patch: GroupMemorySettingsPatch
      }
    ) => requireService(getService).saveSettings(payload)
  )

  ipcMain.handle(
    'group-memory:resetSettingsKey',
    (
      _,
      payload: {
        scopeType: 'group' | 'member'
        conversationKey: string
        senderId?: string
        keys: Array<keyof GroupMemorySettingsPatch>
      }
    ) => requireService(getService).resetSettingsKey(payload)
  )

  ipcMain.handle('group-memory:clearScope', (_, scope: GroupMemoryClearScope) => {
    requireService(getService).clearScope(scope)
    return { success: true as const }
  })

  ipcMain.handle('group-memory:preflightExtract', (_, request: GroupMemoryExtractRequest) =>
    requireService(getService).preflightExtract(request)
  )

  ipcMain.handle(
    'group-memory:runExtract',
    (_, payload: { request: GroupMemoryExtractRequest; taskId?: string }) =>
      requireService(getService).runExtract(payload.request, payload.taskId)
  )

  ipcMain.handle('group-memory:cancelExtract', (_, taskId: string) =>
    requireService(getService).cancelExtract(String(taskId || '').trim())
  )

  ipcMain.handle('group-memory:pauseExtract', (_, taskId: string) =>
    requireService(getService).pauseExtract(String(taskId || '').trim())
  )

  ipcMain.handle('group-memory:startPreflightTask', (_, request: GroupMemoryExtractRequest) =>
    requireService(getService).startOrAttachPreflightTask(request)
  )

  ipcMain.handle(
    'group-memory:startBackgroundExtractTask',
    (_, payload: { request: GroupMemoryExtractRequest; preflightTaskId?: string }) =>
      requireService(getService).startBackgroundExtractTask(payload)
  )

  ipcMain.handle(
    'group-memory:resumeBackgroundTask',
    (
      _,
      payload: {
        taskId: string
        retryFailedOnly?: boolean
        additionalAiCalls?: number
        additionalTokens?: number
      }
    ) => requireService(getService).resumeBackgroundTask(payload)
  )

  ipcMain.handle('group-memory:pauseBackgroundTask', (_, taskId: string) =>
    requireService(getService).pauseBackgroundTask(String(taskId || '').trim())
  )

  ipcMain.handle('group-memory:cancelBackgroundTask', (_, taskId: string) =>
    requireService(getService).cancelBackgroundTask(String(taskId || '').trim())
  )

  ipcMain.handle('group-memory:listBackgroundTasks', (_, conversationKey?: string) =>
    requireService(getService).listBackgroundTasks(conversationKey ? String(conversationKey) : undefined)
  )

  ipcMain.handle('group-memory:getBackgroundTask', (_, taskId: string) =>
    requireService(getService).getBackgroundTask(String(taskId || '').trim())
  )

  ipcMain.handle(
    'group-memory:inspectReplyContext',
    (
      _,
      payload: {
        conversationKey: string
        senderId?: string
        question: string
        ignoredEntryIds?: string[]
      }
    ) => requireService(getService).inspectReplyContext(payload)
  )

  ipcMain.handle('group-memory:generateReplyPreview', (_, request: GroupMemoryPreviewRequest) =>
    requireService(getService).generateReplyPreview(request)
  )
}
