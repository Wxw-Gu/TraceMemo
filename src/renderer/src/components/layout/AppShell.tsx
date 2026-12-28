import React from 'react'
import { AccountSummary } from '../account/AccountSummary'
import { PrimaryNavigation } from './PrimaryNavigation'
import { AppPage, PRIMARY_NAV_ITEMS } from './navigation'
import type { PinnedExtensionNavItem } from '../../../../shared/extensions/types'
import brandIcon from '../../assets/brand-icon.svg'

interface SelfInfo {
  wxid: string
  nickname: string
  avatar?: string
  accountRoot: string
}

interface AppShellProps {
  activePage: AppPage
  selfInfo: SelfInfo | null
  dbReady: boolean
  dbConnecting?: boolean
  onPageChange: (page: AppPage) => void
  activePinnedExtensionId?: string | null
  onOpenPinnedExtension?: (item: PinnedExtensionNavItem) => void
  onOpenSettings: () => void
  onOpenGuide: () => void
  appearanceTheme?: 'system' | 'light' | 'dark'
  compactMode?: boolean
  toolbarExtra?: React.ReactNode
  children: React.ReactNode
}

function BrandLogo(): React.ReactElement {
  return (
    <div className="app-brand" title="TraceMemo（迹忆）" aria-label="TraceMemo（迹忆）">
      <img src={brandIcon} alt="" aria-hidden="true" />
    </div>
  )
}

export function AppShell({
  activePage,
  selfInfo,
  dbReady,
  dbConnecting = false,
  onPageChange,
  activePinnedExtensionId,
  onOpenPinnedExtension,
  onOpenSettings,
  onOpenGuide,
  appearanceTheme = 'system',
  compactMode = false,
  toolbarExtra,
  children
}: AppShellProps): React.ReactElement {
  const [navigationCompact, setNavigationCompact] = React.useState(compactMode)

  React.useEffect(() => {
    document.documentElement.dataset.theme = appearanceTheme
    return () => {
      delete document.documentElement.dataset.theme
    }
  }, [appearanceTheme])

  React.useEffect(() => {
    setNavigationCompact(compactMode)
  }, [compactMode])

  const activeItem = PRIMARY_NAV_ITEMS.find((item) => item.id === activePage)

  return (
    <div
      className={`app-shell theme-${appearanceTheme} ${navigationCompact ? 'is-navigation-compact' : ''}`}
    >
      <aside className="app-primary-rail">
        <div className="app-brand-row">
          <BrandLogo />
          <span className="app-brand-copy">
            <strong>TraceMemo</strong>
            <span>本地智能工作台</span>
          </span>
          <button
            type="button"
            className="app-sidebar-toggle"
            onClick={() => setNavigationCompact((value) => !value)}
            aria-label={navigationCompact ? '展开一级导航' : '收起一级导航'}
            title={navigationCompact ? '展开侧栏' : '收起侧栏'}
          >
            <span aria-hidden>{navigationCompact ? '›' : '‹'}</span>
          </button>
        </div>
        <PrimaryNavigation
          activePage={activePage}
          onPageChange={onPageChange}
          activePinnedExtensionId={activePinnedExtensionId}
          onOpenPinnedExtension={onOpenPinnedExtension}
        />
        <button
          type="button"
          className="app-guide-launcher"
          onClick={onOpenGuide}
          title="重新打开新手引导"
        >
          <span className="app-guide-launcher-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" focusable="false">
              <path d="M12 3 14.2 9.8 21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2L12 3Z" />
            </svg>
          </span>
          <span className="app-guide-launcher-label">新手引导</span>
        </button>
        <div className="app-rail-account">
          <AccountSummary
            selfInfo={selfInfo}
            dbReady={dbReady}
            dbConnecting={dbConnecting}
            compact={navigationCompact}
            onClick={onOpenSettings}
          />
        </div>
      </aside>
      <main className="app-shell-main" aria-label={activeItem?.label || '工作区'}>
        <header className="app-shell-toolbar">
          {toolbarExtra}
          <div className="app-shell-toolbar-status">
            <span className={`app-shell-connection ${dbReady ? 'is-ready' : ''}`} aria-hidden />
            <span>
              {dbReady ? '本地数据已连接' : dbConnecting ? '正在连接本地数据' : '本地数据未连接'}
            </span>
          </div>
        </header>
        <div className="app-shell-content">{children}</div>
      </main>
    </div>
  )
}
