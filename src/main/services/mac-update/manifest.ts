import { createPublicKey, verify } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gt, rcompare, valid } from 'semver'
import { getMetadata } from './transport'

const repository = 'Wxw-Gu/TraceMemo'
const endpoint = `https://api.github.com/repos/${repository}/releases`
const editions = ['standard', 'public', 'native', 'send-runtime']

export interface Build {
  edition: string
  publicKey: string
  arch: string
  current: string
}

export interface Package {
  version: string
  filename: string
  size: number
  sha256: string
  cdhash: string
  releaseNotes?: string
}

interface Release {
  version: string
  tag: string
  assets: unknown[]
}

export interface Offer {
  version: string
  releaseNotes?: string
  download?: { url: string; asset: Package; envelope: unknown }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function channel(version: string): string {
  if (valid(version) !== version) throw new Error('应用版本号无效')
  return version.includes('-') ? 'prerelease' : 'stable'
}

export async function readBuild(resources: string, current: string, arch: string): Promise<Build> {
  const config: unknown = JSON.parse(await readFile(join(resources, 'mac-update.json'), 'utf8'))
  if (
    !record(config) ||
    typeof config.edition !== 'string' ||
    !editions.includes(config.edition) ||
    typeof config.publicKey !== 'string' ||
    !['arm64', 'x64'].includes(arch)
  ) {
    throw new Error('此安装包不支持自动更新')
  }
  return { edition: config.edition, publicKey: config.publicKey, arch, current }
}

function decode(base64: unknown): Buffer {
  if (typeof base64 !== 'string' || !base64.length || base64.length > 256 * 1024) {
    throw new Error('清单格式错误')
  }
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.toString('base64') !== base64) throw new Error('清单编码错误')
  return bytes
}

export function verifyManifest(envelope: unknown, build: Build, version: string): Package {
  let info: unknown
  try {
    if (!record(envelope)) throw new Error()
    const key = createPublicKey(build.publicKey)
    const payload = decode(envelope.payload)
    if (
      key.asymmetricKeyType !== 'ec' ||
      key.asymmetricKeyDetails?.namedCurve !== 'prime256v1' ||
      !verify('sha256', payload, key, decode(envelope.signature))
    ) {
      throw new Error()
    }
    info = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload))
  } catch {
    throw new Error('更新清单签名验证失败，已阻止安装')
  }

  const filename = `TraceMemo-${version}${build.arch === 'arm64' ? '-arm64' : ''}-mac.zip`
  if (
    !record(info) ||
    info.schema !== 1 ||
    info.product !== 'TraceMemo' ||
    info.bundleId !== 'com.tracememo.app' ||
    info.edition !== build.edition ||
    info.arch !== build.arch ||
    info.version !== version ||
    info.channel !== channel(version) ||
    info.channel !== channel(build.current) ||
    !gt(version, build.current) ||
    info.filename !== filename ||
    typeof info.size !== 'number' ||
    !Number.isSafeInteger(info.size) ||
    info.size <= 0 ||
    info.size > 1024 ** 3 ||
    typeof info.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(info.sha256) ||
    typeof info.cdhash !== 'string' ||
    !/^[a-f0-9]{40}$/.test(info.cdhash)
  ) {
    throw new Error('更新包与当前应用或发布版本不匹配')
  }
  const header = `## v${version}\n`
  return {
    filename,
    size: info.size,
    sha256: info.sha256,
    cdhash: info.cdhash,
    version,
    releaseNotes:
      typeof info.releaseNotes === 'string' && info.releaseNotes.startsWith(header)
        ? info.releaseNotes.slice(header.length).trim() || undefined
        : undefined
  }
}

function selectRelease(input: unknown, current: string): Release | undefined {
  const preview = channel(current) === 'prerelease'
  const releases = preview ? input : [input]
  if (!Array.isArray(releases)) throw new Error('无法读取发布记录')
  const matches: Release[] = []
  for (const item of releases) {
    if (
      !record(item) ||
      item.draft !== false ||
      item.prerelease !== preview ||
      typeof item.tag_name !== 'string' ||
      !Array.isArray(item.assets)
    ) {
      if (preview) continue
      throw new Error('发布记录与当前渠道不符')
    }
    const version = item.tag_name.replace(/^v/, '')
    if (valid(version) !== version || channel(version) !== channel(current)) {
      if (preview) continue
      throw new Error('发布版本号与当前渠道不符')
    }
    if (gt(version, current)) matches.push({ version, tag: item.tag_name, assets: item.assets })
  }
  return matches.sort((a, b) => rcompare(a.version, b.version))[0]
}

export async function findUpdate(build: Build): Promise<Offer | undefined> {
  const suffix = channel(build.current) === 'stable' ? '/latest' : '?per_page=30'
  const release = selectRelease(await getMetadata(endpoint + suffix), build.current)
  if (!release) return
  const { version, tag, assets } = release
  const name = `mac-update-${build.edition}-${build.arch}.json`
  const files = assets.filter(record)
  const matches = files.filter((item) => item.name === name)
  if (!build.publicKey || !matches.length) return { version }
  if (matches.length !== 1) throw new Error('更新清单不唯一')
  const base = `https://github.com/${repository}/releases/download/${tag}/`
  const envelope = await getMetadata(base + name)
  const asset = verifyManifest(envelope, build, version)
  const zip = files.filter((file) => file.name === asset.filename)
  if (zip.length !== 1 || zip[0].size !== asset.size) throw new Error('发布文件与签名清单不符')
  return {
    version,
    releaseNotes: asset.releaseNotes,
    download: { url: base + asset.filename, asset, envelope }
  }
}
