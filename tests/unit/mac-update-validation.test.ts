import { generateKeyPairSync, sign } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { finished } from 'node:stream/promises'
import { ZipArchive } from 'archiver'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { extractApp } from '../../src/main/services/mac-update/archive'
import { checkTarget, withCache } from '../../src/main/services/mac-update/installation'
import { findUpdate, verifyManifest } from '../../src/main/services/mac-update/manifest'

vi.mock('electron', () => ({ app: { isPackaged: false } }))
const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const build = {
  arch: 'arm64',
  current: '1.0.0',
  edition: 'standard',
  publicKey: publicKey.export({ format: 'pem', type: 'spki' }).toString()
}
const payload = {
  schema: 1,
  product: 'TraceMemo',
  edition: 'standard',
  arch: 'arm64',
  channel: 'stable',
  version: '1.1.0',
  filename: 'TraceMemo-1.1.0-arm64-mac.zip',
  bundleId: 'com.tracememo.app',
  sha256: 'a'.repeat(64),
  cdhash: 'b'.repeat(40),
  size: 1024
}

function signed(changes: object = {}): object {
  const bytes = Buffer.from(JSON.stringify({ ...payload, ...changes }))
  return {
    payload: bytes.toString('base64'),
    signature: sign('sha256', bytes, privateKey).toString('base64')
  }
}

describe('signed macOS update selection', () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each([
    { product: 'fixture' },
    { arch: 'x64' },
    { channel: 'prerelease' },
    { edition: 'native' },
    { version: '1.0.0' },
    { filename: '../TraceMemo.zip' },
    { bundleId: 'fixture.app' },
    { size: 0 },
    { size: 0.25 },
    { sha256: '' },
    { cdhash: '' }
  ])('refuses a valid signature for incompatible metadata %o', (change) => {
    expect(() => verifyManifest(signed(change), build, payload.version)).toThrow()
  })

  it('rejects replays, downgrades and altered signatures', () => {
    for (const current of ['1.1.0', '1.2.0', '1.0.0-beta.1']) {
      expect(() => verifyManifest(signed(), { ...build, current }, payload.version)).toThrow()
    }
    expect(() =>
      verifyManifest({ ...signed(), signature: 'AAAA' }, build, payload.version)
    ).toThrow(/签名/)
  })

  it('uses the newest eligible preview, ignores drafts and checks the exact asset size', async () => {
    const version = '1.1.0-rc.10'
    const filename = 'TraceMemo-' + version + '-arm64-mac.zip'
    const release = {
      draft: false,
      prerelease: true,
      tag_name: 'v' + version,
      assets: [{ name: 'mac-update-standard-arm64.json' }, { name: filename, size: 1024 }]
    }
    const preview = { ...build, current: '1.1.0-rc.1' }
    const request = vi.fn(async (url: URL) =>
      Response.json(
        url.hostname === 'api.github.com'
          ? [
              { ...release, tag_name: 'v1.2.0-rc.1', draft: true },
              { ...release, tag_name: 'v1.1.0-rc.2' },
              { ...release, tag_name: 'v1.2.0', prerelease: false },
              release
            ]
          : signed({ version, filename, channel: 'prerelease' })
      )
    )
    vi.stubGlobal('fetch', request)
    expect((await findUpdate(preview))?.download?.url).toContain('v' + version + '/' + filename)
    release.assets[1].size = 512
    await expect(findUpdate(preview)).rejects.toThrow(/发布文件/)
  })

  it('keeps manual delivery for legacy releases, never forges an automatic offer', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({ draft: false, prerelease: false, tag_name: 'v1.1.0', assets: [] })
    )
    expect(await findUpdate(build)).toEqual({ version: '1.1.0' })
    expect(await findUpdate({ ...build, current: '1.1.0' })).toBeUndefined()
  })
})

describe.skipIf(process.platform !== 'darwin')('macOS archive and target boundaries', () => {
  let root: string
  let work: string
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'fixture-update-')))
    work = await mkdtemp(join(root, 'work-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  async function zip(link?: string): Promise<string> {
    const out = join(root, 'app.zip')
    const archive = new ZipArchive({ zlib: { level: 1 } })
    const done = finished(archive.pipe(createWriteStream(out)))
    for (const name of [
      'TraceMemo.app/',
      'TraceMemo.app/Contents/',
      'TraceMemo.app/Contents/Frameworks/'
    ]) {
      archive.append('', { name, type: 'directory' })
    }
    archive.append('fixture', { name: 'TraceMemo.app/Contents/Frameworks/normal' })
    if (link) archive.symlink('TraceMemo.app/Contents/Frameworks/ref', link)
    await archive.finalize()
    await done
    return out
  }

  it('unpacks regular files and permits internal framework links', async () => {
    const app = await extractApp(await zip('normal'), work)
    expect(await readFile(join(app, 'Contents/Frameworks/ref'), 'utf8')).toBe('fixture')
  })

  it('refuses both a traversal and a mismatched local header before any write', async () => {
    const file = await zip()
    const data = await readFile(file)
    const first = data.indexOf('normal')
    expect(first).toBeGreaterThan(0)
    data.write('../bad', first)
    await writeFile(file, data)
    await expect(extractApp(file, work)).rejects.toThrow(/不安全/)
    data.write('../bad', data.lastIndexOf('normal'))
    await writeFile(file, data)
    await expect(extractApp(file, work)).rejects.toThrow(/不安全/)
  })

  it('rejects links outside the bundle', async () => {
    await expect(extractApp(await zip('../../../../outside'), work)).rejects.toThrow()
  })

  it('reads from the original handle and refuses a replaced archive', async () => {
    const path = await zip()
    await expect(
      extractApp(path, work, async () => {
        await rename(path, join(root, 'original.zip'))
        await writeFile(path, 'invalid')
      })
    ).rejects.toThrow(/不安全/)
    expect(await readFile(join(work, 'TraceMemo.app/Contents/Frameworks/normal'), 'utf8')).toBe(
      'fixture'
    )
  })

  it('rejects a mounted image, translocation, aliases and unwritable parents', async () => {
    for (const app of [
      '/Volumes/fixture/TraceMemo.app',
      '/private/AppTranslocation/fixture/TraceMemo.app'
    ]) {
      await expect(checkTarget(app)).rejects.toThrow(/应用程序/)
    }
    const app = join(work, 'TraceMemo.app')
    await mkdir(app)
    await symlink(app, join(root, 'TraceMemo.app'))
    await expect(checkTarget(join(root, 'TraceMemo.app'))).rejects.toThrow()
    await chmod(work, 0o500)
    try {
      await expect(checkTarget(app)).rejects.toThrow(/不可写/)
    } finally {
      await chmod(work, 0o700)
    }
  })

  it('locks the cache across operations and rejects a linked cache', async () => {
    await withCache(root, async () => {
      await expect(withCache(root, async () => {})).rejects.toThrow(/锁定/)
    })
    await withCache(root, async () => {})
    await symlink(root, join(work, 'mac-update-cache'))
    await expect(withCache(work, async () => {})).rejects.toThrow()
  })
})
