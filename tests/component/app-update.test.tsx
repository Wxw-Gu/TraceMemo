import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppUpdateState } from '../../src/shared/app-update'
import { AppUpdatePrompt } from '../../src/renderer/src/features/app-update/AppUpdatePrompt'
import { AboutPage } from '../../src/renderer/src/features/settings/pages/AboutPage'

let updateListener: ((state: AppUpdateState) => void) | undefined
const api = {
  checkAppUpdate: vi.fn(),
  cancelAppUpdate: vi.fn(),
  downloadAppUpdate: vi.fn(),
  getAppUpdateState: vi.fn(),
  installAppUpdate: vi.fn(),
  openAppUpdateDownloadPage: vi.fn(),
  onAppUpdateState: vi.fn((listener: (state: AppUpdateState) => void) => {
    updateListener = listener
    return vi.fn()
  }),
  revealAppLog: vi.fn(),
  getIgnoredUpdateVersion: vi.fn(async () => ''),
  setIgnoredUpdateVersion: vi.fn(async (version: string | null) => version ?? '')
}

describe('app update UI', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    updateListener = undefined
    // clearAllMocks 不清实现，逐个用例重设，避免上一条的"已忽略版本"串到下一题。
    api.getIgnoredUpdateVersion.mockResolvedValue('')
    api.setIgnoredUpdateVersion.mockImplementation(async (version: string | null) => version ?? '')
    Object.defineProperty(window, 'api', { configurable: true, value: api })
  })

  it('prompts once for a startup update and starts the download after navigation', async () => {
    const user = userEvent.setup()
    const state: AppUpdateState = {
      status: 'available',
      currentVersion: '1.9.0',
      delivery: 'automatic',
      version: '2.0.0',
      releaseNotes: '### 新增\n- 群记忆',
      source: 'startup',
      isSimulation: true
    }
    api.getAppUpdateState.mockResolvedValue(state)
    api.downloadAppUpdate.mockResolvedValue({ success: true, state })
    const onDownloadStart = vi.fn()

    render(<AppUpdatePrompt onDownloadStart={onDownloadStart} onNotice={vi.fn()} />)

    await screen.findByRole('alertdialog', { name: '发现新版本 v2.0.0' })
    expect(screen.getByLabelText('更新内容')).toHaveTextContent('群记忆')
    await user.click(screen.getByRole('button', { name: '立即下载' }))

    expect(onDownloadStart).toHaveBeenCalledOnce()
    expect(api.downloadAppUpdate).toHaveBeenCalledOnce()
    await waitFor(() =>
      expect(
        screen.queryByRole('alertdialog', { name: '发现新版本 v2.0.0' })
      ).not.toBeInTheDocument()
    )
  })

  it('stays quiet on startup for a version the user already ignored', async () => {
    api.getAppUpdateState.mockResolvedValue({
      status: 'available',
      currentVersion: '1.9.0',
      delivery: 'automatic',
      version: '2.0.0',
      source: 'startup',
      isSimulation: true
    })
    api.getIgnoredUpdateVersion.mockResolvedValue('2.0.0')

    render(<AppUpdatePrompt onDownloadStart={vi.fn()} onNotice={vi.fn()} />)

    await waitFor(() => expect(api.getIgnoredUpdateVersion).toHaveBeenCalled())
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.queryByRole('alertdialog', { name: '发现新版本 v2.0.0' })).not.toBeInTheDocument()
  })

  it('prompts again once a newer version supersedes the ignored one', async () => {
    api.getAppUpdateState.mockResolvedValue({
      status: 'available',
      currentVersion: '1.9.0',
      delivery: 'automatic',
      version: '2.1.0',
      source: 'startup',
      isSimulation: true
    })
    api.getIgnoredUpdateVersion.mockResolvedValue('2.0.0')

    render(<AppUpdatePrompt onDownloadStart={vi.fn()} onNotice={vi.fn()} />)

    await screen.findByRole('alertdialog', { name: '发现新版本 v2.1.0' })
  })

  it('persists the ignored version and closes the prompt immediately', async () => {
    const user = userEvent.setup()
    api.getAppUpdateState.mockResolvedValue({
      status: 'available',
      currentVersion: '1.9.0',
      delivery: 'automatic',
      version: '2.0.0',
      source: 'startup',
      isSimulation: true
    })
    const onNotice = vi.fn()

    render(<AppUpdatePrompt onDownloadStart={vi.fn()} onNotice={onNotice} />)

    await screen.findByRole('alertdialog', { name: '发现新版本 v2.0.0' })
    await user.click(screen.getByRole('button', { name: '忽略此版本' }))

    expect(api.setIgnoredUpdateVersion).toHaveBeenCalledWith('2.0.0')
    await waitFor(() =>
      expect(
        screen.queryByRole('alertdialog', { name: '发现新版本 v2.0.0' })
      ).not.toBeInTheDocument()
    )
    expect(onNotice).toHaveBeenCalledWith(expect.stringContaining('v2.0.0'))
    expect(api.downloadAppUpdate).not.toHaveBeenCalled()
  })

  it('restores the startup prompt from About', async () => {
    const user = userEvent.setup()
    api.getAppUpdateState.mockResolvedValue({
      status: 'up-to-date',
      currentVersion: '2.2.2',
      delivery: 'release-page',
      message: '已是最新版本'
    })
    api.getIgnoredUpdateVersion.mockResolvedValue('2.2.3')
    api.setIgnoredUpdateVersion.mockResolvedValue('')
    const onNotice = vi.fn()

    render(<AboutPage onNotice={onNotice} />)

    await screen.findByText('已忽略 v2.2.3 的更新提示')
    await user.click(screen.getByRole('button', { name: '恢复提示' }))

    expect(api.setIgnoredUpdateVersion).toHaveBeenCalledWith(null)
    expect(onNotice).toHaveBeenCalledWith('已恢复启动时的更新提示')
    await waitFor(() =>
      expect(screen.queryByText('已忽略 v2.2.3 的更新提示')).not.toBeInTheDocument()
    )
  })

  it('renders live transfer details and keeps simulated install inside the app', async () => {
    const user = userEvent.setup()
    api.getAppUpdateState.mockResolvedValue({
      status: 'downloading',
      currentVersion: '1.9.0',
      delivery: 'automatic',
      version: '2.0.0',
      percent: 76,
      transferred: 45.6 * 1024 * 1024,
      total: 60 * 1024 * 1024,
      bytesPerSecond: 3.8 * 1024 * 1024,
      isSimulation: true
    })
    api.installAppUpdate.mockResolvedValue({
      success: true,
      simulated: true,
      message: '开发模拟模式：更新安装动作已模拟，未实际退出应用。'
    })
    const onNotice = vi.fn()
    render(<AboutPage onNotice={onNotice} />)

    await screen.findByText('正在下载 v2.0.0')
    expect(screen.getByText('76%')).toBeVisible()
    expect(screen.getByText('45.6 MB / 60.0 MB')).toBeVisible()
    expect(screen.getByText('3.8 MB/s')).toBeVisible()

    act(() => {
      updateListener?.({
        status: 'downloaded',
        currentVersion: '1.9.0',
        delivery: 'automatic',
        version: '2.0.0',
        percent: 100,
        transferred: 60 * 1024 * 1024,
        total: 60 * 1024 * 1024,
        isSimulation: true
      })
    })
    await user.click(screen.getByRole('button', { name: '立即重启更新' }))

    expect(api.installAppUpdate).toHaveBeenCalledOnce()
    expect(onNotice).toHaveBeenCalledWith('开发模拟模式：更新安装动作已模拟，未实际退出应用。')
  })

  it('keeps cancellation and resume available when the initial state arrives late', async () => {
    const user = userEvent.setup()
    const state: AppUpdateState = {
      status: 'downloading',
      delivery: 'automatic',
      currentVersion: '1.0.0',
      version: '1.1.0',
      total: 4096,
      transferred: 1024,
      canCancel: true
    }
    let resolveInitial!: (state: AppUpdateState) => void
    api.getAppUpdateState.mockReturnValueOnce(
      new Promise<AppUpdateState>((resolve) => {
        resolveInitial = resolve
      })
    )
    render(<AboutPage onNotice={vi.fn()} />)
    act(() => updateListener?.(state))
    await act(async () => resolveInitial({ ...state, status: 'available', canCancel: false }))
    expect(await screen.findByText('剩余 3.0 KB')).toBeVisible()
    await user.click(screen.getByText('取消下载'))
    expect(api.cancelAppUpdate).toHaveBeenCalledOnce()
    act(() => updateListener?.({ ...state, status: 'available', canCancel: false }))
    await user.click(screen.getByRole('button', { name: '下载更新' }))
    expect(api.downloadAppUpdate).toHaveBeenCalledOnce()
    expect(api.checkAppUpdate).not.toHaveBeenCalled()
  })

  it('reports manual fallback failures and checks again before allowing a retry', async () => {
    const user = userEvent.setup()
    api.getAppUpdateState.mockResolvedValue({
      status: 'error',
      currentVersion: '1.0.0',
      delivery: 'release-page',
      error: '签名验证失败'
    })
    api.openAppUpdateDownloadPage.mockResolvedValueOnce({
      success: false,
      error: '无法打开下载页面'
    })
    const onNotice = vi.fn()
    render(<AboutPage onNotice={onNotice} />)
    expect(await screen.findByText('签名验证失败')).toBeVisible()
    await user.click(screen.getByText('手动下载'))
    expect(api.openAppUpdateDownloadPage).toHaveBeenCalledOnce()
    expect(onNotice).toHaveBeenCalledWith('无法打开下载页面')
    await user.click(screen.getByRole('button', { name: '重试' }))
    expect(api.checkAppUpdate).toHaveBeenCalledOnce()
    expect(api.downloadAppUpdate).not.toHaveBeenCalled()
    expect(api.installAppUpdate).not.toHaveBeenCalled()
  })

  it('keeps native updater diagnostics and macOS fallback controls off the Windows card', async () => {
    api.getAppUpdateState.mockResolvedValue({
      status: 'error',
      currentVersion: '1.0.0',
      delivery: 'automatic',
      message: '下载更新失败',
      error: 'fixture-diagnostic'
    })
    render(<AboutPage onNotice={vi.fn()} />)
    await screen.findByText('下载更新失败')
    expect(screen.queryByText('fixture-diagnostic')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '手动下载' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重试' })).toBeVisible()
  })

  it('opens the latest release page instead of downloading in unsigned macOS mode', async () => {
    const user = userEvent.setup()
    const state: AppUpdateState = {
      status: 'available',
      currentVersion: '2.2.2',
      delivery: 'release-page',
      version: '2.2.3',
      releaseNotes: '### 新增\n- 群记忆',
      source: 'startup'
    }
    api.getAppUpdateState.mockResolvedValue(state)
    api.openAppUpdateDownloadPage.mockResolvedValue({ success: true })
    const onDownloadStart = vi.fn()

    render(<AppUpdatePrompt onDownloadStart={onDownloadStart} onNotice={vi.fn()} />)
    await screen.findByRole('alertdialog', { name: '发现新版本 v2.2.3' })
    expect(screen.getByLabelText('更新内容')).toHaveTextContent('群记忆')
    await user.click(screen.getByRole('button', { name: '前往下载' }))

    expect(api.openAppUpdateDownloadPage).toHaveBeenCalledOnce()
    expect(api.downloadAppUpdate).not.toHaveBeenCalled()
    expect(onDownloadStart).not.toHaveBeenCalled()
  })

  it('shows a release-page action in About without progress UI', async () => {
    const user = userEvent.setup()
    api.getAppUpdateState.mockResolvedValue({
      status: 'available',
      currentVersion: '2.2.2',
      delivery: 'release-page',
      version: '2.2.3'
    })
    api.openAppUpdateDownloadPage.mockResolvedValue({ success: true })
    render(<AboutPage onNotice={vi.fn()} />)

    await screen.findByText('发现新版本 v2.2.3')
    expect(screen.getByText('当前版本：v2.2.2')).toBeVisible()
    expect(screen.getByText('最新版本：v2.2.3')).toBeVisible()
    expect(screen.getByRole('button', { name: '前往下载' })).toBeVisible()
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '前往下载' }))
    expect(api.openAppUpdateDownloadPage).toHaveBeenCalledOnce()
    expect(api.downloadAppUpdate).not.toHaveBeenCalled()
  })

  it.each([
    ['up-to-date', '已是最新版本', '检查更新'],
    ['error', '检查更新失败', '重试']
  ] as const)('renders the %s manual-check result', async (status, message, action) => {
    api.getAppUpdateState.mockResolvedValue({
      status,
      currentVersion: '2.2.2',
      delivery: 'release-page',
      message
    })
    render(<AboutPage onNotice={vi.fn()} />)

    await screen.findByText(message)
    expect(screen.getByRole('button', { name: action })).toBeVisible()
  })
})
