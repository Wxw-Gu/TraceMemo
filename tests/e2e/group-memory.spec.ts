import { expect, test, type Page } from '@playwright/test'
import { mkdirSync } from 'fs'
import { resolve } from 'path'
import type { GroupMemoryBackgroundTask } from '../../src/shared/group-memory'
import { launchTestApp } from './support/electron'

const fixedNow = Date.parse('2026-12-24T10:00:00+08:00')
const screenshotDir = resolve('tests/e2e/__screenshots__/group-memory')

async function dismissToasts(page: Page): Promise<void> {
  const toastClose = page.locator('[data-sonner-toast] button, .tm-toast button').first()
  if ((await toastClose.count()) > 0) {
    await toastClose.click().catch(() => undefined)
  }
  await page.evaluate(() => {
    document
      .querySelectorAll('[data-sonner-toaster], [role="status"], .tm-toast')
      .forEach((node) => {
        if (
          node instanceof HTMLElement &&
          (node.textContent?.includes('已为当前群开启群记忆') ||
            node.textContent?.includes('已确认') ||
            node.textContent?.includes('批量确认'))
        ) {
          node.style.display = 'none'
        }
      })
  })
}

async function saveShot(page: Page, filename: string): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  })
  await page.screenshot({
    path: resolve(screenshotDir, filename),
    animations: 'disabled',
    caret: 'hide'
  })
}

test('group memory background task architecture, live progress, navigation & profiles and culture (zero send calls)', async () => {
  const fixture = await launchTestApp({
    now: fixedNow,
    appearanceTheme: 'light',
    groupMemoryDemo: true
  })
  const pageErrors: Error[] = []
  fixture.page.on('pageerror', (err) => pageErrors.push(err))

  try {
    const { page } = fixture
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
    await page.setViewportSize({ width: 1400, height: 800 })

    await page.getByText('企业测试群', { exact: true }).click()
    await expect(page.getByTestId('chat-header-group-memory-btn')).toHaveCount(0)

    await page.getByText('联系人 (1)').click()
    await page.getByText('文件传输助手', { exact: true }).click()
    await expect(page.getByTestId('chat-header-group-memory-btn')).toHaveCount(0)

    await page.getByText('产品测试群', { exact: true }).click()
    await expect(page.getByTestId('chat-header-group-memory-btn')).toBeVisible()
    await page.getByTestId('chat-header-group-memory-btn').click()
    await expect(page.getByTestId('gm-onboarding')).toBeVisible()
    await saveShot(page, '01-first-enable-light-1400x800.png')

    await page.getByTestId('gm-enable-group-btn').click()
    const drawer = page.getByTestId('group-memory-drawer')
    const directory = page.getByTestId('gm-directory')
    const pick = async (name: string) => directory.getByText(name, { exact: true }).click()
    await expect(directory.locator('img')).toHaveCount(5)
    await expect(drawer.getByRole('tab')).toHaveCount(2)
    await expect(drawer).not.toContainText(/预演|允许回复|机器人/)
    await dismissToasts(page)
    await expect(page.getByText('已为当前群开启群记忆', { exact: true })).toBeHidden()
    await saveShot(page, 'members.png')
    await pick('张三')
    await expect(page.getByTestId('gm-impression-bar')).toContainText('苏州后端开发')
    await expect(drawer.locator('.gp-head img')).toBeVisible()
    await saveShot(page, 'profile.png')
    await page.getByTestId('gm-history').click()
    const comm = page.getByTestId('group-memory-entry-gm-entry-comm')
    if ((await comm.locator('.gm-entry-head').getAttribute('aria-expanded')) !== 'true')
      await comm.locator('.gm-entry-head').click()
    await page.getByTestId('gm-locate-gm-entry-comm').click()
    await expect(page.locator('.archive-jump-target-group')).toBeVisible()
    await saveShot(page, 'evidence.png')
    await page.getByRole('tab', { name: '本群记忆' }).click()
    await expect(drawer.getByText('经典梗', { exact: true })).toBeVisible()
    await expect(drawer.locator('.gp-fact')).toHaveCount(8)
    await expect(drawer.getByTestId('gm-review-filter-bar')).toHaveCount(0)
    await page.getByTestId('gm-history').click()
    await page.getByTestId('gm-review-filter-bar').evaluate((el) => el.scrollIntoView())
    await saveShot(page, 'history.png')
    await page.getByTestId('gm-history').click()
    await page.getByTestId('gm-organize').click()
    await expect(page.getByRole('dialog')).toContainText('523 条')
    await saveShot(page, 'before.png')
    await page.getByRole('button', { name: '开始整理' }).click()
    await expect(page.getByTestId('gm-impression-bar')).toContainText('聊 AI 编程')
    await drawer.locator('.gm-drawer-body').evaluate((el) => {
      el.scrollTop = 0
    })
    await expect(drawer.locator('.gp-fact')).toHaveCount(8)
    await expect(drawer).not.toContainText(/\bp\d+|预演|允许回复|机器人/)
    await saveShot(page, 'culture.png')
    await drawer.getByText('经典梗', { exact: true }).evaluate((el) => el.scrollIntoView())
    await saveShot(page, 'jokes.png')
    await page.getByTestId('gm-open-settings-btn').click()
    await page.getByRole('tab', { name: '扩展读取' }).click()
    await page.getByRole('switch', { name: /memory.group.read/ }).click()
    await expect(page.getByRole('switch', { name: /memory.group.read/ })).toBeChecked()
    await saveShot(page, 'permissions.png')
    await page.getByRole('switch', { name: /memory.group.read/ }).click()
    await expect(page.getByRole('switch', { name: /memory.group.read/ })).not.toBeChecked()
    await page
      .getByRole('dialog')
      .getByRole('button', { name: '关闭', exact: true })
      .first()
      .click()
    await page.getByRole('tab', { name: '成员档案' }).click()
    await pick('李四')
    await expect(page.getByTestId('gm-empty-never-refined')).toBeVisible()
    await expect(page.getByRole('button', { name: '提炼记忆' })).toHaveCount(1)

    await page.getByTestId('gm-member-refine-btn').click()
    await expect(page.getByTestId('gm-refine-config-step')).toBeVisible()
    await expect(page.getByTestId('gm-scope-mode-member')).toBeVisible()
    await saveShot(page, '07-refine-config-light-1400x800.png')

    await page.getByTestId('gm-run-preflight-btn').click()
    await expect(page.getByTestId('gm-refine-prechecking-step')).toBeVisible()
    await expect(page.getByTestId('gm-refine-prechecking-step').getByText('进度 63%')).toBeVisible()
    await saveShot(page, '08-precheck-progress-bar-light-1400x800.png')

    await page.getByTestId('gm-precheck-run-bg-btn').click()
    await page
      .getByTestId('gm-inline-prechecking-banner')
      .getByRole('button', { name: '查看任务' })
      .click()

    await expect(page.getByTestId('gm-refine-preflight-step')).toBeVisible({ timeout: 4000 })
    await page
      .getByTestId('gm-refine-dialog')
      .locator('button')
      .filter({ hasText: /^关闭$/ })
      .click()
    await page
      .getByTestId('gm-inline-ready-banner')
      .getByRole('button', { name: '查看预检计划' })
      .click()
    await expect(page.getByTestId('gm-refine-preflight-step')).toBeVisible()
    await page.getByRole('button', { name: '调整配置' }).click()
    await page.getByTestId('gm-run-preflight-btn').click()
    await expect(page.getByTestId('gm-refine-preflight-step')).toBeVisible()
    await expect(page.getByText(/已命中预检缓存/)).toBeVisible()
    await page.getByTestId('gm-toggle-candidates-btn').click()
    await saveShot(page, '09-preflight-plan-light-1400x800.png')

    await page.evaluate(() => window.electron.ipcRenderer.invoke('e2e:holdGroupMemoryRuns'))
    await page.getByTestId('gm-start-refine-btn').click()
    await expect(page.getByTestId('gm-refine-running-step')).toBeVisible()
    await expect(
      page.getByTestId('gm-refine-running-step').getByText(/总体进度 38.9%/)
    ).toBeVisible()
    await saveShot(page, '10-ai-continuous-progress-light-1400x800.png')

    await page.getByTestId('gm-pause-running-btn').click()
    await expect(page.getByTestId('gm-refine-result-step')).toContainText('已暂停')
    await saveShot(page, 'atlas-pause.png')
    await page.getByTestId('gm-resume-task-btn').click()
    await expect(page.getByTestId('gm-refine-running-step')).toContainText('已从断点恢复')
    await saveShot(page, 'atlas-resume.png')
    await page.getByTestId('gm-run-in-background-btn').click()
    await page.getByTestId('gm-switch-member-btn').click()
    await pick('张三')
    await expect(page.getByRole('heading', { name: '张三' })).toBeVisible()

    await page.getByText('周末徒步测试群', { exact: true }).click()
    await expect(page.getByRole('heading', { name: '张三' })).toBeHidden()
    const listTasks = (): Promise<GroupMemoryBackgroundTask[]> =>
      page.evaluate(() => window.api.groupMemoryListBackgroundTasks())
    const tasks = await listTasks()
    const running = tasks.filter((t) => t.status === 'running')
    expect(running).toHaveLength(1)
    const task = running[0]
    expect(task).toMatchObject({ conversationKey: 'group-regular-md5', callsUsed: 7 })
    const center = page.getByTestId('gm-task-center-dialog')
    const openCenter = (): Promise<void> => page.getByTestId('gm-global-task-center-btn').click()
    const item = center.getByTestId('gm-task-item-' + task.taskId)
    await openCenter()
    await item.getByRole('button', { name: '诊断统计' }).click()
    await expect(item.getByTestId('gm-task-diagnostics')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(center).toBeHidden()
    await openCenter()
    await expect(item).toContainText('AI 提炼中')
    expect(await listTasks()).toEqual(tasks)
    await saveShot(page, '11-background-task-center-light-1400x800.png')

    const runCount = await page.evaluate(() =>
      window.electron.ipcRenderer.invoke('e2e:finishGroupMemoryRuns')
    )
    expect(runCount).toBe(1)
    await expect(item.getByText('已完成', { exact: true })).toBeVisible()
    const finished = await listTasks()
    expect(finished).toHaveLength(tasks.length)
    expect(finished.find((t) => t.taskId === task.taskId)).toMatchObject({
      processedBatches: 18,
      totalBatches: 18,
      callsUsed: 18
    })
    await item.getByRole('button', { name: '查看结果' }).click()

    await expect(page.getByRole('heading', { name: '李四' })).toBeVisible()
    await expect(page.getByTestId('gm-review-filter-bar')).toContainText('待确认 2')
    await expect(
      drawer.locator('.gm-entry-list').getByText('日常习惯只喝冰美式，周末常去周边徒步摄影。')
    ).toBeVisible()
    await expect(
      drawer.locator('.gm-entry-list').getByText('反馈问题可附带 30 秒以内的复现录屏。')
    ).toBeVisible()

    await saveShot(page, '11b-member-result-light-1400x800.png')

    await page.getByTestId('gm-switch-member-btn').click()
    await pick('张三')
    await page.getByTestId('gm-member-refine-btn').click()
    await page.getByTestId('gm-run-preflight-btn').click()
    await expect(page.getByTestId('gm-refine-preflight-step')).toBeVisible({ timeout: 4000 })
    await page.getByTestId('gm-start-refine-btn').click()
    await expect(page.getByTestId('gm-refine-result-step')).toBeVisible({ timeout: 5000 })
    await page.getByTestId('gm-toggle-diagnostics-btn').click()
    await expect(page.getByTestId('gm-task-diagnostics')).toBeVisible()
    await saveShot(page, '12-refine-result-diagnostics-light-1400x800.png')

    await page.getByTestId('gm-finish-refine-btn').click()
    await expect(page.getByRole('heading', { name: '张三' })).toBeVisible()
    await page.getByTestId('gm-history').click()
    await expect(page.getByTestId('gm-review-filter-bar')).toContainText('全部 7')
    await expect(page.getByTestId('gm-review-filter-bar')).toContainText('待确认 2')
    await dismissToasts(page)
    await saveShot(page, '02-member-profile-light-1400x800.png')

    await page.getByTestId('gm-batch-confirm-btn').click()
    await expect(page.getByTestId('gm-review-filter-bar')).toContainText('已确认 7')

    const sendCalls = await page.evaluate(async () => {
      const electronApi = (
        window as unknown as {
          electron?: { ipcRenderer?: { invoke?: (ch: string) => Promise<number> } }
        }
      ).electron
      return electronApi?.ipcRenderer?.invoke?.('e2e:getSendCallCount')
    })
    expect(sendCalls).toBe(0)
  } finally {
    await fixture.close()
  }

  const darkFixture = await launchTestApp({
    now: fixedNow,
    appearanceTheme: 'dark',
    groupMemoryDemo: true
  })
  darkFixture.page.on('pageerror', (err) => pageErrors.push(err))
  try {
    const { page } = darkFixture
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    await page.setViewportSize({ width: 820, height: 720 })
    await page.getByText('产品测试群', { exact: true }).click()
    await page.getByTestId('chat-header-group-memory-btn').click()
    await page.getByTestId('gm-enable-group-btn').click()
    await page.getByTestId('gm-directory').getByText('张三', { exact: true }).click()
    await expect(page.getByTestId('gm-impression-bar')).toBeVisible()
    await dismissToasts(page)
    await saveShot(page, '06-narrow-drawer-dark-820x720.png')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(820)
  } finally {
    await darkFixture.close()
  }

  expect(pageErrors).toEqual([])
})

test('群友图鉴动态栏目、群文化与离线名片导出', async () => {
  test.setTimeout(150000)
  const fixture = await launchTestApp({
    now: fixedNow,
    appearanceTheme: 'light',
    groupMemoryDemo: true,
    atlasDemo: true
  })
  try {
    const { page } = fixture
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.getByText('产品测试群', { exact: true }).click()
    await page.getByTestId('chat-header-group-memory-btn').click()
    await page.getByTestId('gm-enable-group-btn').click()
    await dismissToasts(page)
    for (let i = 0; i < 10; i++) {
      await page.getByTestId('gm-directory').locator('.gp-person').nth(i).click()
      await expect(page.getByTestId('gm-impression-bar')).toContainText('趣味称号')
      await expect(page.getByTestId('gm-atlas-block')).toHaveCount(2)
      await saveShot(page, 'atlas-member-' + (i + 1) + '.png')
      if (!i) {
        await page.getByTestId('gm-card').click()
        for (const [n, name] of ['清爽人物图鉴', '趣味游戏角色卡', '抽象社群名片'].entries()) {
          await page.getByRole('button', { name }).click()
          const img = page.getByAltText('名片预览')
          await expect(img).toBeVisible()
          await img.evaluate((el) => (el as HTMLImageElement).decode())
          await saveShot(page, 'atlas-theme-' + n + '.png')
          const file = resolve(screenshotDir, 'atlas-export-' + n + '.png')
          await fixture.app.evaluate(({ session }, path) => {
            session.defaultSession.once('will-download', (_, item) => item.setSavePath(path))
          }, file)
          await page.getByRole('button', { name: '保存图片' }).click()
          await expect
            .poll(async () => {
              const fs = await import('node:fs')
              return (
                fs.existsSync(file) &&
                fs.readFileSync(file).toString('base64') ===
                  (await img.getAttribute('src'))?.split(',')[1]
              )
            })
            .toBe(true)
        }
        await page.keyboard.press('Escape')
      }
      await page.getByTestId('gm-switch-member-btn').click()
    }
    await page.getByRole('tab', { name: '本群记忆' }).click()
    await expect(page.getByTestId('gm-atlas-block').first()).toBeVisible()
    await saveShot(page, 'atlas-group.png')
  } finally {
    await fixture.close()
  }
})
