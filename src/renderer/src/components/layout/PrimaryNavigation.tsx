import React from 'react'
import { AppPage, PRIMARY_NAV_ITEMS } from './navigation'
import type { GroupExitMonitorState } from '../../../../shared/group-exit-monitor'
import type { ExtensionNavigationIcon } from '../../../../shared/extensions/manifest'
import type {
  ExtensionNotificationSummary,
  PinnedExtensionNavItem
} from '../../../../shared/extensions/types'

interface NavIconProps {
  page: AppPage
}

interface PrimaryNavigationProps {
  activePage: AppPage
  onPageChange: (page: AppPage) => void
  /** 可选外部注入（便于测试）；省略时自动从宿主加载并订阅变更。 */
  pinnedExtensions?: PinnedExtensionNavItem[]
  /** 可选外部注入（便于测试）；省略时自动从宿主加载扩展通知汇总。 */
  notificationSummary?: ExtensionNotificationSummary
  activePinnedExtensionId?: string | null
  onOpenPinnedExtension?: (item: PinnedExtensionNavItem) => void
}

function ExtensionNavIcon({ icon }: { icon: ExtensionNavigationIcon }): React.ReactElement {
  switch (icon) {
    case 'spark':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M12 3.5 14.3 9.7 20.5 12l-6.2 2.3L12 20.5l-2.3-6.2L3.5 12l6.2-2.3L12 3.5Z" />
        </svg>
      )
    case 'bot':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <rect x="5" y="7.5" width="14" height="10.5" rx="3" />
          <path d="M12 4.5v3" />
          <circle cx="9.5" cy="12.5" r="1" />
          <circle cx="14.5" cy="12.5" r="1" />
        </svg>
      )
    case 'digest':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M6 4.5h9l3 3v12H6z" />
          <path d="M9 10h6" />
          <path d="M9 13.5h6" />
          <path d="M9 17h4" />
        </svg>
      )
    case 'bell':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M7 16.5h10l-1.2-2.2V10a3.8 3.8 0 0 0-7.6 0v4.3L7 16.5Z" />
          <path d="M10.5 19a1.5 1.5 0 0 0 3 0" />
        </svg>
      )
    case 'media':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <rect x="4.5" y="6" width="15" height="12" rx="2" />
          <circle cx="9.5" cy="10.5" r="1.4" />
          <path d="m6.5 16 4-3.5 2.8 2.2 2.2-1.8 2 3.1" />
        </svg>
      )
    case 'compass':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <circle cx="12" cy="12" r="7.5" />
          <path d="m14.8 9.2-1.8 4.6-4.6 1.8 1.8-4.6 4.6-1.8Z" />
        </svg>
      )
    case 'message':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M5 6.5h14v9H9.5L6 18.5v-3H5v-9Z" />
        </svg>
      )
    case 'puzzle':
    default:
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M9.5 4.5h5v2a1.5 1.5 0 1 0 3 0v-2h1.5v15h-15v-15H5.5v2a1.5 1.5 0 1 1-3 0v-2H5" />
        </svg>
      )
  }
}

function NavIcon({ page }: NavIconProps): React.ReactElement {
  switch (page) {
    case 'archive':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M5 5.5h14v14H5z" />
          <path d="M8 8.5h8" />
          <path d="M8 12h8" />
          <path d="M8 15.5h5" />
        </svg>
      )
    case 'search':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <circle cx="10.5" cy="10.5" r="5.5" />
          <path d="m15 15 4 4" />
        </svg>
      )
    case 'report':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M7 4.5h7l3 3v12H7z" />
          <path d="M14 4.5v3h3" />
          <path d="M9.5 13.5h5" />
          <path d="M9.5 16.5h4" />
        </svg>
      )
    case 'exit-monitor':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M5.5 19V6.5h8V19" />
          <path d="M9.5 12h10" />
          <path d="m16.5 9 3 3-3 3" />
        </svg>
      )
    case 'extensions':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M9.5 4.5h5v2a1.5 1.5 0 1 0 3 0v-2h1.5v15h-15v-15H5.5v2a1.5 1.5 0 1 1-3 0v-2H5" />
          <path d="M8.5 12h7" />
          <path d="M8.5 16h4.5" />
        </svg>
      )
    case 'export':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M12 4.5v9" />
          <path d="m8.5 10 3.5 3.5 3.5-3.5" />
          <path d="M5.5 15.5v3h13v-3" />
        </svg>
      )
    case 'automation':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M13 4.5 7.5 13h4l-.5 6.5L16.5 11h-4z" />
        </svg>
      )
    case 'agent-hub':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <rect x="5" y="7" width="14" height="11" rx="3" />
          <path d="M12 4.5V7" />
          <circle cx="9.5" cy="12" r="1" />
          <circle cx="14.5" cy="12" r="1" />
          <path d="M9.5 15h5" />
        </svg>
      )
    case 'api':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M8 8.5 4.5 12 8 15.5" />
          <path d="m16 8.5 3.5 3.5-3.5 3.5" />
          <path d="m13.5 6.5-3 11" />
        </svg>
      )
    case 'settings':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <circle cx="12" cy="12" r="3" />
          <path d="M12 4.5v2" />
          <path d="M12 17.5v2" />
          <path d="M4.5 12h2" />
          <path d="M17.5 12h2" />
          <path d="m6.8 6.8 1.4 1.4" />
          <path d="m15.8 15.8 1.4 1.4" />
          <path d="m17.2 6.8-1.4 1.4" />
          <path d="m8.2 15.8-1.4 1.4" />
        </svg>
      )
  }
}

/** 发送能力探活间隔：轮询只为点亮导航红点，低频足够。 */
const SEND_CAPABILITY_POLL_MS = 30 * 60 * 1000
const formatUnreadCount = (count: number): string => (count > 99 ? '99+' : String(count))

export function PrimaryNavigation({
  activePage,
  onPageChange,
  pinnedExtensions: pinnedOverride,
  notificationSummary: notificationOverride,
  activePinnedExtensionId,
  onOpenPinnedExtension
}: PrimaryNavigationProps): React.ReactElement {
  const [unreadExitCount, setUnreadExitCount] = React.useState(0)
  const [sendUnavailable, setSendUnavailable] = React.useState(false)
  const [loadedPinned, setLoadedPinned] = React.useState<PinnedExtensionNavItem[]>([])
  const [loadedSummary, setLoadedSummary] = React.useState<ExtensionNotificationSummary>({
    totalUnread: 0,
    unpinnedUnread: 0,
    unreadByExtension: {}
  })

  const pinnedExtensions = pinnedOverride ?? loadedPinned
  const notificationSummary = notificationOverride ?? loadedSummary

  React.useEffect(() => {
    if (pinnedOverride && notificationOverride) return
    const api = typeof window !== 'undefined' ? window.api : undefined
    if (!api) return
    let disposed = false
    const refreshExtensionNavState = (): void => {
      if (!pinnedOverride && typeof api.listPinnedExtensionNav === 'function') {
        void api
          .listPinnedExtensionNav()
          .then((items) => {
            if (!disposed && Array.isArray(items)) setLoadedPinned(items)
          })
          .catch(() => undefined)
      }
      if (!notificationOverride && typeof api.getExtensionNotificationSummary === 'function') {
        void api
          .getExtensionNotificationSummary()
          .then((summary) => {
            if (!disposed && summary) setLoadedSummary(summary)
          })
          .catch(() => undefined)
      }
    }
    refreshExtensionNavState()
    const unsubscribe =
      typeof api.onExtensionChanged === 'function'
        ? api.onExtensionChanged(() => refreshExtensionNavState())
        : null
    return () => {
      disposed = true
      unsubscribe?.()
    }
  }, [pinnedOverride, notificationOverride])

  React.useEffect(() => {
    const api = typeof window !== 'undefined' ? window.api : undefined
    if (!api || typeof api.getPersonalWechatSendCapability !== 'function') return
    let disposed = false
    const checkSendCapability = (): void => {
      void api
        .getPersonalWechatSendCapability()
        .then((cap) => {
          if (!disposed) setSendUnavailable(Boolean(cap && cap.ready === false))
        })
        .catch(() => undefined)
    }
    checkSendCapability()
    const timer = window.setInterval(checkSendCapability, SEND_CAPABILITY_POLL_MS)
    const onVisibilityChange = (): void => {
      if (!document.hidden) checkSendCapability()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      disposed = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [activePage])

  React.useEffect(() => {
    const api = typeof window !== 'undefined' ? window.api : undefined
    if (!api || typeof api.getGroupExitMonitorState !== 'function') return
    let disposed = false
    const update = (state: GroupExitMonitorState): void => {
      if (disposed) return
      setUnreadExitCount(activePage === 'exit-monitor' ? 0 : state.unreadCount)
    }
    void api
      .getGroupExitMonitorState()
      .then(update)
      .catch(() => undefined)
    const unsubscribe =
      typeof api.onGroupExitMonitorState === 'function' ? api.onGroupExitMonitorState(update) : null
    return () => {
      disposed = true
      unsubscribe?.()
    }
  }, [activePage])

  React.useEffect(() => {
    if (activePage !== 'exit-monitor') return
    const api = typeof window !== 'undefined' ? window.api : undefined
    if (!api || typeof api.markGroupExitMonitorRead !== 'function') return
    setUnreadExitCount(0)
    void api.markGroupExitMonitorRead().catch(() => undefined)
  }, [activePage])

  const coreItems = PRIMARY_NAV_ITEMS.filter((item) =>
    ['archive', 'search', 'report', 'exit-monitor'].includes(item.id)
  )
  const toolItems = PRIMARY_NAV_ITEMS.filter((item) =>
    ['automation', 'extensions', 'agent-hub', 'export', 'api'].includes(item.id)
  )
  const settingsItem = PRIMARY_NAV_ITEMS.find((item) => item.id === 'settings')

  const renderBuiltInItem = (item: (typeof PRIMARY_NAV_ITEMS)[number]): React.ReactElement => {
    const unpinnedUnread = item.id === 'extensions' ? notificationSummary.unpinnedUnread : 0
    const titleParts = [item.label]
    if (item.id === 'extensions' && sendUnavailable) titleParts.push('当前暂无发送能力')
    if (unpinnedUnread > 0) titleParts.push(`${unpinnedUnread} 条未读扩展通知`)
    return (
      <button
        key={item.id}
        type="button"
        className={`primary-nav-item ${!activePinnedExtensionId && activePage === item.id ? 'active' : ''}`}
        onClick={() => onPageChange(item.id)}
        title={titleParts.join(' · ')}
      >
        <span className="primary-nav-mark" aria-hidden>
          <NavIcon page={item.id} />
        </span>
        <span className="primary-nav-label">{item.label}</span>
        {(item.id === 'exit-monitor' && unreadExitCount > 0) ||
        (item.id === 'extensions' && (sendUnavailable || unpinnedUnread > 0)) ? (
          <span className="primary-nav-item-badges">
            {item.id === 'exit-monitor' && unreadExitCount > 0 && (
              <span
                className="primary-nav-badge"
                data-overflow={unreadExitCount > 99 || undefined}
                data-wide={unreadExitCount > 9 || undefined}
              >
                {formatUnreadCount(unreadExitCount)}
              </span>
            )}
            {item.id === 'extensions' && sendUnavailable && (
              <span
                className="primary-nav-badge primary-nav-badge-warn"
                data-badge-kind="send-warning"
                title="当前暂无发送能力"
              >
                !
              </span>
            )}
            {unpinnedUnread > 0 && (
              <span
                className="primary-nav-badge primary-nav-badge-notification"
                data-badge-kind="extension-unread"
                data-overflow={unpinnedUnread > 99 || undefined}
                data-wide={unpinnedUnread > 9 || undefined}
                title={`未固定扩展有 ${unpinnedUnread} 条未读通知`}
              >
                {formatUnreadCount(unpinnedUnread)}
              </span>
            )}
          </span>
        ) : null}
      </button>
    )
  }

  return (
    <nav className="primary-navigation" aria-label="一级导航">
      <div className="primary-nav-group">
        <span className="primary-nav-group-label">工作区</span>
        {coreItems.map(renderBuiltInItem)}
      </div>
      <div className="primary-nav-group">
        <span className="primary-nav-group-label">工具</span>
        {toolItems.map(renderBuiltInItem)}
      </div>
      {pinnedExtensions.length > 0 && (
        <div className="primary-nav-group primary-nav-pinned-group">
          <span className="primary-nav-group-label">已固定扩展</span>
          {pinnedExtensions.map((item) => {
            const isActive = activePinnedExtensionId === item.extensionId
            const unread = notificationSummary.unreadByExtension[item.extensionId] ?? 0
            return (
              <button
                key={`ext:${item.extensionId}`}
                type="button"
                data-pinned-extension-id={item.extensionId}
                className={`primary-nav-item primary-nav-item-pinned ${isActive ? 'active' : ''}`}
                onClick={() => onOpenPinnedExtension?.(item)}
                title={
                  unread > 0
                    ? `${item.label}（${unread} 条未读通知）`
                    : `${item.label}（已固定扩展）`
                }
                aria-label={unread > 0 ? `${item.label}，${unread} 条未读通知` : item.label}
              >
                <span className="primary-nav-mark" aria-hidden>
                  <ExtensionNavIcon icon={item.icon} />
                </span>
                <span className="primary-nav-label">{item.label}</span>
                {unread > 0 && (
                  <span className="primary-nav-item-badges">
                    <span
                      className="primary-nav-badge primary-nav-badge-notification"
                      data-badge-kind="pinned-unread"
                      data-overflow={unread > 99 || undefined}
                      data-wide={unread > 9 || undefined}
                    >
                      {formatUnreadCount(unread)}
                    </span>
                  </span>
                )}
              </button>
            )
          })}
        </div>
      )}
      {settingsItem && (
        <div className="primary-nav-group primary-nav-settings-group">
          {renderBuiltInItem(settingsItem)}
        </div>
      )}
    </nav>
  )
}
