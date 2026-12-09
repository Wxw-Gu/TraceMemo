import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IndexStorageCard } from '../../src/renderer/src/features/settings/components/IndexStorageCard'
import type { IndexStorageSummary } from '../../src/shared/index-storage'

const api = {
  getIndexStorageSummary: vi.fn(),
  chooseIndexStorageDirectory: vi.fn(),
  prepareIndexStorageMigration: vi.fn(),
  prepareIndexStorageRestoreDefault: vi.fn(),
  discardIndexStoragePlan: vi.fn(),
  restartForIndexStorageMigration: vi.fn(),
  cleanupIndexStorageSource: vi.fn(),
  openIndexStorageDirectory: vi.fn()
}

function summary(overrides: Partial<IndexStorageSummary> = {}): IndexStorageSummary {
  return {
    supported: true,
    locationKind: 'default',
    root: 'C:\\Users\\me\\AppData\\Roaming\\TraceMemo',
    knowledgeRoot: 'C:\\Users\\me\\AppData\\Roaming\\TraceMemo\\knowledge',
    imageTextRoot: 'C:\\Users\\me\\AppData\\Roaming\\TraceMemo\\image-text-index',
    availability: 'available',
    identity: 'default',
    usage: {
      knowledgeBytes: 2 * 1024 * 1024,
      knowledgeFiles: 3,
      imageTextBytes: 1024,
      imageTextFiles: 1,
      totalBytes: 2 * 1024 * 1024 + 1024
    },
    currentAccountUsage: null,
    disk: { path: 'C:\\', totalBytes: 100 * 1024 ** 3, freeBytes: 20 * 1024 ** 3 },
    migration: null,
    cleanupAvailableBytes: 0,
    ...overrides
  }
}

describe('IndexStorageCard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Object.defineProperty(window, 'api', { configurable: true, value: api })
    api.getIndexStorageSummary.mockResolvedValue(summary())
  })

  it('展示当前实际目录与两份索引占用', async () => {
    render(<IndexStorageCard onNotice={vi.fn()} />)

    expect(await screen.findByTitle(summary().root)).toBeTruthy()
    // 标签必须带口径，否则「2.3 GB」会被误读成"只有我自己这个账号"。
    expect(screen.getByText('聊天记录索引 · 全部账号')).toBeTruthy()
    expect(screen.getByText('图片文字索引 · 全部账号')).toBeTruthy()
    expect(screen.getByText('索引总占用（全部账号）')).toBeTruthy()
    expect(screen.getByText('默认位置')).toBeTruthy()
  })

  it('默认位置时不显示「恢复默认位置」', async () => {
    render(<IndexStorageCard onNotice={vi.fn()} />)
    await screen.findByText('默认位置')
    expect(screen.queryByRole('button', { name: '恢复默认位置' })).toBeNull()
  })

  it('位置不可用时明确提示并禁用更改', async () => {
    api.getIndexStorageSummary.mockResolvedValue(
      summary({
        locationKind: 'custom',
        root: 'E:\\TraceMemo-Indexes',
        availability: 'missing',
        availabilityDetail: '目录不存在或所在磁盘未连接'
      })
    )
    render(<IndexStorageCard onNotice={vi.fn()} />)

    expect(await screen.findByText('不可用')).toBeTruthy()
    expect(await screen.findByText(/索引任务已暂停/)).toBeTruthy()
    const change = screen.getByRole('button', { name: '更改存储位置' })
    expect((change as HTMLButtonElement).disabled).toBe(true)
  })

  it('更改存储位置：先选目录再规划，规划成功后要求确认重启', async () => {
    api.chooseIndexStorageDirectory.mockResolvedValue({ ok: true, path: 'D:\\' })
    api.prepareIndexStorageMigration.mockResolvedValue({
      ok: true,
      requiredBytes: 1024,
      freeAfterBytes: 500 * 1024 ** 2,
      plan: {
        version: 1,
        phase: 'pending',
        sourceRoot: 'C:\\Users\\me\\AppData\\Roaming\\TraceMemo',
        targetRoot: 'D:\\TraceMemo-Indexes',
        knowledgeAccounts: ['a'.repeat(32)],
        imageTextAccounts: ['b'.repeat(32)],
        totalBytes: 1024,
        copiedBytes: 0,
        createdAt: 1,
        updatedAt: 1,
        cleanup: null
      }
    })

    render(<IndexStorageCard onNotice={vi.fn()} />)
    await userEvent.click(await screen.findByRole('button', { name: '更改存储位置' }))

    await waitFor(() => expect(api.prepareIndexStorageMigration).toHaveBeenCalledWith('D:\\'))
    expect(await screen.findByText('更改索引存储位置')).toBeTruthy()
    expect(api.restartForIndexStorageMigration).not.toHaveBeenCalled()
  })

  it('拒绝危险目录时把原因显示出来，不弹确认', async () => {
    api.chooseIndexStorageDirectory.mockResolvedValue({ ok: true, path: 'C:\\Windows' })
    api.prepareIndexStorageMigration.mockResolvedValue({
      ok: false,
      code: 'PROTECTED_PATH',
      error: '该位置属于系统或用户目录，不能作为索引存储位置',
      hint: '请选择另一块磁盘下的自定义文件夹。'
    })

    render(<IndexStorageCard onNotice={vi.fn()} />)
    await userEvent.click(await screen.findByRole('button', { name: '更改存储位置' }))

    expect(await screen.findByText(/该位置属于系统或用户目录/)).toBeTruthy()
    expect(screen.queryByText('更改索引存储位置')).toBeNull()
  })

  it('迁移完成后提供清理旧副本入口', async () => {
    api.getIndexStorageSummary.mockResolvedValue(
      summary({
        locationKind: 'custom',
        root: 'D:\\TraceMemo-Indexes',
        cleanupAvailableBytes: 4096,
        migration: {
          version: 1,
          phase: 'cleanup-pending',
          sourceRoot: 'C:\\Users\\me\\AppData\\Roaming\\TraceMemo',
          targetRoot: 'D:\\TraceMemo-Indexes',
          knowledgeAccounts: [],
          imageTextAccounts: [],
          totalBytes: 4096,
          copiedBytes: 4096,
          createdAt: 1,
          updatedAt: 2,
          cleanup: { sourceRoot: 'C:\\Users\\me\\AppData\\Roaming\\TraceMemo', bytes: 4096, done: false }
        }
      })
    )
    api.cleanupIndexStorageSource.mockResolvedValue({ ok: true })

    render(<IndexStorageCard onNotice={vi.fn()} />)
    await userEvent.click(await screen.findByRole('button', { name: '清理旧索引副本' }))

    await waitFor(() => expect(api.cleanupIndexStorageSource).toHaveBeenCalledOnce())
  })
})
