import { createRequire } from 'node:module'
import { generateKeyPairSync, type KeyObject } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { verifyManifest as verifyOnClient } from '../../src/main/services/mac-update/manifest'

type Envelope = { payload: string; signature: string }
type Asset = { file: string; size: number; sha256: string }

const { signManifest, verifyManifest, checkChannel, checkDraft } = createRequire(import.meta.url)(
  '../../scripts/mac-update-release.cjs'
) as {
  signManifest: (payload: object, privateKey: KeyObject, publicKey: KeyObject) => Envelope
  verifyManifest: (envelope: Envelope, expected: object, publicKey: KeyObject) => void
  checkChannel: (version: string, channel: string) => void
  checkDraft: (draft: object, options: object, assets: Asset[]) => void
}

const payload = {
  schema: 1,
  product: 'TraceMemo',
  bundleId: 'com.tracememo.app',
  edition: 'standard',
  arch: 'arm64',
  channel: 'stable',
  version: '2.8.0',
  filename: 'TraceMemo-2.8.0-arm64-mac.zip',
  size: 4096,
  sha256: 'a'.repeat(64),
  cdhash: 'b'.repeat(40),
  dmg: { filename: 'tracememo-2.8.0-arm64.dmg', size: 5120, sha256: 'd'.repeat(64) },
  releaseNotes: '## v2.8.0\n- 修复显示问题'
}

const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })

describe('macOS release signing', () => {
  it('signs the UTF-8 payload and checks it against the final package', () => {
    const envelope = signManifest(payload, keys.privateKey, keys.publicKey)
    expect(JSON.parse(Buffer.from(envelope.payload, 'base64').toString())).toEqual(payload)
    expect(() => verifyManifest(envelope, payload, keys.publicKey)).not.toThrow()
    const changedDmg = { ...payload, dmg: { ...payload.dmg, size: 4097 } }
    expect(() => verifyManifest(envelope, changedDmg, keys.publicKey)).toThrow(/不一致/)
    const changed = { ...payload, size: payload.size + 1 }
    expect(() => verifyManifest(envelope, changed, keys.publicKey)).toThrow(/不一致/)
    const altered = Buffer.from(JSON.stringify(changed)).toString('base64')
    expect(() =>
      verifyManifest({ ...envelope, payload: altered }, changed, keys.publicKey)
    ).toThrow(/签名无效/)
    expect(() =>
      verifyManifest({ ...envelope, signature: envelope.signature + '!' }, payload, keys.publicKey)
    ).toThrow(/签名无效/)
  })

  it.each(['arm64', 'x64'])('produces a client-verifiable %s update', (arch) => {
    const filename = arch === 'x64' ? 'TraceMemo-2.8.0-mac.zip' : payload.filename
    const envelope = signManifest({ ...payload, arch, filename }, keys.privateKey, keys.publicKey)
    const build = {
      edition: 'standard',
      arch,
      current: '2.7.0',
      publicKey: keys.publicKey.export({ format: 'pem', type: 'spki' }).toString()
    }
    expect(verifyOnClient(envelope, build, payload.version)).toMatchObject({
      filename,
      sha256: payload.sha256,
      cdhash: payload.cdhash,
      releaseNotes: '- 修复显示问题'
    })
    expect(() =>
      verifyOnClient(envelope, { ...build, edition: 'native' }, payload.version)
    ).toThrow()
  })

  it('rejects key mix-ups and non-P-256 signing keys', () => {
    const another = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    expect(() => signManifest(payload, keys.privateKey, another.publicKey)).toThrow(/签名无效/)
    const wrongCurve = generateKeyPairSync('ec', { namedCurve: 'secp384r1' })
    expect(() => signManifest(payload, wrongCurve.privateKey, wrongCurve.publicKey)).toThrow(
      /P-256/
    )
  })

  it('omits signed release notes for a different version on macOS', () => {
    const envelope = signManifest(
      { ...payload, releaseNotes: '## v2.7.0\n- 旧版' },
      keys.privateKey,
      keys.publicKey
    )
    const build = {
      edition: 'standard',
      arch: 'arm64',
      current: '2.7.0',
      publicKey: keys.publicKey.export({ format: 'pem', type: 'spki' }).toString()
    }
    expect(verifyOnClient(envelope, build, payload.version).releaseNotes).toBeUndefined()
  })

  it('keeps the release channel consistent with the target version', () => {
    expect(() => checkChannel('2.8.0', 'stable')).not.toThrow()
    expect(() => checkChannel('2.8.0-rc.1', 'prerelease')).not.toThrow()
    expect(() => checkChannel('2.8.0-rc.1', 'stable')).toThrow()
    expect(() => checkChannel('2.8.0', 'prerelease')).toThrow()
    expect(() => checkChannel('v2.8.0', 'stable')).toThrow()
    expect(() => checkChannel('../fixture', 'stable')).toThrow()
  })

  it('requires an unpublished release and an exact digest for every uploaded asset', () => {
    const asset = {
      name: payload.filename,
      size: payload.size,
      digest: 'sha256:' + payload.sha256,
      state: 'uploaded'
    }
    const draft = { tag_name: 'v2.8.0', draft: true, prerelease: false, assets: [asset] }
    const files = [{ file: payload.filename, size: payload.size, sha256: payload.sha256 }]
    expect(() => checkDraft(draft, payload, files)).not.toThrow()
    for (const change of [
      { draft: false },
      { prerelease: true },
      { tag_name: 'v2.7.0' },
      { assets: [] },
      { assets: [asset, asset] },
      { assets: [{ ...asset, state: 'starter' }] },
      { assets: [{ ...asset, digest: 'sha256:' + 'b'.repeat(64) }] }
    ]) {
      expect(() => checkDraft({ ...draft, ...change }, payload, files)).toThrow()
    }
  })
})
