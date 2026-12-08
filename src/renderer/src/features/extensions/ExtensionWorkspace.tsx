import * as React from 'react'
import {
  EXTENSION_PERMISSION_INFO,
  sortPermissionsByRisk,
  type ExtensionPermission
} from '../../../../shared/extensions/permissions'
import type {
  ExtensionLogEntry,
  ExtensionNotificationItem,
  ExtensionNotificationSummary,
  ExtensionPageDescriptor,
  ExtensionSystemHealth,
  InstalledExtension,
  PinnedExtensionNavItem
} from '../../../../shared/extensions/types'
import type {
  ExtensionTemplateEntry,
  ExtensionTemplateStatus
} from '../../../../shared/extensions/templates'
import type { ExtensionDeepLink } from '../../../../shared/extensions/types'
import { Button, Spinner, useToast } from '../../components/ui'
import { ExtensionPageHost } from './ExtensionPageHost'
import { CreateProjectDialog } from './CreateProjectDialog'
import { DevelopmentGuide } from './DevelopmentGuide'
import { ExtensionTemplateGallery } from './ExtensionTemplateGallery'
import { ExtensionRoutingPanel } from './ExtensionRoutingPanel'

const STATUS_LABELS: Record<InstalledExtension['runtime']['state'], string> = {
  inactive: '未运行',
  starting: '启动中',
  active: '运行中',
  error: '运行错误',
  crashed: '已停止'
}

function formatTimestamp(value: number): string {
  if (!value) return '—'
  return new Date(value).toLocaleString('zh-CN', { hour12: false })
}

function statusTone(extension: InstalledExtension): 'success' | 'warning' | 'danger' | 'muted' {
  if (!extension.enabled) return 'muted'
  if (extension.runtime.state === 'active') return 'success'
  if (extension.runtime.state === 'crashed' || extension.runtime.state === 'error') return 'danger'
  return 'warning'
}

const SEND_PERMISSIONS: ReadonlySet<ExtensionPermission> = new Set([
  'wechat.send.text',
  'wechat.send.image',
  'wechat.send.video',
  'wechat.send.voice'
])

function extensionRequiresSend(extension: InstalledExtension): boolean {
  return extension.permissions.some((permission) => SEND_PERMISSIONS.has(permission))
}

export interface ExtensionWorkspaceProps {
  /** 从其它页面跳过来时的定位目标。 */
  deepLink?: ExtensionDeepLink | null
  /** 消费后清空，避免返回再进来又跳一次。 */
  onConsumeDeepLink?: () => void
  /** 跳转到「设置 → 微信发送」。 */
  onOpenSendSettings?: () => void
}

export function ExtensionWorkspace({
  deepLink,
  onConsumeDeepLink,
  onOpenSendSettings
}: ExtensionWorkspaceProps = {}): React.ReactElement {
  const { toast } = useToast()
  const [extensions, setExtensions] = React.useState<InstalledExtension[]>([])
  const [selectedId, setSelectedId] = React.useState<string | null>(null)
  const [logs, setLogs] = React.useState<ExtensionLogEntry[]>([])
  const [busy, setBusy] = React.useState(false)
  const [page, setPage] = React.useState<ExtensionPageDescriptor | null>(null)
  const [pendingEnable, setPendingEnable] = React.useState<InstalledExtension | null>(null)
  const [pendingUninstall, setPendingUninstall] = React.useState<string | null>(null)
  const [health, setHealth] = React.useState<ExtensionSystemHealth | null>(null)
  const [templates, setTemplates] = React.useState<ExtensionTemplateStatus[]>([])
  const [templatesLoading, setTemplatesLoading] = React.useState(true)
  const [installingTemplate, setInstallingTemplate] = React.useState<string | null>(null)
  /** 右侧主区域：扩展列表、官方模板画廊、二次开发引导、通知中心或优先级管理。 */
  const [view, setView] = React.useState<
    'extensions' | 'templates' | 'guide' | 'notifications' | 'routing'
  >('extensions')
  /** 深链定位的模板：进入画廊时自动展开它。 */
  const [focusedTemplateId, setFocusedTemplateId] = React.useState<string | null>(null)
  /** 正在创建项目的模板；非空时显示创建对话框。 */
  const [creatingTemplate, setCreatingTemplate] = React.useState<ExtensionTemplateEntry | null>(
    null
  )
  /** 高风险权限的二次确认；低风险直接授权。 */
  const [pendingGrant, setPendingGrant] = React.useState<{
    extensionId: string
    permission: ExtensionPermission
  } | null>(null)
  /** 「转为正式安装」的二次确认。 */
  const [pendingConvert, setPendingConvert] = React.useState<InstalledExtension | null>(null)
  const [sendCapability, setSendCapability] = React.useState<{
    ready: boolean
    message?: string
  } | null>(null)
  const [sendMaskDismissed, setSendMaskDismissed] = React.useState(false)
  const [pinnedNavItems, setPinnedNavItems] = React.useState<PinnedExtensionNavItem[]>([])
  const [notifications, setNotifications] = React.useState<ExtensionNotificationItem[]>([])
  const [notificationSummary, setNotificationSummary] =
    React.useState<ExtensionNotificationSummary>({
      totalUnread: 0,
      unpinnedUnread: 0,
      unreadByExtension: {}
    })

  const refresh = React.useCallback(async (): Promise<void> => {
    const loadSendCap =
      typeof window.api?.getPersonalWechatSendCapability === 'function'
        ? window.api.getPersonalWechatSendCapability().catch(() => null)
        : Promise.resolve(null)
    const loadPinnedNav =
      typeof window.api?.listPinnedExtensionNav === 'function'
        ? window.api.listPinnedExtensionNav().catch(() => [])
        : Promise.resolve([])
    const loadNotifications =
      typeof window.api?.listExtensionNotifications === 'function'
        ? window.api.listExtensionNotifications().catch(() => [])
        : Promise.resolve([])
    const loadNotificationSummary =
      typeof window.api?.getExtensionNotificationSummary === 'function'
        ? window.api.getExtensionNotificationSummary().catch(() => ({
            totalUnread: 0,
            unpinnedUnread: 0,
            unreadByExtension: {}
          }))
        : Promise.resolve({ totalUnread: 0, unpinnedUnread: 0, unreadByExtension: {} })
    const [
      list,
      systemHealth,
      templateList,
      nextSendCap,
      nextPinnedNav,
      nextNotifications,
      nextSummary
    ] = await Promise.all([
      window.api.listExtensions(),
      window.api.getExtensionHealth().catch(() => null),
      window.api.listExtensionTemplates().catch(() => []),
      loadSendCap,
      loadPinnedNav,
      loadNotifications,
      loadNotificationSummary
    ])
    setExtensions(list)
    setHealth(systemHealth)
    setPinnedNavItems(nextPinnedNav)
    setNotifications(nextNotifications)
    setNotificationSummary(nextSummary)
    setTemplates(templateList)
    setSendCapability(nextSendCap)
    setTemplatesLoading(false)
    setSelectedId((current) => {
      if (current && list.some((item) => item.id === current)) return current
      return list[0]?.id ?? null
    })
  }, [])

  React.useEffect(() => {
    void refresh().catch(() => undefined)
    const unsubscribe = window.api.onExtensionChanged(() => {
      void refresh().catch(() => undefined)
    })
    return unsubscribe
  }, [refresh])

  /** 消费深链：只切视图与选中项，不触发任何安装/启用动作。 */
  React.useEffect(() => {
    if (!deepLink) return
    if (deepLink.development) {
      setView('guide')
    }
    if (deepLink.templateId) {
      setView('templates')
      setFocusedTemplateId(deepLink.templateId)
    }
    if (deepLink.extensionId) {
      setView('extensions')
      setSelectedId(deepLink.extensionId)
    }
    onConsumeDeepLink?.()
  }, [deepLink, onConsumeDeepLink])

  const selected = React.useMemo(
    () => extensions.find((item) => item.id === selectedId) ?? null,
    [extensions, selectedId]
  )
  const sendUnavailable = Boolean(sendCapability && sendCapability.ready === false)
  const selectedBlockedBySend = Boolean(
    sendUnavailable && selected && extensionRequiresSend(selected)
  )

  const selectedIdForLogs = selected?.id
  const selectedRuntimeState = selected?.runtime.state
  const selectedUpdatedAt = selected?.updatedAt

  React.useEffect(() => {
    if (!selectedIdForLogs) {
      setLogs([])
      return
    }
    let disposed = false
    void window.api
      .getExtensionLogs(selectedIdForLogs, 60)
      .then((entries) => {
        if (!disposed) setLogs(entries)
      })
      .catch(() => undefined)
    return () => {
      disposed = true
    }
  }, [selectedIdForLogs, selectedRuntimeState, selectedUpdatedAt])

  const run = async <T,>(action: () => Promise<T>, successMessage?: string): Promise<T | null> => {
    setBusy(true)
    try {
      return await action()
    } catch (error) {
      toast({
        title: '操作失败',
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive'
      })
      return null
    } finally {
      setBusy(false)
      if (successMessage) toast({ title: successMessage, variant: 'success' })
    }
  }

  const installFrom = async (kind: 'directory' | 'package'): Promise<void> => {
    const target =
      kind === 'directory'
        ? await window.api.pickExtensionDirectory()
        : await window.api.pickExtensionPackage()
    if (!target) return
    setBusy(true)
    try {
      const result =
        kind === 'directory'
          ? await window.api.installExtensionFromDirectory(target)
          : await window.api.installExtensionFromPackage(target)
      if (!result.success) {
        toast({
          title: '安装失败',
          description: result.error?.message || '扩展安装失败',
          variant: 'destructive'
        })
        return
      }
      await refresh()
      if (result.extension) setSelectedId(result.extension.id)
      toast({
        title: '扩展已安装',
        description: `${result.extension?.name || ''} ${result.extension?.version || ''}`.trim(),
        variant: 'success'
      })
    } finally {
      setBusy(false)
    }
  }

  const requestEnable = (extension: InstalledExtension): void => {
    if (sendUnavailable && extensionRequiresSend(extension)) {
      toast({
        title: '当前暂无发送能力',
        description: '当前仅支持打开页面预览，请先配置微信发送能力后再启用该扩展。',
        variant: 'destructive'
      })
      return
    }
    const risky = extension.permissions.filter(
      (permission) => EXTENSION_PERMISSION_INFO[permission].risk !== 'low'
    )
    if (risky.length > 0) {
      setPendingEnable(extension)
      return
    }
    void toggleEnabled(extension, true)
  }

  const toggleEnabled = async (extension: InstalledExtension, enabled: boolean): Promise<void> => {
    setPendingEnable(null)
    const result = await run(() => window.api.setExtensionEnabled(extension.id, enabled))
    if (result?.success) {
      toast({
        title: enabled ? '扩展已启用' : '扩展已停用',
        description: extension.name,
        variant: 'success'
      })
      await refresh()
    } else if (result && !result.success) {
      toast({
        title: enabled ? '启用失败' : '停用失败',
        description: result.error?.message || '操作失败',
        variant: 'destructive'
      })
    }
  }

  const confirmUninstall = async (extension: InstalledExtension): Promise<void> => {
    setPendingUninstall(null)
    const result = await run(() => window.api.uninstallExtension(extension.id, true))
    if (result?.success) {
      toast({ title: '扩展已卸载', description: '扩展数据已保留', variant: 'success' })
      await refresh()
    } else if (result && !result.success) {
      toast({
        title: '卸载失败',
        description: result.error?.message || '操作失败',
        variant: 'destructive'
      })
    }
  }

  /** 授权 manifest 新声明的权限；后台会重启，新能力立即生效。 */
  const grantPending = async (extension: InstalledExtension): Promise<void> => {
    if (extension.pendingPermissions.length === 0) return
    const result = await run(() =>
      window.api.grantExtensionPermissions(extension.id, extension.pendingPermissions)
    )
    if (result?.success) {
      toast({ title: '权限已更新', description: extension.name, variant: 'success' })
      await refresh()
    } else if (result && !result.success) {
      toast({
        title: '授权失败',
        description: result.error?.message || '操作失败',
        variant: 'destructive'
      })
    }
  }

  /** 重置损坏的扩展配置；损坏现场已经由存储层另存。 */
  const resetStorage = async (extension: InstalledExtension): Promise<void> => {
    const result = await run(() => window.api.resetExtensionStorage(extension.id))
    if (result?.success) {
      toast({ title: '配置已重置', description: extension.name, variant: 'success' })
      await refresh()
    } else if (result && !result.success) {
      toast({
        title: '重置失败',
        description: result.error?.message || '操作失败',
        variant: 'destructive'
      })
    }
  }

  const grantPermission = async (
    extension: InstalledExtension,
    permission: ExtensionPermission
  ): Promise<void> => {
    const result = await run(() => window.api.grantExtensionPermissions(extension.id, [permission]))
    setPendingGrant(null)
    if (result?.success) {
      toast({
        title: '已授权',
        description: EXTENSION_PERMISSION_INFO[permission].label,
        variant: 'success'
      })
      await refresh()
    } else if (result && !result.success) {
      toast({
        title: '授权失败',
        description: result.error?.message || '操作失败',
        variant: 'destructive'
      })
    }
  }

  const revokePermission = async (
    extension: InstalledExtension,
    permission: ExtensionPermission
  ): Promise<void> => {
    const result = await run(() => window.api.revokeExtensionPermission(extension.id, permission))
    if (result?.success) {
      toast({
        title: '已撤销',
        description: EXTENSION_PERMISSION_INFO[permission].label,
        variant: 'success'
      })
      await refresh()
    } else if (result && !result.success) {
      toast({
        title: '撤销失败',
        description: result.error?.message || '操作失败',
        variant: 'destructive'
      })
    }
  }

  /** 接受从备份恢复出来的配置；之后才允许启用该扩展。 */
  const acknowledgeStorage = async (extension: InstalledExtension): Promise<void> => {
    const result = await run(() => window.api.acknowledgeExtensionStorage(extension.id))
    if (result?.success) {
      toast({ title: '已接受恢复的配置', description: '现在可以启用该扩展', variant: 'success' })
      await refresh()
    }
  }

  /** 把状态记录的版本对齐到磁盘上的 manifest。 */
  const adoptInstalledCode = async (extension: InstalledExtension): Promise<void> => {
    const result = await run(() => window.api.adoptExtensionCode(extension.id))
    if (result?.success) {
      toast({ title: '已采用当前代码版本', description: extension.name, variant: 'success' })
      await refresh()
    }
  }

  /** 把升级过渡备份换回来。 */
  const rollbackUpgrade = async (extension: InstalledExtension): Promise<void> => {
    const result = await run(() => window.api.rollbackExtensionUpgrade(extension.id))
    if (result?.success) {
      toast({ title: '已回滚到备份版本', description: extension.name, variant: 'success' })
      await refresh()
    }
  }

  /** 确认「状态文件曾损坏并恢复」，只清除提示。 */
  const acknowledgeRecovery = async (): Promise<void> => {
    const result = await run(() => window.api.acknowledgeExtensionRecovery())
    if (result?.success) await refresh()
  }

  const installTemplate = async (templateId: string): Promise<void> => {
    setInstallingTemplate(templateId)
    try {
      const result = await window.api.installExtensionTemplate(templateId)
      if (!result.success) {
        toast({
          title: '模板安装失败',
          description: result.error?.message || '安装失败',
          variant: 'destructive'
        })
        return
      }
      await refresh()
      setView('extensions')
      if (result.extension) setSelectedId(result.extension.id)
      toast({
        title: '模板已安装',
        description: `${result.extension?.name || ''} 需要你确认权限后手动启用`.trim(),
        variant: 'success'
      })
    } catch (error) {
      toast({
        title: '模板安装失败',
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive'
      })
    } finally {
      setInstallingTemplate(null)
    }
  }

  /** 链接外部开发项目；目录由主进程再校验一次。 */
  const linkProject = async (): Promise<void> => {
    const directory = await window.api.pickExtensionProjectDirectory()
    if (!directory) return
    const result = await run(() => window.api.linkExtensionDevelopment(directory))
    if (result?.success) {
      toast({
        title: '已链接开发项目',
        description: '确认权限后即可启用；修改代码后可点「重新加载」',
        variant: 'success'
      })
      await refresh()
      setView('extensions')
      if (result.extension) setSelectedId(result.extension.id)
    } else if (result && !result.success) {
      toast({
        title: '链接失败',
        description: result.error?.message || '操作失败',
        variant: 'destructive'
      })
    }
  }

  const submitCreateProject = async (input: {
    extensionId: string
    name: string
  }): Promise<void> => {
    const template = creatingTemplate
    if (!template) return
    const targetDirectory = await window.api.pickExtensionProjectDirectory()
    if (!targetDirectory) return
    setInstallingTemplate(`create:${template.templateId}`)
    try {
      const result = await window.api.createExtensionProject({
        templateId: template.templateId,
        targetDirectory,
        extensionId: input.extensionId,
        name: input.name
      })
      if (!result.success) {
        toast({
          title: '创建项目失败',
          description: result.error?.message || '操作失败',
          variant: 'destructive'
        })
        return
      }
      setCreatingTemplate(null)
      toast({
        title: '项目已生成',
        description: result.projectPath || '',
        variant: 'success'
      })
      await refresh()
    } finally {
      setInstallingTemplate(null)
    }
  }

  const reloadDevelopment = async (extension: InstalledExtension): Promise<void> => {
    const result = await run(() => window.api.reloadExtensionDevelopment(extension.id))
    if (result?.success) {
      toast({ title: '已重新加载', description: extension.name, variant: 'success' })
    } else if (result && !result.success) {
      toast({
        title: '重新加载失败',
        description: result.error?.message || '操作失败',
        variant: 'destructive'
      })
    }
    await refresh()
  }

  const unlinkDevelopment = async (extension: InstalledExtension): Promise<void> => {
    const result = await run(() => window.api.unlinkExtensionDevelopment(extension.id, true))
    if (result?.success) {
      toast({
        title: '已移除开发链接',
        description: '外部源码目录没有被删除',
        variant: 'success'
      })
      await refresh()
    } else if (result && !result.success) {
      toast({
        title: '移除失败',
        description: result.error?.message || '操作失败',
        variant: 'destructive'
      })
    }
  }

  const convertDevelopment = async (extension: InstalledExtension): Promise<void> => {
    const result = await run(() => window.api.convertExtensionDevelopment(extension.id))
    if (result?.success) {
      toast({ title: '已转为正式安装', description: extension.name, variant: 'success' })
      await refresh()
    } else if (result && !result.success) {
      toast({
        title: '转换失败',
        description: result.error?.message || '操作失败',
        variant: 'destructive'
      })
    }
  }

  const exportProject = async (extension: InstalledExtension): Promise<void> => {
    const targetDirectory = await window.api.pickExtensionProjectDirectory()
    if (!targetDirectory) return
    const result = await run(() =>
      window.api.exportExtensionAsProject(extension.id, targetDirectory)
    )
    if (result?.success) {
      toast({
        title: '已导出为开发项目',
        description: result.projectPath || '',
        variant: 'success'
      })
      await refresh()
    } else if (result && !result.success) {
      toast({
        title: '导出失败',
        description: result.error?.message || '操作失败',
        variant: 'destructive'
      })
    }
  }

  const openDevelopmentSource = async (extension: InstalledExtension): Promise<void> => {
    const result = await window.api.openExtensionDevelopmentSource(extension.id)
    if (!result.success) {
      toast({
        title: '无法打开源码目录',
        description: result.error?.message || '目录不可用',
        variant: 'destructive'
      })
    }
  }

  const togglePinNavigation = async (extension: InstalledExtension): Promise<void> => {
    setBusy(true)
    try {
      const result = extension.pinnedToNav
        ? await window.api.unpinExtensionNav(extension.id)
        : await window.api.pinExtensionNav(
            extension.id,
            extension.navigation?.pageId || extension.pages[0]?.id
          )
      if (!result.success) {
        toast({
          title: extension.pinnedToNav ? '取消固定失败' : '固定到一级菜单失败',
          description: result.error?.message || '操作失败',
          variant: 'destructive'
        })
      } else {
        toast({
          title: extension.pinnedToNav ? '已从一级菜单移除' : '已固定到一级菜单',
          description: extension.pinnedToNav
            ? `${extension.name} 已取消固定`
            : `${extension.name} 已显示在设置上方`
        })
      }
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const movePinnedNavigation = async (extensionId: string, delta: -1 | 1): Promise<void> => {
    const ids = pinnedNavItems.map((item) => item.extensionId)
    const index = ids.indexOf(extensionId)
    const target = index + delta
    if (index < 0 || target < 0 || target >= ids.length) return
    const next = [...ids]
    ;[next[index], next[target]] = [next[target], next[index]]
    setBusy(true)
    try {
      await window.api.reorderPinnedExtensionNav(next)
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const openNotificationTarget = async (item: ExtensionNotificationItem): Promise<void> => {
    await window.api.markExtensionNotificationsRead?.({ id: item.id }).catch(() => undefined)
    const targetExtension = extensions.find((ext) => ext.id === item.extensionId)
    if (targetExtension && targetExtension.pages.length > 0) {
      try {
        const descriptor = await window.api.getExtensionPageUrl(
          item.extensionId,
          item.pageId || targetExtension.pages[0]?.id
        )
        setPage(descriptor)
        void refresh().catch(() => undefined)
        return
      } catch {
        // 页面不可用时退回该扩展详情。
      }
    }
    setSelectedId(item.extensionId)
    setView('extensions')
    void refresh().catch(() => undefined)
  }

  const markAllNotificationsRead = async (): Promise<void> => {
    await window.api.markExtensionNotificationsRead?.({ all: true }).catch(() => undefined)
    await refresh()
  }

  const clearAllNotifications = async (): Promise<void> => {
    await window.api.clearExtensionNotifications?.().catch(() => undefined)
    await refresh()
  }

  const selectedPinnedIndex = selected
    ? pinnedNavItems.findIndex((item) => item.extensionId === selected.id)
    : -1

  if (page) {
    return (
      <div className="extension-page-wrapper">
        <ExtensionPageHost
          descriptor={page}
          onBack={() => {
            setPage(null)
            void refresh().catch(() => undefined)
          }}
        />
        {selectedBlockedBySend && !sendMaskDismissed && (
          <div
            className="extension-send-unavailable-mask"
            role="region"
            aria-label="当前暂无发送能力提示"
          >
            <div className="extension-send-unavailable-card">
              <button
                type="button"
                className="extension-send-unavailable-close"
                aria-label="关闭提示并预览界面"
                title="关闭提示（仅预览界面，无法启用）"
                onClick={() => setSendMaskDismissed(true)}
              >
                ×
              </button>
              <div className="extension-send-unavailable-icon" aria-hidden>
                !
              </div>
              <h3>当前暂无发送能力</h3>
              <p>
                {sendCapability?.message ||
                  '当前未绑定个人微信或发送组件尚未就绪。你可以点击右上角 × 关闭遮罩预览界面，但无法保存启用。'}
              </p>
              <div className="extension-send-unavailable-actions">
                {onOpenSendSettings && (
                  <Button size="sm" onClick={onOpenSendSettings}>
                    前往配置微信发送能力
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => void refresh()}>
                  重新检测发送状态
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setSendMaskDismissed(true)}>
                  仅预览界面
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="extension-workspace">
      <header className="extension-workspace-toolbar">
        <div className="extension-workspace-title">
          <h2>扩展中心</h2>
          <span className="extension-count">{extensions.length} 个已安装</span>
        </div>
        <div className="extension-workspace-actions">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void linkProject()}>
            链接本地项目
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void installFrom('directory')}
          >
            安装目录
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void installFrom('package')}>
            安装 ZIP
          </Button>
        </div>
      </header>
      <aside className="extension-sidebar">
        <header className="extension-sidebar-header">
          <div>
            <h2>浏览</h2>
            <p>模板、通知与运行顺序</p>
          </div>
        </header>
        {health && health.registry.state !== 'ok' && (
          <div className="extension-health-banner">
            <span>
              {health.registry.state === 'unreadable'
                ? '扩展状态文件损坏且无法恢复，已停止写入以保留现场。请保留 extensions-state 下的损坏文件。'
                : health.registry.message || '扩展状态文件曾损坏，已自动恢复。'}
            </span>
            {health.registry.state !== 'unreadable' && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void acknowledgeRecovery()}
              >
                我知道了
              </Button>
            )}
          </div>
        )}
        <span className="extension-sidebar-section-label">资源与管理</span>
        <Button
          size="sm"
          variant={view === 'templates' ? 'default' : 'outline'}
          className="extension-template-entry"
          onClick={() => setView(view === 'templates' ? 'extensions' : 'templates')}
        >
          官方模板{templates.length > 0 ? ` (${templates.length})` : ''}
        </Button>
        <Button
          size="sm"
          variant="outline"
          className={
            view === 'guide' ? 'extension-template-entry is-active' : 'extension-template-entry'
          }
          onClick={() => setView(view === 'guide' ? 'extensions' : 'guide')}
        >
          二次开发
        </Button>
        <Button
          size="sm"
          variant={view === 'notifications' ? 'default' : 'outline'}
          className="extension-template-entry"
          onClick={() => setView(view === 'notifications' ? 'extensions' : 'notifications')}
        >
          扩展通知
          {notificationSummary.totalUnread > 0 ? ` (${notificationSummary.totalUnread})` : ''}
        </Button>
        <Button
          size="sm"
          variant={view === 'routing' ? 'default' : 'outline'}
          className="extension-template-entry"
          onClick={() => setView(view === 'routing' ? 'extensions' : 'routing')}
        >
          优先级管理
        </Button>
        <span className="extension-sidebar-section-label extension-installed-label">
          已安装扩展
        </span>
        <div className="extension-list" role="listbox" aria-label="已安装扩展">
          {extensions.length === 0 ? (
            <p className="extension-empty">还没有安装扩展。浏览官方模板，或从本地 ZIP 安装扩展。</p>
          ) : (
            extensions.map((extension) => {
              const needsSend = extensionRequiresSend(extension)
              const warnNoSend = sendUnavailable && needsSend
              return (
                <button
                  key={extension.id}
                  type="button"
                  role="option"
                  aria-selected={extension.id === selectedId}
                  className={`extension-list-item ${extension.id === selectedId ? 'is-active' : ''}`}
                  onClick={() => {
                    if (extension.id !== selectedId) setSendMaskDismissed(false)
                    setSelectedId(extension.id)
                  }}
                >
                  <span
                    className={`extension-status-dot tone-${warnNoSend ? 'danger' : statusTone(extension)}`}
                    aria-hidden
                  />
                  <span className="extension-list-main">
                    <span className="extension-list-name-row">
                      <span className="extension-list-name">{extension.name}</span>
                      {warnNoSend && (
                        <span
                          className="extension-send-warn-pill"
                          title="当前暂无发送能力，请先绑定个人微信"
                        >
                          <span className="extension-send-warn-bang" aria-hidden>
                            !
                          </span>
                          当前暂无发送能力
                        </span>
                      )}
                    </span>
                    <span className="extension-list-meta">
                      v{extension.version} ·{' '}
                      {warnNoSend
                        ? '暂无发送能力（已暂停）'
                        : extension.enabled
                          ? STATUS_LABELS[extension.runtime.state]
                          : '已停用'}
                    </span>
                  </span>
                </button>
              )
            })
          )}
        </div>
      </aside>

      <section
        className={`extension-detail ${selectedBlockedBySend && !sendMaskDismissed && view === 'extensions' ? 'is-send-blocked' : ''}`}
        aria-label="扩展详情"
      >
        {selectedBlockedBySend && !sendMaskDismissed && view === 'extensions' && (
          <div
            className="extension-send-unavailable-mask"
            role="region"
            aria-label="当前暂无发送能力遮罩"
          >
            <div className="extension-send-unavailable-card">
              <button
                type="button"
                className="extension-send-unavailable-close"
                aria-label="关闭提示并预览界面"
                title="关闭提示（可打开界面预览，无法启用）"
                onClick={() => setSendMaskDismissed(true)}
              >
                ×
              </button>
              <div className="extension-send-unavailable-icon" aria-hidden>
                !
              </div>
              <h3>当前暂无发送能力</h3>
              <p>
                {sendCapability?.message ||
                  '当前未绑定个人微信或发送组件尚未就绪。可点击右上角 × 关闭遮罩并打开界面预览，但无法启用该扩展。'}
              </p>
              <div className="extension-send-unavailable-actions">
                {onOpenSendSettings && (
                  <Button size="sm" onClick={onOpenSendSettings}>
                    前往配置微信发送能力
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => void refresh()}>
                  重新检测发送状态
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setSendMaskDismissed(true)}>
                  关闭提示并预览
                </Button>
              </div>
            </div>
          </div>
        )}
        {view === 'notifications' ? (
          <section className="extension-notifications-panel" aria-label="扩展通知中心">
            <header className="extension-detail-header">
              <div>
                <h3>扩展通知中心</h3>
                <p className="extension-detail-description">
                  汇总扩展主动发出的提醒；未固定到一级菜单的扩展未读数会自动聚合到左侧「扩展」角标。
                </p>
              </div>
              <div className="extension-detail-actions">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={notificationSummary.totalUnread === 0}
                  onClick={() => void markAllNotificationsRead()}
                >
                  全部标为已读
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={notifications.length === 0}
                  onClick={() => void clearAllNotifications()}
                >
                  清空通知
                </Button>
              </div>
            </header>
            {notifications.length === 0 ? (
              <div className="extension-detail-empty">
                <h3>暂无扩展通知</h3>
                <p>扩展调用通知能力后，提醒会显示在这里并支持一键跳转到对应扩展页面。</p>
              </div>
            ) : (
              <ul className="extension-notification-list">
                {notifications.map((item) => {
                  const levelLabel =
                    item.level === 'success'
                      ? '成功'
                      : item.level === 'warning'
                        ? '提醒'
                        : item.level === 'error'
                          ? '异常'
                          : '信息'
                  return (
                    <li
                      key={item.id}
                      className={`extension-notification-item level-${item.level} ${item.read ? 'is-read' : 'is-unread'}`}
                    >
                      <div className="extension-notification-meta">
                        <span
                          className={`extension-badge tone-${item.level === 'error' ? 'danger' : item.level === 'warning' ? 'warn' : item.level === 'success' ? 'ok' : 'neutral'}`}
                        >
                          {levelLabel}
                        </span>
                        <strong>{item.title}</strong>
                        <span className="extension-muted">{item.extensionName}</span>
                        {!item.read && <span className="extension-notification-dot">未读</span>}
                      </div>
                      {item.body && <p className="extension-notification-body">{item.body}</p>}
                      <div className="extension-notification-actions">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => void openNotificationTarget(item)}
                        >
                          查看页面
                        </Button>
                        {!item.read && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              void window.api
                                .markExtensionNotificationsRead?.({ id: item.id })
                                .then(() => refresh())
                                .catch(() => undefined)
                            }}
                          >
                            标记已读
                          </Button>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        ) : view === 'routing' ? (
          <ExtensionRoutingPanel extensions={extensions} />
        ) : view === 'guide' ? (
          <DevelopmentGuide
            onBack={() => setView('extensions')}
            onCreateProject={() => setView('templates')}
            onLinkProject={() => void linkProject()}
          />
        ) : view === 'templates' ? (
          <ExtensionTemplateGallery
            templates={templates}
            loading={templatesLoading}
            busyId={installingTemplate}
            onInstall={(templateId) => void installTemplate(templateId)}
            focusTemplateId={focusedTemplateId}
            onCreateProject={(templateId) => {
              const found = templates.find((item) => item.template.templateId === templateId)
              if (found) setCreatingTemplate(found.template)
            }}
          />
        ) : !selected ? (
          <div className="extension-detail-empty">
            <h3>选择左侧的扩展</h3>
            <p>安装后在这里查看权限、页面、自动化动作与执行日志。</p>
          </div>
        ) : (
          <>
            <header className="extension-detail-header">
              <div>
                <div className="extension-detail-title">
                  <h3>{selected.name}</h3>
                  <span className="extension-version">v{selected.version}</span>
                  <span className={`extension-badge tone-${statusTone(selected)}`}>
                    {selected.enabled ? STATUS_LABELS[selected.runtime.state] : '已停用'}
                  </span>
                </div>
                <p className="extension-detail-description">
                  {selected.description || '该扩展没有提供描述。'}
                </p>
                <p className="extension-detail-id">{selected.id}</p>
                {!selected.compatibility.compatible && (
                  <p className="extension-incompatible">
                    {selected.compatibility.reason || '扩展与当前版本不兼容'}
                  </p>
                )}
                {selected.storage.state !== 'ok' && (
                  <div className="extension-runtime-error extension-alert-row">
                    <span>
                      {selected.storage.state === 'recovered-from-backup'
                        ? '扩展配置曾损坏，已从备份恢复；确认前不会启动。'
                        : '扩展配置损坏且没有可用备份，写入已停止。可在下方重置配置。'}
                    </span>
                    {selected.storage.state === 'recovered-from-backup' && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => void acknowledgeStorage(selected)}
                      >
                        使用恢复的配置
                      </Button>
                    )}
                  </div>
                )}
                {selected.runtime.note && (
                  <p className="extension-muted">{selected.runtime.note}</p>
                )}
                {selected.runtime.lastError && (
                  <div className="extension-runtime-error extension-alert-row">
                    <span>{selected.runtime.lastError}</span>
                    {selected.runtime.lastError.includes('升级可能中断') && (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => void adoptInstalledCode(selected)}
                        >
                          采用当前代码
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => void rollbackUpgrade(selected)}
                        >
                          回滚到备份
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </div>
              <div className="extension-detail-actions">
                <Button
                  size="sm"
                  variant={selected.enabled ? 'outline' : 'default'}
                  disabled={
                    busy ||
                    !selected.compatibility.compatible ||
                    (selectedBlockedBySend && !selected.enabled)
                  }
                  title={
                    selectedBlockedBySend && !selected.enabled
                      ? '当前暂无发送能力，仅可打开页面预览，无法启用'
                      : undefined
                  }
                  onClick={() =>
                    selected.enabled ? void toggleEnabled(selected, false) : requestEnable(selected)
                  }
                >
                  {selected.enabled ? '停用' : '启用'}
                </Button>
                {selected.pages.length > 0 && (
                  <>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        void window.api
                          .getExtensionPageUrl(selected.id, selected.pages[0]?.id)
                          .then(setPage)
                          .catch(() => undefined)
                      }}
                    >
                      打开页面
                    </Button>
                    <Button
                      size="sm"
                      variant={selected.pinnedToNav ? 'outline' : 'ghost'}
                      disabled={busy}
                      onClick={() => void togglePinNavigation(selected)}
                    >
                      {selected.pinnedToNav ? '取消固定' : '固定到一级菜单'}
                    </Button>
                    {selected.pinnedToNav && pinnedNavItems.length > 1 && (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy || selectedPinnedIndex <= 0}
                          onClick={() => void movePinnedNavigation(selected.id, -1)}
                        >
                          上移
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={
                            busy ||
                            selectedPinnedIndex < 0 ||
                            selectedPinnedIndex >= pinnedNavItems.length - 1
                          }
                          onClick={() => void movePinnedNavigation(selected.id, 1)}
                        >
                          下移
                        </Button>
                      </>
                    )}
                  </>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void window.api.openExtensionDataDir(selected.id)}
                >
                  数据目录
                </Button>
              </div>
            </header>

            <div className="extension-detail-grid">
              <section className="extension-card">
                <h4>页面</h4>
                {selected.pages.length === 0 ? (
                  <p className="extension-muted">该扩展没有注册页面。</p>
                ) : (
                  <ul className="extension-page-list">
                    {selected.pages.map((item) => (
                      <li key={item.id}>
                        <span>{item.title}</span>
                        <Button
                          size="sm"
                          variant="link"
                          onClick={() => {
                            void window.api
                              .getExtensionPageUrl(selected.id, item.id)
                              .then(setPage)
                              .catch(() => undefined)
                          }}
                        >
                          打开
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {selected.development && (
                <section className="extension-card">
                  <div className="extension-card-header">
                    <h4>开发模式</h4>
                    <span
                      className={`extension-grant ${selected.development.available ? 'is-granted' : ''}`}
                    >
                      {selected.development.available ? '源码可用' : '源码不可用'}
                    </span>
                  </div>
                  <p className="extension-muted extension-source-path">
                    {selected.development.sourcePath || '未记录源码路径'}
                  </p>
                  {!selected.development.available && (
                    <p className="extension-runtime-error">
                      源码目录被移动或删除。扩展配置与规则都还在，重新链接后即可继续。
                    </p>
                  )}
                  {pendingConvert?.id === selected.id && (
                    <div className="extension-confirm-block">
                      <p>
                        将把当前源码<strong>复制</strong>到 TraceMemo
                        用户数据目录，之后运行的是这份安装副本。
                        外部源码目录不会被删除，但你之后对它的修改<strong>不会</strong>
                        自动同步过去。
                        转换会停止当前后台，转换后保持「未启用」；已有配置、规则与缓存都保留。
                      </p>
                      <div className="extension-confirm-actions">
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => {
                            const target = pendingConvert
                            setPendingConvert(null)
                            if (target) void convertDevelopment(target)
                          }}
                        >
                          确认转换
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setPendingConvert(null)}>
                          取消
                        </Button>
                      </div>
                    </div>
                  )}
                  <div className="extension-detail-actions">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || !selected.development.available}
                      onClick={() => void reloadDevelopment(selected)}
                    >
                      重新加载
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy || !selected.development.available}
                      onClick={() => void openDevelopmentSource(selected)}
                    >
                      打开源码目录
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setPendingConvert(selected)}
                    >
                      转为正式安装
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void unlinkDevelopment(selected)}
                    >
                      移除链接
                    </Button>
                  </div>
                </section>
              )}

              <section className="extension-card">
                <div className="extension-card-header">
                  <h4>权限</h4>
                  {selected.pendingPermissions.length > 0 && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void grantPending(selected)}
                    >
                      授权新增权限
                    </Button>
                  )}
                </div>
                {selected.pendingPermissions.length > 0 && (
                  <p className="extension-muted">
                    新版本申请了 {selected.pendingPermissions.length} 项尚未授予的权限，当前不可用。
                  </p>
                )}
                {selected.permissions.length === 0 ? (
                  <p className="extension-muted">未申请任何权限。</p>
                ) : (
                  <ul className="extension-permission-list">
                    {sortPermissionsByRisk(selected.permissions).map((permission) => (
                      <li key={permission}>
                        <div>
                          <span className="extension-permission-label">
                            {EXTENSION_PERMISSION_INFO[permission].label}
                          </span>
                          <span
                            className={`extension-permission-risk risk-${EXTENSION_PERMISSION_INFO[permission].risk}`}
                          >
                            {EXTENSION_PERMISSION_INFO[permission].risk === 'high'
                              ? '高'
                              : EXTENSION_PERMISSION_INFO[permission].risk === 'medium'
                                ? '中'
                                : '低'}
                          </span>
                        </div>
                        <p>{EXTENSION_PERMISSION_INFO[permission].description}</p>
                        {selected.grantedPermissions.includes(permission) ? (
                          <div className="extension-permission-actions">
                            <span className="extension-grant is-granted">已授予</span>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => void revokePermission(selected, permission)}
                            >
                              撤销
                            </Button>
                          </div>
                        ) : (
                          <div className="extension-permission-actions">
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => {
                                if (EXTENSION_PERMISSION_INFO[permission].risk === 'high') {
                                  setPendingGrant({ extensionId: selected.id, permission })
                                } else {
                                  void grantPermission(selected, permission)
                                }
                              }}
                            >
                              授权
                            </Button>
                          </div>
                        )}
                        {pendingGrant?.extensionId === selected.id &&
                          pendingGrant.permission === permission && (
                            <div className="extension-confirm-row">
                              <span>
                                该权限可以代替你执行敏感操作，确认授予「
                                {EXTENSION_PERMISSION_INFO[permission].label}」？
                              </span>
                              <Button
                                size="sm"
                                disabled={busy}
                                onClick={() => void grantPermission(selected, permission)}
                              >
                                确认授权
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setPendingGrant(null)}
                              >
                                取消
                              </Button>
                            </div>
                          )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="extension-card extension-card-wide">
                <h4>自动化动作</h4>
                {selected.automationActions.length === 0 ? (
                  <p className="extension-muted">该扩展没有注册自动化动作。</p>
                ) : (
                  <ul className="extension-action-list">
                    {selected.automationActions.map((action) => (
                      <li key={action.id}>
                        <span>{action.title}</span>
                        <span
                          className={`extension-grant ${action.registered ? 'is-granted' : ''}`}
                        >
                          {action.registered ? '已注册' : '未注册'}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="extension-card extension-card-wide">
                <div className="extension-card-header">
                  <h4>运行日志</h4>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      void window.api.clearExtensionLogs(selected.id).then(() => setLogs([]))
                    }}
                  >
                    清空
                  </Button>
                </div>
                {logs.length === 0 ? (
                  <p className="extension-muted">暂无日志。</p>
                ) : (
                  <ul className="extension-log-list">
                    {logs.map((entry) => (
                      <li key={entry.id} className={`log-${entry.level}`}>
                        <span className="extension-log-time">{formatTimestamp(entry.at)}</span>
                        <span className="extension-log-source">
                          {entry.source === 'extension' ? '扩展' : '宿主'}
                        </span>
                        <span className="extension-log-message">{entry.message}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>

            <footer className="extension-detail-footer">
              <span>安装于 {formatTimestamp(selected.installedAt)}</span>
              {!selected.development && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void exportProject(selected)}
                >
                  导出为开发项目
                </Button>
              )}
              {selected.storage.state === 'unrecovered' && (
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => void resetStorage(selected)}
                >
                  重置配置
                </Button>
              )}
              {pendingUninstall === selected.id ? (
                <span className="extension-uninstall-confirm">
                  卸载后扩展代码会被移除，配置与数据默认保留。
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={() => void confirmUninstall(selected)}
                  >
                    确认卸载
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setPendingUninstall(null)}>
                    取消
                  </Button>
                </span>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => setPendingUninstall(selected.id)}>
                  卸载
                </Button>
              )}
            </footer>
          </>
        )}
      </section>

      {creatingTemplate && (
        <CreateProjectDialog
          template={creatingTemplate}
          busy={installingTemplate === `create:${creatingTemplate.templateId}`}
          onCancel={() => setCreatingTemplate(null)}
          onSubmit={(input) => void submitCreateProject(input)}
        />
      )}

      {pendingEnable && (
        <div className="extension-modal-backdrop" role="dialog" aria-modal="true">
          <div className="extension-modal">
            <h3>启用「{pendingEnable.name}」</h3>
            <p>该扩展会获得以下权限。扩展代码在独立进程中运行，但仍属于受信任的本地代码。</p>
            <ul className="extension-permission-list">
              {sortPermissionsByRisk(pendingEnable.permissions).map(
                (permission: ExtensionPermission) => (
                  <li key={permission}>
                    <div>
                      <span className="extension-permission-label">
                        {EXTENSION_PERMISSION_INFO[permission].label}
                      </span>
                    </div>
                    <p>{EXTENSION_PERMISSION_INFO[permission].description}</p>
                  </li>
                )
              )}
            </ul>
            <div className="extension-modal-actions">
              <Button variant="ghost" onClick={() => setPendingEnable(null)}>
                取消
              </Button>
              <Button onClick={() => void toggleEnabled(pendingEnable, true)}>确认启用</Button>
            </div>
          </div>
        </div>
      )}

      {busy && (
        <div className="extension-busy" aria-live="polite">
          <Spinner />
        </div>
      )}
    </div>
  )
}
