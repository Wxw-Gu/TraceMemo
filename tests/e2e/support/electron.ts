import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { resolve } from 'path'
import { loadEnv } from 'vite'

const DEFAULT_WINDOW_CLOSE_DELAY_MS = 2000

export interface TestApplication {
  app: ElectronApplication
  page: Page
  userData: string
  close: () => Promise<void>
}

export async function launchTestApp(
  options: {
    mode?: 'connected' | 'disconnected'
    /** 让模板市场 IPC 返回确定性的合成目录，供社区模板市场页视觉/行为用例使用。 */
    templateMarket?: 'off' | 'fixture'
    userData?: string
    largeContacts?: number
    corruptCache?: boolean
    aiFailure?: string
    updateSimulation?: boolean
    unsignedMacUpdate?: boolean
    realtimeReorder?: boolean
    now?: number
    appearanceTheme?: 'light' | 'dark'
    stableUserData?: string
    uiRedesignDemo?: boolean
    atlasDemo?: boolean
    groupMemoryDemo?: boolean
  } = {}
): Promise<TestApplication> {
  const ownsDirectory = !options.userData || Boolean(options.stableUserData)
  const userData =
    options.userData ||
    (options.stableUserData
      ? resolve(options.stableUserData)
      : mkdtempSync(resolve(tmpdir(), 'wxe-e2e-')))
  if (options.stableUserData) rmSync(userData, { recursive: true, force: true })
  const localTestEnv = loadEnv('test', process.cwd(), 'WXE_E2E_')
  const configuredCloseDelay = Number(
    process.env.WXE_E2E_CLOSE_DELAY_MS ?? localTestEnv.WXE_E2E_CLOSE_DELAY_MS
  )
  const closeDelayMs = Number.isFinite(configuredCloseDelay)
    ? Math.max(0, configuredCloseDelay)
    : DEFAULT_WINDOW_CLOSE_DELAY_MS
  const app = await electron.launch({
    // 无 GPU 的 CI/沙箱环境里 Chromium 会因为 "GPU process isn't usable" 直接退出。
    // 显式关掉 GPU 只影响渲染后端，不影响被测 UI 行为，也不影响截图内容。
    args: [
      ...(process.env.WXE_E2E_DISABLE_GPU === '1'
        ? ['--disable-gpu', '--disable-software-rasterizer']
        : []),
      resolve('tests/e2e/support/electron-main.cjs')
    ],
    env: {
      ...process.env,
      WXE_E2E_USER_DATA: userData,
      WXE_E2E_MODE: options.mode || 'connected',
      WXE_E2E_LARGE_CONTACTS: String(options.largeContacts || 0),
      WXE_E2E_CORRUPT_CACHE: options.corruptCache ? '1' : '0',
      WXE_E2E_AI_FAILURE: options.aiFailure || '',
      WXE_E2E_UPDATE_SIMULATION: options.updateSimulation ? '1' : '0',
      WXE_E2E_UNSIGNED_MAC_UPDATE: options.unsignedMacUpdate ? '1' : '0',
      WXE_E2E_REALTIME_REORDER: options.realtimeReorder ? '1' : '0',
      WXE_E2E_NOW_MS: options.now ? String(options.now) : '',
      WXE_E2E_APPEARANCE_THEME: options.appearanceTheme || 'light',
      WXE_E2E_TEMPLATE_MARKET: options.templateMarket || 'off',
      WXE_E2E_UI_REDESIGN_DEMO: options.uiRedesignDemo ? '1' : '0',
      WXE_ATLAS_DEMO:options.atlasDemo?'1':'0',
      WXE_E2E_GROUP_MEMORY_DEMO: options.groupMemoryDemo ? '1' : '0'
    }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (options.now) await page.clock.setFixedTime(options.now)
  return {
    app,
    page,
    userData,
    close: async () => {
      if (!page.isClosed() && closeDelayMs > 0) await page.waitForTimeout(closeDelayMs)
      await app.close().catch(() => undefined)
      if (ownsDirectory) rmSync(userData, { recursive: true, force: true })
    }
  }
}
