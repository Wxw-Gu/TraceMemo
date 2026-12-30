import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { afterEach, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  ready: true,
  accountRoot: '',
  reference: {
    messageId: 'message-1',
    sessionId: 'wxid_fixture',
    localId: 10,
    imageMd5: '0123456789abcdef0123456789abcdef',
    createTime: 1_756_000_000
  },
  fileReference: {
    messageId: '56',
    sessionId: 'wxid_fixture',
    localId: 56,
    createTime: 1_756_000_000,
    title: 'report.md',
    fileExt: 'md',
    fileSize: 12,
    fileMd5: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  },
  findImageFileAsync: vi.fn(async () => '/private/fixture/image.dat'),
  getCachedDecodedImage: vi.fn(async () => null),
  decryptImageToBase64WithFallbackAsync: vi.fn(async () => ({
    data: 'data:image/png;base64,iVBORw0KGgo=',
    filePath: '/private/fixture/image.dat'
  }))
}))

vi.mock('../../src/main/services/chat-service', () => ({
  isReady: () => fixture.ready,
  getChatDb: () => ({
    getWcdb4Client: () => ({
      getAccountRoot: () => fixture.accountRoot || '/private/fixture',
      getRawMessageContent: () => null
    })
  }),
  getImageMessageReference: (messageId: string) =>
    messageId === fixture.reference.messageId ? fixture.reference : null,
  getFileMessageReference: (mediaId: string) =>
    mediaId === 'file:fixture-1' ? fixture.fileReference : null
}))

vi.mock('../../src/main/services/settings-store', () => ({
  loadSettings: () => ({ dbRoot: '/private/fixture' })
}))

vi.mock('../../src/main/services/image-key-config-service', () => ({
  ImageKeyConfigService: class {
    getConfig(): { xorKey: string; aesKey: string } {
      return { xorKey: '0x40', aesKey: 'fixture-aes-key' }
    }
  }
}))

vi.mock('../../src/main/image-decrypt-service', () => ({
  ImageDecryptService: class {
    findImageFileAsync = fixture.findImageFileAsync
    getCachedDecodedImage = fixture.getCachedDecodedImage
    decryptImageToBase64WithFallbackAsync = fixture.decryptImageToBase64WithFallbackAsync
  }
}))

import {
  HttpMediaError,
  readImageMedia,
  setFileMediaDownloader,
  setOriginalImageMediaDownloader
} from '../../src/main/http-media-service'

const tempDirs: string[] = []
afterEach(() => {
  setOriginalImageMediaDownloader(undefined)
  setFileMediaDownloader(undefined)
  fixture.accountRoot = ''
  fixture.findImageFileAsync.mockReset()
  fixture.findImageFileAsync.mockResolvedValue('/private/fixture/image.dat')
  fixture.getCachedDecodedImage.mockReset()
  fixture.getCachedDecodedImage.mockResolvedValue(null)
  fixture.decryptImageToBase64WithFallbackAsync.mockReset()
  fixture.decryptImageToBase64WithFallbackAsync.mockResolvedValue({
    data: 'data:image/png;base64,iVBORw0KGgo=',
    filePath: '/private/fixture/image.dat'
  })
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('HTTP media service', () => {
  it('resolves a registered image message through the existing decrypt service', async () => {
    await expect(readImageMedia('message-1')).resolves.toMatchObject({
      kind: 'image',
      quality: 'original',
      mimeType: 'image/png',
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    })
    expect(fixture.findImageFileAsync).toHaveBeenCalledWith(
      fixture.reference.imageMd5,
      undefined,
      expect.objectContaining({
        allowThumbnail: false,
        sessionId: fixture.reference.sessionId,
        createTime: fixture.reference.createTime
      })
    )
  })

  it('does not resolve an unregistered message id', async () => {
    await expect(readImageMedia('unknown')).rejects.toMatchObject<HttpMediaError>({
      code: 'NOT_FOUND'
    })
  })

  it('reports database readiness separately', async () => {
    fixture.ready = false
    await expect(readImageMedia('message-1')).rejects.toMatchObject<HttpMediaError>({
      code: 'NOT_READY'
    })
    fixture.ready = true
  })

  it('downloads original image on demand when quality=original and local original is missing', async () => {
    fixture.findImageFileAsync.mockResolvedValueOnce(null as unknown as string)
    const downloader = vi.fn(async () => ({
      success: true,
      data: 'data:image/jpeg;base64,/9j/4AAQ'
    }))
    setOriginalImageMediaDownloader(downloader)

    const result = await readImageMedia('message-1', { downloadOriginal: true })
    expect(downloader).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'wxid_fixture',
        localId: 10,
        imageMd5: fixture.reference.imageMd5
      })
    )
    expect(result).toMatchObject({
      kind: 'image',
      quality: 'original',
      mimeType: 'image/jpeg'
    })
  })

  it('reads downloaded original from filePath when downloader returns wxe-media url instead of data url', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tm-http-orig-'))
    tempDirs.push(dir)
    const originalFile = join(dir, 'original.jpg')
    const rawJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
    writeFileSync(originalFile, rawJpg)

    fixture.findImageFileAsync.mockResolvedValueOnce(null as unknown as string)
    fixture.decryptImageToBase64WithFallbackAsync.mockResolvedValueOnce(null as unknown as {
      data: string
      filePath: string
    })
    setOriginalImageMediaDownloader(async () => ({
      success: true,
      data: 'wxe-media://original-images/original.jpg',
      filePath: originalFile,
      fileType: 'jpg'
    }))

    const result = await readImageMedia('message-1', { downloadOriginal: true })
    expect(result).toMatchObject({
      kind: 'image',
      quality: 'original',
      mimeType: 'image/jpeg',
      buffer: rawJpg
    })
  })

  it('downloads missing chat file on demand and streams metadata cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tm-http-file-'))
    tempDirs.push(dir)
    fixture.accountRoot = dir
    const downloadedPath = join(dir, 'aaaa_report.md')
    writeFileSync(downloadedPath, '# Hello File')

    const fileDownloader = vi.fn(async () => ({
      success: true,
      filePath: downloadedPath,
      fileName: 'report.md',
      fileSize: 12,
      verification: 'md5_verified',
      source: 'downloaded' as const
    }))
    setFileMediaDownloader(fileDownloader)

    const result = await readImageMedia('file:fixture-1')
    expect(fileDownloader).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({
      kind: 'file',
      filePath: downloadedPath,
      fileName: 'report.md',
      fileSize: 12,
      mimeType: 'text/markdown; charset=utf-8',
      verification: 'md5_verified',
      source: 'downloaded'
    })
  })
})
