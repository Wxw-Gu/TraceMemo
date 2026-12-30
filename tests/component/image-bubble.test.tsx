import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const requestImage = vi.fn()
const setCachedLoadedImage = vi.fn()
vi.mock('../../src/renderer/src/components/image-loader', () => ({
  getCachedLoadedImage: vi.fn(() => undefined),
  requestImage: (...args: unknown[]) => requestImage(...args),
  setCachedLoadedImage: (...args: unknown[]) => setCachedLoadedImage(...args),
  subscribeOriginalImageDownloaded: vi.fn(() => () => undefined)
}))

import { ImageBubble } from '../../src/renderer/src/components/ImageBubble'
import { RichMessageBubble } from '../../src/renderer/src/components/RichMessageBubble'

const thumbnail =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII='
const original = `${thumbnail}original`

describe('ImageBubble', () => {
  beforeEach(() => {
    requestImage.mockReset()
    setCachedLoadedImage.mockReset()
    window.api = { copyImage: vi.fn().mockResolvedValue({ success: true }) } as typeof window.api
  })

  it('loads a thumbnail lazily, then requests the original when opened', async () => {
    requestImage
      .mockResolvedValueOnce({ data: thumbnail, isThumbnail: true })
      .mockResolvedValueOnce({ data: original, isThumbnail: false })
    const onImageClick = vi.fn()
    render(
      <ImageBubble
        imageMd5="fixture-image"
        imageDatName="fixture.dat"
        sessionId="fixture-session"
        onImageClick={onImageClick}
      />
    )

    const image = await screen.findByAltText('图片')
    expect(image).toHaveAttribute('src', thumbnail)
    await userEvent.click(image)
    await waitFor(() => expect(onImageClick).toHaveBeenCalledWith(original, { isOriginal: true }))
    expect(requestImage.mock.calls[1][3]).toMatchObject({ force: true })

    onImageClick.mockClear()
    requestImage.mockResolvedValueOnce({ data: original, isThumbnail: false })
    const trigger = screen.getByRole('button', { name: '查看图片' })
    trigger.focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(onImageClick).toHaveBeenCalledWith(original, { isOriginal: true }))
  })

  it('shows an explicit error and allows retry', async () => {
    requestImage.mockRejectedValueOnce(new Error('不支持的 DAT 版本'))
    render(<ImageBubble imageMd5="unsupported" />)
    expect(await screen.findByText('不支持的 DAT 版本')).toBeVisible()

    requestImage.mockResolvedValueOnce({ data: thumbnail, isThumbnail: true })
    await userEvent.click(screen.getByText('加载失败'))
    expect(await screen.findByAltText('图片')).toBeVisible()
  })

  it('opens a context menu on right click and copies the raw message xml when selected', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true
    })
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => undefined)
    const getImageMessageXml = vi
      .fn()
      .mockResolvedValue({ success: true, xml: '<msg><img aeskey="fixture" /></msg>' })
    window.api = {
      copyImage: vi.fn(),
      getImageMessageXml
    } as unknown as typeof window.api

    requestImage.mockResolvedValueOnce({ data: thumbnail, isThumbnail: true })
    render(
      <ImageBubble
        imageMd5="fixture-image"
        sessionId="fixture-session"
        localId={42}
        createTime={1700000000}
      />
    )

    const image = await screen.findByAltText('图片')
    fireEvent.contextMenu(image)

    expect(screen.getByRole('menuitem', { name: '下载原图' })).toBeVisible()
    const copyXmlButton = screen.getByRole('menuitem', { name: '复制 XML' })
    expect(copyXmlButton).toBeVisible()
    await userEvent.click(copyXmlButton)

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('<msg><img aeskey="fixture" /></msg>')
    )
    expect(getImageMessageXml).toHaveBeenCalledWith({
      sessionId: 'fixture-session',
      localId: 42,
      serverId: undefined,
      createTime: 1700000000
    })
    expect(alertSpy).toHaveBeenCalledWith('图片消息 XML 已复制')
    alertSpy.mockRestore()
  })

  it('downloads the original image from the right-click context menu and updates the bubble', async () => {
    const downloadOriginalImage = vi.fn().mockResolvedValue({
      success: true,
      data: original,
      md5: 'fixture-image',
      isOriginal: true
    })
    window.api = {
      copyImage: vi.fn(),
      downloadOriginalImage
    } as unknown as typeof window.api

    requestImage.mockResolvedValueOnce({ data: thumbnail, isThumbnail: true })
    render(
      <ImageBubble
        imageMd5="fixture-image"
        imageDatName="fixture.dat"
        sessionId="fixture-session"
        localId={99}
        createTime={1700000100}
      />
    )

    const image = await screen.findByAltText('图片')
    expect(image).toHaveAttribute('src', thumbnail)
    fireEvent.contextMenu(image)

    const downloadBtn = screen.getByRole('menuitem', { name: '下载原图' })
    await userEvent.click(downloadBtn)

    await waitFor(() => expect(downloadOriginalImage).toHaveBeenCalledTimes(1))
    expect(downloadOriginalImage).toHaveBeenCalledWith({
      sessionId: 'fixture-session',
      localId: 99,
      serverId: undefined,
      createTime: 1700000100,
      imageMd5: 'fixture-image',
      imageDatName: 'fixture.dat',
      fileId: undefined,
      aesKey: undefined,
      rawXml: undefined
    })
    await waitFor(() => expect(image).toHaveAttribute('src', original))
    expect(setCachedLoadedImage).toHaveBeenCalledWith('fixture-image', 'fixture.dat', {
      data: original,
      isThumbnail: false
    })
  })

  it('surfaces a failure instead of copying anything when the xml is unavailable', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true
    })
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => undefined)
    window.api = {
      copyImage: vi.fn(),
      getImageMessageXml: vi.fn().mockResolvedValue({ success: false, error: '数据库尚未连接' })
    } as unknown as typeof window.api

    requestImage.mockResolvedValueOnce({ data: thumbnail, isThumbnail: true })
    render(<ImageBubble imageMd5="fixture-image" sessionId="fixture-session" localId={7} />)

    fireEvent.contextMenu(await screen.findByAltText('图片'))
    await userEvent.click(screen.getByRole('menuitem', { name: '复制 XML' }))

    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith('XML 获取失败：数据库尚未连接'))
    expect(writeText).not.toHaveBeenCalled()
    alertSpy.mockRestore()
  })

  it('places a quoted image on the line below the quoted sender', async () => {
    requestImage.mockResolvedValueOnce({ data: thumbnail, isThumbnail: true })
    const { container } = render(
      <RichMessageBubble
        contentData={{
          type: 'quote',
          content: '回复内容',
          quotedContent: '[图片]',
          quotedSender: '测试群成员',
          quotedImageMd5: 'fixture-image'
        }}
        sessionId="fixture-session"
      />
    )

    expect(screen.getByText('测试群成员')).toBeInTheDocument()
    expect(container.querySelector('.quoted-message')).toHaveClass('quoted-message-image')
    expect(await screen.findByAltText('图片')).toBeVisible()
  })

  it('auto-downloads on local miss when autoDownloadOnMiss is set and retries on click after failure', async () => {
    const downloadOriginalImage = vi
      .fn()
      .mockResolvedValueOnce({ success: false, error: '原图下载服务无响应' })
      .mockResolvedValueOnce({ success: true, data: original, md5: 'fixture-fwd', isOriginal: true })
    window.api = {
      copyImage: vi.fn(),
      downloadOriginalImage
    } as unknown as typeof window.api

    requestImage.mockRejectedValue(new Error('未找到图片文件'))
    render(
      <ImageBubble
        imageMd5="fixture-fwd"
        imageDatName="rec:fixture-rec:0"
        fileId="3057_fwd"
        aesKey="11111111111111111111111111111111"
        fileType={1}
        autoDownloadOnMiss
      />
    )

    const errorNode = await screen.findByText('未找到图片文件')
    expect(downloadOriginalImage).toHaveBeenCalledTimes(1)

    fireEvent.click(errorNode)
    const image = await screen.findByAltText('图片')
    expect(image).toHaveAttribute('src', original)
    expect(downloadOriginalImage).toHaveBeenCalledTimes(2)
  })
})

describe('RichMessageBubble', () => {
  it('renders every article in a public-account bundle', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)

    render(
      <RichMessageBubble
        contentData={{
          type: 'share',
          title: 'Article one',
          url: 'https://example.test/one',
          appname: 'Fixture Publisher',
          articles: [
            { title: 'Article one', url: 'https://example.test/one' },
            { title: 'Article two', url: 'https://example.test/two' },
            { title: 'Article three', url: 'https://example.test/three' }
          ]
        }}
      />
    )

    expect(screen.getByText('Fixture Publisher')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Article one' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Article two' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Article three' })).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: 'Article three' }))
    expect(open).toHaveBeenCalledWith('https://example.test/three', '_blank')
    open.mockRestore()
  })

  it('downloads and opens a file attachment from ShareBubble', async () => {
    const resolveFile = vi.fn().mockResolvedValue({ success: true, exists: false })
    const downloadFile = vi.fn().mockResolvedValue({
      success: true,
      filePath: '/tmp/fixture-downloads/01234567_测试报告.md',
      fileName: '测试报告.md',
      fileSize: 13003,
      md5: '0123456789abcdef0123456789abcdef',
      byteIdentical: true,
      verification: 'md5_verified',
      source: 'downloaded'
    })
    const openLocalFile = vi.fn().mockResolvedValue({ success: true })
    const revealLocalFile = vi.fn().mockResolvedValue({ success: true })
    window.api = {
      copyImage: vi.fn(),
      resolveFile,
      downloadFile,
      openLocalFile,
      revealLocalFile
    } as unknown as typeof window.api

    render(
      <RichMessageBubble
        contentData={{
          type: 'share',
          title: '测试报告.md',
          url: '',
          appname: '微信电脑版',
          typeVal: '6',
          fileExt: 'md',
          fileSize: 13003,
          fileMd5: '0123456789abcdef0123456789abcdef'
        }}
        sessionId="filehelper"
        localId={1154}
        createTime={1798429114}
      />
    )

    await waitFor(() => expect(resolveFile).toHaveBeenCalledTimes(1))
    expect(resolveFile).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'filehelper',
        localId: 1154,
        title: '测试报告.md',
        fileSize: 13003,
        fileMd5: '0123456789abcdef0123456789abcdef'
      })
    )

    const dlBtn = await screen.findByRole('button', { name: '下载文件' })
    await userEvent.click(dlBtn)

    await waitFor(() => expect(downloadFile).toHaveBeenCalledTimes(1))
    expect(downloadFile).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'filehelper',
        localId: 1154,
        title: '测试报告.md',
        fileExt: 'md',
        fileSize: 13003,
        fileMd5: '0123456789abcdef0123456789abcdef',
        forceDownload: true
      })
    )
    expect(await screen.findByText('下载完成 · MD5 校验一致')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '打开文件' }))
    expect(openLocalFile).toHaveBeenCalledWith('/tmp/fixture-downloads/01234567_测试报告.md')

    await userEvent.click(screen.getByRole('button', { name: '在文件夹中显示' }))
    expect(revealLocalFile).toHaveBeenCalledWith('/tmp/fixture-downloads/01234567_测试报告.md')
  })
})
