import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * isWindows 是模块级常量，需 resetModules 后动态 import 才能模拟不同平台。
 */
const CARD_STUB = () => <div data-testid="index-storage-card" />
const PLAIN_STUB = () => <div />

async function renderForWindows(isWindows: boolean): Promise<void> {
  vi.resetModules()
  vi.doMock('../../src/renderer/src/utils/runtime-environment', () => ({
    isWindows,
    isMac: !isWindows,
    runtimePlatform: isWindows ? 'win32' : 'darwin',
    supportsPersonalWechatSend: true
  }))
  vi.doMock('../../src/renderer/src/features/settings/components/IndexStorageCard', () => ({
    IndexStorageCard: CARD_STUB
  }))
  vi.doMock('../../src/renderer/src/components/search/KnowledgeIndexCard', () => ({
    KnowledgeIndexCard: PLAIN_STUB
  }))
  vi.doMock('../../src/renderer/src/components/search/ImageTextIndexSummary', () => ({
    ImageTextIndexSummary: PLAIN_STUB
  }))
  vi.doMock('../../src/renderer/src/features/settings/components/KnowledgeScopeCard', () => ({
    KnowledgeScopeCard: PLAIN_STUB
  }))
  const { LocalIndexPage } = await import(
    '../../src/renderer/src/features/settings/pages/LocalIndexPage'
  )
  render(<LocalIndexPage onNotice={() => undefined} dbReady />)
}

afterEach(() => {
  vi.doUnmock('../../src/renderer/src/utils/runtime-environment')
  vi.doUnmock('../../src/renderer/src/features/settings/components/IndexStorageCard')
  vi.doUnmock('../../src/renderer/src/components/search/KnowledgeIndexCard')
  vi.doUnmock('../../src/renderer/src/components/search/ImageTextIndexSummary')
  vi.doUnmock('../../src/renderer/src/features/settings/components/KnowledgeScopeCard')
})

describe('本地索引页 · 平台隔离', () => {
  it('Windows 上显示索引存储位置卡片', async () => {
    await renderForWindows(true)
    expect(screen.getByTestId('index-storage-card')).toBeTruthy()
  })

  it('macOS 上不渲染该卡片', async () => {
    await renderForWindows(false)
    expect(screen.queryByTestId('index-storage-card')).toBeNull()
  })
})
