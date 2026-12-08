import { expect, test, type Page } from '@playwright/test'
import { mkdirSync } from 'fs'
import { resolve } from 'path'
import { launchTestApp, type TestApplication } from './support/electron'

const visualNow = Date.parse('2026-08-19T14:46:40+08:00')
const output = resolve('ui-redesign-artifacts/phase3-c')

async function capture(page: Page, name: string): Promise<void> {
  mkdirSync(output, { recursive: true })
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  })
  await page.screenshot({
    path: resolve(output, `${name}.png`),
    animations: 'disabled',
    caret: 'hide'
  })
}

async function launchDemo(appearanceTheme: 'light' | 'dark' = 'light'): Promise<TestApplication> {
  const fixture = await launchTestApp({
    now: visualNow,
    appearanceTheme,
    uiRedesignDemo: true
  })
  await fixture.page.emulateMedia({
    reducedMotion: 'reduce',
    colorScheme: appearanceTheme
  })
  return fixture
}

async function openDemoAnswer(page: Page): Promise<void> {
  await page.getByRole('button', { name: '问问微信' }).click()
  await page
    .getByPlaceholder(/例如：技术交流群/)
    .fill('请总结北辰项目交流群的进展、风险与下一步，并核对原始消息。')
  await page.getByRole('button', { name: '开始分析' }).click()
  await expect(page.getByText('已生成回答')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText(/隔离的北辰项目交流群合成消息/)).toBeVisible()
  await expect(page.getByRole('button', { name: '选择证据 E8' })).toBeVisible()
}

test('phase 3 Native Workbench captures full and compact answer states', async () => {
  const fixture = await launchDemo()
  const pageErrors: Error[] = []
  fixture.page.on('pageerror', (error) => pageErrors.push(error))
  try {
    await fixture.page.getByRole('button', { name: '问问微信' }).click()
    await expect(fixture.page.getByRole('heading', { name: '问问微信' })).toBeVisible()
    await capture(fixture.page, 'navigation-light-1400x800')

    await fixture.page
      .getByPlaceholder(/例如：技术交流群/)
      .fill('请总结北辰项目交流群的进展、风险与下一步，并核对原始消息。')
    await fixture.page.getByRole('button', { name: '开始分析' }).click()
    await expect(fixture.page.getByText('已生成回答')).toBeVisible({ timeout: 15_000 })
    await expect(fixture.page.getByRole('button', { name: '选择证据 E8' })).toBeVisible()
    await capture(fixture.page, 'answer-light-1400x800')

    await fixture.page.getByRole('button', { name: /^范围：/ }).click()
    await expect(fixture.page.locator('#ai-search-scope-panel')).toBeVisible()
    await capture(fixture.page, 'advanced-filters-light-1400x800')
    await fixture.page.getByRole('button', { name: /^范围：/ }).click()

    await fixture.page.getByRole('button', { name: '收起证据面板' }).click()
    await expect(fixture.page.locator('#ai-search-evidence-panel')).toHaveClass(/is-collapsed/)
    await capture(fixture.page, 'answer-inspector-collapsed-1400x800')

    await fixture.page.setViewportSize({ width: 1000, height: 720 })
    await capture(fixture.page, 'answer-light-1000x720')
    expect(
      await fixture.page.evaluate(() => document.documentElement.scrollWidth)
    ).toBeLessThanOrEqual(1000)

    await fixture.close()
  } finally {
    if (!fixture.page.isClosed()) await fixture.close()
  }
  expect(pageErrors).toEqual([])
})

test('phase 3 captures dark mode, extensions, pinned unread and archive regression', async () => {
  const fixture = await launchDemo('dark')
  const pageErrors: Error[] = []
  fixture.page.on('pageerror', (error) => pageErrors.push(error))
  try {
    await openDemoAnswer(fixture.page)
    await capture(fixture.page, 'answer-dark-1400x800')
    await fixture.page.setViewportSize({ width: 1000, height: 720 })
    await capture(fixture.page, 'answer-dark-1000x720')
    expect(
      await fixture.page.evaluate(() => document.documentElement.scrollWidth)
    ).toBeLessThanOrEqual(1000)
    await fixture.page.setViewportSize({ width: 1400, height: 800 })

    await fixture.page.getByRole('button', { name: /关键词机器人/ }).waitFor({ state: 'visible' })
    await capture(fixture.page, 'navigation-pinned-unread-dark-1400x800')
    await fixture.page.getByRole('button', { name: '扩展', exact: true }).click()
    await expect(fixture.page.getByRole('listbox', { name: '已安装扩展' })).toBeVisible()
    await expect(fixture.page.getByText('运行中', { exact: true })).toBeVisible()
    await capture(fixture.page, 'extensions-installed-dark-1400x800')
    await fixture.page.getByRole('button', { name: /^官方模板/ }).click()
    await expect(fixture.page.getByText('智能群聊监控', { exact: true })).toBeVisible()
    await capture(fixture.page, 'extensions-templates-dark-1400x800')

    await fixture.page.getByRole('button', { name: '档案' }).click()
    await fixture.page.getByText('北辰项目交流群', { exact: true }).click()
    await expect(fixture.page.getByText(/今天可以合入界面和索引修复/)).toBeVisible()
    await capture(fixture.page, 'archive-regression-dark-1400x800')
  } finally {
    await fixture.close()
  }
  expect(pageErrors).toEqual([])
})

test('phase 3 captures light extension templates and keyboard navigation', async () => {
  const fixture = await launchDemo()
  const pageErrors: Error[] = []
  fixture.page.on('pageerror', (error) => pageErrors.push(error))
  try {
    await fixture.page.getByRole('button', { name: '扩展', exact: true }).click()
    await expect(fixture.page.getByRole('listbox', { name: '已安装扩展' })).toBeVisible()
    await capture(fixture.page, 'extensions-installed-light-1400x800')
    await fixture.page.getByRole('button', { name: /^官方模板/ }).click()
    await expect(fixture.page.getByText('智能群聊监控', { exact: true })).toBeVisible()
    await capture(fixture.page, 'extensions-templates-light-1400x800')

    await fixture.page.getByRole('button', { name: '问问微信' }).focus()
    await fixture.page.keyboard.press('Tab')
    expect(
      await fixture.page.evaluate(
        () =>
          document.activeElement instanceof HTMLElement &&
          document.activeElement !== document.body &&
          document.activeElement.tabIndex >= 0
      )
    ).toBe(true)
  } finally {
    await fixture.close()
  }
  expect(pageErrors).toEqual([])
})

test('compact navigation keeps icons centered with 1, 9 and 99+ unread counts', async () => {
  const fixture = await launchDemo()
  try {
    await fixture.page.getByRole('button', { name: '问问微信' }).click()
    await expect(fixture.page.getByRole('heading', { name: '问问微信' })).toBeVisible()
    await expect(fixture.page.locator('[data-pinned-extension-id]')).toHaveCount(4)
    await capture(fixture.page, 'navigation-unread-expanded-light-1400x800')

    await fixture.page.getByRole('button', { name: '收起一级导航' }).click()
    await expect(fixture.page.locator('.app-shell')).toHaveClass(/is-navigation-compact/)
    await expect(
      fixture.page.locator('[data-badge-kind="pinned-unread"]').filter({ hasText: /^1$/ })
    ).toBeVisible()
    await expect(
      fixture.page.locator('[data-badge-kind="pinned-unread"]').filter({ hasText: /^9$/ })
    ).toBeVisible()
    await expect(fixture.page.locator('.primary-nav-badge[data-overflow="true"]')).toHaveCount(1)
    await expect(fixture.page.locator('.primary-nav-badge[data-wide="true"]')).toHaveCount(2)
    await expect
      .poll(() =>
        fixture.page.locator('.app-primary-rail').evaluate((rail) => getComputedStyle(rail).width)
      )
      .toBe('64px')

    const iconCenters = await fixture.page.locator('.primary-nav-item').evaluateAll((items) =>
      items.map((item) => {
        const button = item.getBoundingClientRect()
        const icon = item.querySelector('.primary-nav-mark')?.getBoundingClientRect()
        return icon ? Math.abs(icon.left + icon.width / 2 - (button.left + button.width / 2)) : -1
      })
    )
    expect(iconCenters.every((offset) => offset >= 0 && offset < 0.6)).toBe(true)
    await capture(fixture.page, 'navigation-unread-compact-light-1400x800')

    await fixture.page.setViewportSize({ width: 1000, height: 720 })
    await expect(fixture.page.locator('.app-shell')).toHaveClass(/is-navigation-compact/)
    await capture(fixture.page, 'navigation-unread-compact-light-1000x720')
    const navMetrics = await fixture.page.locator('.primary-navigation').evaluate((nav) => ({
      scrollHeight: nav.scrollHeight,
      clientHeight: nav.clientHeight,
      scrollbarWidth: getComputedStyle(nav).scrollbarWidth
    }))
    expect(navMetrics.scrollHeight).toBeGreaterThan(navMetrics.clientHeight)
    expect(navMetrics.scrollbarWidth).toBe('none')
    await fixture.page.locator('.primary-navigation').evaluate((nav) => {
      nav.scrollTop = nav.scrollHeight
    })
    await expect(
      fixture.page.locator('[data-pinned-extension-id="com.example.demo-100"]')
    ).toBeVisible()
  } finally {
    await fixture.close()
  }

  const dark = await launchDemo('dark')
  try {
    await dark.page.getByRole('button', { name: '问问微信' }).click()
    await dark.page.getByRole('button', { name: '收起一级导航' }).click()
    await capture(dark.page, 'navigation-unread-compact-dark-1400x800')
  } finally {
    await dark.close()
  }
})
