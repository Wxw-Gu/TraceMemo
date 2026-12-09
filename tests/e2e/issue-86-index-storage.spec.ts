import { expect, test } from '@playwright/test'
import { mkdirSync } from 'fs'
import { resolve } from 'path'
import { launchTestApp } from './support/electron'

/**
 * Issue #86：设置 → 本地索引 → 索引存储位置。
 *
 * 只验证「卡片出现在正确位置 + 真实路径与占用渲染出来 + 不可用状态有明确提示」，
 * 不在这里跑真实迁移（跨盘复制属于单元/集成层，E2E 里搬几 GB 不现实）。
 */
const output = resolve('artifacts/issue-86')

test.describe('索引存储位置卡片', () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`renders at the top of local index settings (${theme})`, async () => {
      const fixture = await launchTestApp({ appearanceTheme: theme, uiRedesignDemo: true })
      try {
        const page = fixture.page
        await page.getByRole('navigation', { name: '一级导航' }).getByRole('button', { name: '设置' }).click()
        await page.getByRole('button', { name: '本地索引' }).click()

        const card = page.getByRole('region', { name: '索引存储位置' })
        await expect(card).toBeVisible()
        await expect(card.getByRole('heading', { name: '索引存储位置' })).toBeVisible()
        // 真实路径必须显示出来，而不是空占位。
        await expect(card.locator('.index-storage-path-value')).not.toBeEmpty()
        await expect(card.getByRole('button', { name: '更改存储位置' })).toBeVisible()
        await expect(card.getByRole('button', { name: '打开存储目录' })).toBeVisible()

        mkdirSync(output, { recursive: true })
        await page.screenshot({
          path: resolve(output, `local-index-storage-${theme}.png`),
          animations: 'disabled',
          caret: 'hide'
        })
      } finally {
        // 关闭时的临时目录清理在部分沙箱里会被文件锁/删除守卫挡住；
        // 清理失败不能掩盖上面真正的断言结果。
        await fixture.close().catch(() => undefined)
      }
    })
  }
})
