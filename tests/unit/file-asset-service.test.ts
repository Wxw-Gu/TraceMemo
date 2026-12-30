import { createHash } from 'crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildDownloadedFileTargetName,
  extractFileAttachMeta,
  FileAssetService
} from '../../src/main/file-asset-service'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('file asset service', () => {
  it('prefers the message month and supports duplicate download suffixes', () => {
    const accountRoot = mkdtempSync(join(tmpdir(), 'wxe-file-asset-'))
    roots.push(accountRoot)
    const august = join(accountRoot, 'msg', 'file', '2026-08')
    const july = join(accountRoot, 'msg', 'file', '2026-07')
    mkdirSync(august, { recursive: true })
    mkdirSync(july, { recursive: true })
    writeFileSync(join(july, '产品说明.txt'), 'old')
    writeFileSync(join(august, '产品说明(1).txt'), 'current')

    const service = new FileAssetService({ getAccountRoot: () => accountRoot })
    const result = service.resolve('产品说明.txt', new Date(2026, 7, 4).getTime() / 1000)

    expect(result).toMatchObject({ success: true, fileName: '产品说明(1).txt' })
    expect(result.filePath).toBe(realpathSync(join(august, '产品说明(1).txt')))
  })

  it('rejects same-name files from other months or missing createTime when MD5 is absent', () => {
    const accountRoot = mkdtempSync(join(tmpdir(), 'wxe-file-asset-cross-month-'))
    roots.push(accountRoot)
    const oct = join(accountRoot, 'msg', 'file', '2026-10')
    mkdirSync(oct, { recursive: true })
    writeFileSync(join(oct, 'installer-universal(1).dmg'), 'older-october-binary')
    writeFileSync(join(oct, 'installer-universal(2).dmg'), 'older-october-binary-2')

    const service = new FileAssetService({ getAccountRoot: () => accountRoot })
    const decTime = new Date(2026, 11, 28, 12, 0).getTime() / 1000

    expect(service.resolve('installer-universal.dmg', decTime)).toMatchObject({
      success: false
    })
    expect(
      service.resolve('installer-universal.dmg', decTime, {
        fileSize: Buffer.byteLength('older-october-binary')
      })
    ).toMatchObject({ success: false })
    expect(service.resolve('installer-universal.dmg')).toMatchObject({ success: false })
  })

  it('requires exact MD5 and byte size match when message declares file identity', () => {
    const accountRoot = mkdtempSync(join(tmpdir(), 'wxe-file-asset-md5-'))
    roots.push(accountRoot)
    const oct = join(accountRoot, 'msg', 'file', '2026-10')
    const dec = join(accountRoot, 'msg', 'file', '2026-12')
    mkdirSync(oct, { recursive: true })
    mkdirSync(dec, { recursive: true })

    const oldBytes = Buffer.from('same-length-aaaa')
    const newBytes = Buffer.from('same-length-bbbb')
    const newMd5 = createHash('md5').update(newBytes).digest('hex')
    writeFileSync(join(oct, 'installer-universal(2).dmg'), oldBytes)
    writeFileSync(join(dec, 'installer-universal.dmg'), oldBytes)

    const service = new FileAssetService({ getAccountRoot: () => accountRoot })
    const decTime = new Date(2026, 11, 28, 12, 0).getTime() / 1000

    expect(
      service.resolve('installer-universal.dmg', decTime, {
        fileMd5: newMd5,
        fileSize: newBytes.length
      })
    ).toMatchObject({ success: false })

    writeFileSync(join(dec, 'installer-universal(1).dmg'), newBytes)
    const matched = service.resolve('installer-universal.dmg', decTime, {
      fileMd5: newMd5,
      fileSize: newBytes.length
    })
    expect(matched).toMatchObject({
      success: true,
      fileName: 'installer-universal(1).dmg',
      fileSize: newBytes.length,
      source: 'wechat'
    })
  })

  it('resolves via file_hardlink_info_v4 and verifies MD5 before accepting', () => {
    const accountRoot = mkdtempSync(join(tmpdir(), 'wxe-file-asset-hl-'))
    roots.push(accountRoot)
    const dec = join(accountRoot, 'msg', 'file', '2026-12')
    mkdirSync(dec, { recursive: true })

    const bytes = Buffer.from('verified-hardlink-payload')
    const md5 = createHash('md5').update(bytes).digest('hex')
    const realTarget = join(dec, 'report(3).pdf')
    writeFileSync(realTarget, bytes)

    const resolveFileHardlink = vi.fn().mockReturnValue({
      md5,
      file_name: 'report(3).pdf',
      file_size: bytes.length,
      dir1: '2026-12',
      full_path: realpathSync(realTarget)
    })

    const service = new FileAssetService({
      getAccountRoot: () => accountRoot,
      resolveFileHardlink
    })
    const result = service.resolve('report.pdf', new Date(2026, 11, 28).getTime() / 1000, {
      fileMd5: md5,
      fileSize: bytes.length
    })

    expect(resolveFileHardlink).toHaveBeenCalledWith(md5)
    expect(result).toMatchObject({
      success: true,
      filePath: realpathSync(realTarget),
      fileName: 'report(3).pdf',
      fileSize: bytes.length,
      source: 'wechat'
    })
  })

  it('isolates downloaded-files by MD5 or timestamp without bare filename collision', () => {
    const accountRoot = mkdtempSync(join(tmpdir(), 'wxe-file-asset-extra-'))
    const downloadedDir = mkdtempSync(join(tmpdir(), 'wxe-file-dl-'))
    roots.push(accountRoot, downloadedDir)

    const payloadA = Buffer.from('download-version-a')
    const payloadB = Buffer.from('download-version-b-longer')
    const md5B = createHash('md5').update(payloadB).digest('hex')
    writeFileSync(join(downloadedDir, 'report.pdf'), payloadA)

    const service = new FileAssetService({ getAccountRoot: () => accountRoot }, [downloadedDir])
    expect(service.resolve('report.pdf')).toMatchObject({ success: false })
    expect(
      service.resolve('report.pdf', 1798429114, { fileMd5: md5B, fileSize: payloadB.length })
    ).toMatchObject({ success: false })

    const targetB = buildDownloadedFileTargetName('report.pdf', md5B, 1798429114)
    writeFileSync(join(downloadedDir, targetB), payloadB)
    expect(
      service.resolve('report.pdf', 1798429114, { fileMd5: md5B, fileSize: payloadB.length })
    ).toMatchObject({
      success: true,
      filePath: realpathSync(join(downloadedDir, targetB)),
      fileSize: payloadB.length,
      source: 'downloaded'
    })
  })

  it('extracts file metadata from appattach and sibling appmsg md5 while ignoring refermsg tags', () => {
    const xml = `<msg><appmsg><title>current.dmg</title><type>6</type><appattach><totallen>2048</totallen><fileext>dmg</fileext><cdnattachurl>305702010004</cdnattachurl><aeskey>00112233445566778899aabbccddeeff</aeskey></appattach><md5>aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa</md5><refermsg><title>quoted.dmg</title><totallen>9999</totallen><md5>bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb</md5></refermsg></appmsg></msg>`
    expect(extractFileAttachMeta(xml)).toMatchObject({
      title: 'current.dmg',
      fileSize: 2048,
      fileExt: 'dmg',
      cdnAttachUrl: '305702010004',
      aesKey: '00112233445566778899aabbccddeeff',
      md5: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    })
  })

  it('decodes XML entities in title so auto-downloaded target names match parsed bubble titles', () => {
    const accountRoot = mkdtempSync(join(tmpdir(), 'wxe-file-asset-entity-'))
    const downloadedDir = mkdtempSync(join(tmpdir(), 'wxe-file-dl-entity-'))
    roots.push(accountRoot, downloadedDir)

    const payload = Buffer.from('payload')
    const md5 = createHash('md5').update(payload).digest('hex')
    const xml = `<msg><appmsg><title>R&amp;D &quot;Q4&quot;.pdf</title><type>6</type><appattach><totallen>${payload.length}</totallen><fileext>pdf</fileext></appattach><md5>${md5}</md5></appmsg></msg>`
    const meta = extractFileAttachMeta(xml)
    const parsedTitle = 'R&D "Q4".pdf'
    expect(meta.title).toBe(parsedTitle)

    const targetName = buildDownloadedFileTargetName(meta.title || '', meta.md5, 1798429114)
    writeFileSync(join(downloadedDir, targetName), payload)

    const service = new FileAssetService({ getAccountRoot: () => accountRoot }, [downloadedDir])
    expect(
      service.resolve(parsedTitle, 1798429114, { fileMd5: md5, fileSize: payload.length })
    ).toMatchObject({ success: true, source: 'downloaded' })
  })
})
