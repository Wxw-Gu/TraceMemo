/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execFileSync, spawnSync } = require('node:child_process')
const {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomUUID,
  sign,
  verify
} = require('node:crypto')
const { isDeepStrictEqual } = require('node:util')
const semver = require('semver')
const YAML = require('yaml')
const asar = require('@electron/asar')
const { readBinaryArchitectures } = require('./binary-arch.cjs')
const { selectVersionNotes } = require('./version-notes.cjs')
const { enforceSendRuntimeBoundary } = require('./after-pack.cjs')
const { sourceRevision } = require('./build-mac-update.cjs')

const project = path.resolve(__dirname, '..')
const repo = 'Wxw-Gu/TraceMemo'
const bundleId = 'com.tracememo.app'

function check(condition, message) {
  if (!condition) throw new Error(message)
}

function checkChannel(version, channel) {
  check(typeof version === 'string' && semver.valid(version) === version, '发布版本号无效')
  const expected = semver.prerelease(version) ? 'prerelease' : 'stable'
  check(channel === expected, '版本号与发布渠道不一致')
}

function checkKey(key, type) {
  check(
    key?.type === type &&
      key.asymmetricKeyType === 'ec' &&
      key.asymmetricKeyDetails?.namedCurve === 'prime256v1',
    '需要独立的 P-256 更新签名密钥'
  )
}

function loadPrivateKey(file) {
  check(file && path.isAbsolute(file), '请用 TRACEMEMO_UPDATE_PRIVATE_KEY 指定仓库外的私钥文件')
  const resolved = fs.realpathSync(file)
  check(!resolved.startsWith(fs.realpathSync(project) + path.sep), '私钥必须存放在仓库外')
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  )
  try {
    const stat = fs.fstatSync(fd)
    check(
      stat.isFile() &&
        stat.size < 16384 &&
        stat.uid === process.getuid() &&
        stat.nlink === 1 &&
        !(stat.mode & 0o077),
      '私钥应为仅本用户可读的独立文件'
    )
    const bytes = fs.readFileSync(fd)
    try {
      return createPrivateKey(bytes)
    } finally {
      bytes.fill(0)
    }
  } finally {
    fs.closeSync(fd)
  }
}

function verifyManifest(envelope, expected, publicKey) {
  checkKey(publicKey, 'public')
  const bytes = Buffer.from(envelope.payload, 'base64')
  const signature = Buffer.from(envelope.signature, 'base64')
  check(
    bytes.toString('base64') === envelope.payload &&
      signature.toString('base64') === envelope.signature &&
      verify('sha256', bytes, publicKey, signature),
    '更新清单签名无效'
  )
  check(
    isDeepStrictEqual(JSON.parse(bytes.toString('utf8')), expected),
    '更新清单与最终安装包不一致'
  )
}

function signManifest(payload, privateKey, publicKey) {
  checkKey(privateKey, 'private')
  const bytes = Buffer.from(JSON.stringify(payload))
  const envelope = {
    payload: bytes.toString('base64'),
    signature: sign('sha256', bytes, privateKey).toString('base64')
  }
  check(envelope.payload.length <= 256 * 1024, '更新清单超过客户端大小限制')
  verifyManifest(envelope, payload, publicKey)
  return envelope
}

function digest(file) {
  const sha256 = createHash('sha256')
  const sha512 = createHash('sha512')
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  )
  try {
    const stat = fs.fstatSync(fd)
    check(stat.isFile() && stat.size > 0, '发布文件缺失或为空')
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    let length
    while ((length = fs.readSync(fd, buffer)) > 0) {
      sha256.update(buffer.subarray(0, length))
      sha512.update(buffer.subarray(0, length))
    }
    return { file, size: stat.size, sha256: sha256.digest('hex'), sha512: sha512.digest('base64') }
  } finally {
    fs.closeSync(fd)
  }
}

function inspectBundle(directory, { arch, version, publicKey, revision }) {
  const app = path.join(directory, 'TraceMemo.app')
  check(
    fs.lstatSync(app).isDirectory() &&
      fs.readdirSync(directory).filter((name) => name.endsWith('.app')).length === 1,
    '安装包应用目录异常'
  )
  const contents = path.join(app, 'Contents')
  const resources = path.join(contents, 'Resources')
  for (const member of [
    'Info.plist',
    'MacOS/TraceMemo',
    'Resources/app.asar',
    'Resources/tm-update',
    'Resources/mac-update.json'
  ]) {
    const file = path.join(contents, member)
    check(fs.lstatSync(file).isFile() && fs.realpathSync(file) === file, '应用内文件路径异常')
  }
  const info = JSON.parse(
    execFileSync('/usr/bin/plutil', [
      '-convert',
      'json',
      '-o',
      '-',
      path.join(contents, 'Info.plist')
    ])
  )
  const pkg = JSON.parse(asar.extractFile(path.join(resources, 'app.asar'), 'package.json'))
  check(
    info.CFBundleIdentifier === bundleId &&
      info.CFBundleExecutable === 'TraceMemo' &&
      info.CFBundleShortVersionString === version &&
      pkg.version === version &&
      pkg.name === 'tracememo',
    '应用标识或版本与发布目标不一致'
  )
  enforceSendRuntimeBoundary(resources, 'darwin', false)
  const config = JSON.parse(fs.readFileSync(path.join(resources, 'mac-update.json'), 'utf8'))
  if (revision) check(config.revision === revision, '安装包源码提交与发布标签不匹配')
  check(
    !fs.existsSync(path.join(resources, 'resources', 'tracememo-build.json')) &&
      config.edition === 'standard' &&
      config.publicKey === publicKey.export({ type: 'spki', format: 'pem' }),
    '应用版本类型或内置公钥不一致'
  )
  const helper = path.join(resources, 'tm-update')
  for (const exe of [path.join(contents, 'MacOS', 'TraceMemo'), helper]) {
    fs.accessSync(exe, fs.constants.X_OK)
    check(isDeepStrictEqual(readBinaryArchitectures(exe), [arch]), '应用或更新助手架构不一致')
  }
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', helper])
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
  const details = spawnSync('/usr/bin/codesign', ['-dvvv', app], { encoding: 'utf8' })
  const cdhash = /^CDHash=([a-f0-9]{40})$/m.exec(details.stderr)?.[1]
  check(details.status === 0 && cdhash, '无法确认应用代码签名摘要')
  return cdhash
}

function extractForReview(file, work) {
  // 与客户端复用同一套解包约束，避免签出只能用系统工具展开的 ZIP。
  const ts = require('typescript')
  const source = fs.readFileSync(
    path.join(project, 'src/main/services/mac-update/archive.ts'),
    'utf8'
  )
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 }
  })
  execFileSync(process.execPath, ['--input-type=module', '-', file, work], {
    cwd: project,
    input: outputText + '\nawait extractApp(process.argv[2], process.argv[3])'
  })
}

function inspectPackage(file, options) {
  const original = digest(file)
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tracememo-release-')))
  const dmg = file.endsWith('.dmg')
  let mounted = false
  try {
    if (dmg) {
      execFileSync('/usr/bin/hdiutil', [
        'attach',
        '-readonly',
        '-nobrowse',
        '-noautoopen',
        '-mountpoint',
        work,
        file
      ])
      mounted = true
    } else {
      extractForReview(file, work)
    }
    const cdhash = inspectBundle(work, options)
    check(digest(file).sha256 === original.sha256, '核验期间安装包内容发生变化')
    return { ...original, cdhash }
  } finally {
    if (mounted) execFileSync('/usr/bin/hdiutil', ['detach', work])
    if (dmg) {
      if (fs.existsSync(work)) fs.rmdirSync(work)
    } else {
      fs.rmSync(work, { recursive: true, force: true })
    }
  }
}

function writeOutput(file, data) {
  const temp = file + '.' + randomUUID()
  try {
    fs.writeFileSync(temp, data, { flag: 'wx' })
    fs.renameSync(temp, file)
  } finally {
    fs.rmSync(temp, { force: true })
  }
}

function releaseFiles({ root, version, publicKey, privateKey, channel, revision }) {
  checkChannel(version, channel)
  check(fs.lstatSync(root).isDirectory(), '构建输出目录无效')
  checkKey(publicKey, 'public')
  if (privateKey) {
    checkKey(privateKey, 'private')
    check(createPublicKey(privateKey).equals(publicKey), '签名私钥与内置公钥不匹配')
  }
  const notes = selectVersionNotes(
    fs.readFileSync(path.join(project, 'version.md'), 'utf8'),
    version
  )
  const releaseNotes = notes ? '## v' + version + '\n' + notes : undefined
  const releases = ['x64', 'arm64'].map((arch) => {
    const dir = path.join(root, 'mac-' + arch)
    check(fs.lstatSync(dir).isDirectory(), '安装包目录无效')
    const filename = 'TraceMemo-' + version + (arch === 'arm64' ? '-arm64' : '') + '-mac.zip'
    const options = { arch, version, publicKey, revision }
    const zip = inspectPackage(path.join(dir, filename), options)
    const dmg = inspectPackage(path.join(dir, `tracememo-${version}-${arch}.dmg`), options)
    check(zip.size <= 1024 ** 3, 'ZIP 超过客户端大小限制')
    check(zip.cdhash === dmg.cdhash, 'DMG 与 ZIP 中的应用不一致')
    const payload = {
      schema: 1,
      product: 'TraceMemo',
      bundleId,
      edition: 'standard',
      channel,
      arch,
      version,
      filename,
      size: zip.size,
      sha256: zip.sha256,
      cdhash: zip.cdhash,
      dmg: { filename: path.basename(dmg.file), size: dmg.size, sha256: dmg.sha256 },
      ...(releaseNotes && { releaseNotes })
    }
    const manifest = path.join(root, `mac-update-standard-${arch}.json`)
    return {
      zip,
      dmg,
      payload,
      manifest,
      maps: [zip, dmg].flatMap(({ file }) => {
        const map = file + '.blockmap'
        if (!fs.existsSync(map) || fs.statSync(map).mtimeMs < fs.statSync(file).mtimeMs) return []
        return [digest(map)]
      })
    }
  })

  const artifacts = releases.flatMap((r) => [r.zip, r.dmg])
  const files = artifacts.map(({ file, size, sha512 }) => ({
    url: path.basename(file),
    size,
    sha512
  }))
  const metadata = {
    version,
    files,
    path: files[0].url,
    sha512: files[0].sha512,
    ...(releaseNotes && { releaseNotes }),
    releaseDate: new Date(
      Math.max(...artifacts.map(({ file }) => fs.statSync(file).mtimeMs))
    ).toISOString()
  }
  const latest = path.join(root, 'latest-mac.yml')
  if (privateKey) {
    for (const { payload, manifest } of releases) {
      writeOutput(manifest, JSON.stringify(signManifest(payload, privateKey, publicKey)) + '\n')
    }
    writeOutput(latest, YAML.stringify(metadata))
  }
  check(
    isDeepStrictEqual(YAML.parse(fs.readFileSync(latest, 'utf8')), metadata),
    '兼容清单与安装包不一致'
  )
  const assets = [digest(latest)]
  for (const { zip, dmg, payload, manifest, maps } of releases) {
    verifyManifest(JSON.parse(fs.readFileSync(manifest, 'utf8')), payload, publicKey)
    assets.push(zip, dmg, ...maps, digest(manifest))
  }
  return assets
}

function signRelease(options) {
  checkKey(options.privateKey, 'private')
  return releaseFiles(options)
}

function verifyRelease(options) {
  return releaseFiles({ ...options, privateKey: undefined })
}

function checkDraft(draft, { version, channel }, assets) {
  check(
    draft.draft === true &&
      draft.tag_name === 'v' + version &&
      draft.prerelease === (channel === 'prerelease'),
    'GitHub 草稿版本或渠道不一致'
  )
  for (const { file, size, sha256 } of assets) {
    const matches = draft.assets.filter((a) => a.name === path.basename(file))
    check(
      matches.length === 1 &&
        matches[0].state === 'uploaded' &&
        matches[0].size === size &&
        matches[0].digest === 'sha256:' + sha256,
      'GitHub 草稿文件校验失败 ' + path.basename(file)
    )
  }
}

function uploadDraft(options) {
  const revision = sourceRevision()
  check(revision, '请在干净的发布提交上构建并上传草稿')
  const assets = verifyRelease({ ...options, revision })
  const tag = 'v' + options.version
  const gh = (...args) =>
    execFileSync('gh', args, {
      encoding: 'utf8',
      env: { ...process.env, GH_HOST: 'github.com' }
    }).trim()
  const commit = gh('api', 'repos/' + repo + '/commits/' + tag, '--jq', '.sha')
  check(commit === revision && revision === sourceRevision(), '远端标签与当前提交不一致')
  const exists = gh(
    'api',
    'repos/' + repo + '/releases?per_page=100',
    '--paginate',
    '--jq',
    `.[] | select(.tag_name == "${tag}") | .id`
  )
  check(!exists, '该版本已有发布或草稿，已停止上传')
  gh(
    'release',
    'create',
    tag,
    '--repo',
    repo,
    '--draft',
    '--verify-tag',
    ...(options.channel === 'prerelease' ? ['--prerelease'] : []),
    '--title',
    options.version,
    '--notes',
    '',
    ...assets.map(({ file }) => file)
  )
  const id = gh(
    'release',
    'view',
    tag,
    '--repo',
    repo,
    '--json',
    'databaseId',
    '--jq',
    '.databaseId'
  )
  checkDraft(JSON.parse(gh('api', 'repos/' + repo + '/releases/' + id)), options, assets)
}

if (require.main === module) {
  try {
    const command = process.argv[2]
    check(
      ['preflight', 'sign', 'verify', 'draft'].includes(command),
      '请指定 preflight、sign、verify 或 draft'
    )
    const pub = process.env.TRACEMEMO_UPDATE_PUBLIC_KEY
    check(pub && path.isAbsolute(pub), '请用 TRACEMEMO_UPDATE_PUBLIC_KEY 指定公钥文件')
    const pem = fs.readFileSync(pub, 'utf8')
    check(pem.startsWith('-----BEGIN PUBLIC KEY-----'), '需要 SPKI PEM 公钥')
    const options = {
      version: require('../package.json').version,
      root: path.join(project, 'dist', 'release'),
      publicKey: createPublicKey(pem),
      channel: process.env.TRACEMEMO_UPDATE_CHANNEL || 'stable'
    }
    if (command === 'preflight') {
      checkChannel(options.version, options.channel)
      checkKey(options.publicKey, 'public')
      const key = loadPrivateKey(process.env.TRACEMEMO_UPDATE_PRIVATE_KEY)
      check(createPublicKey(key).equals(options.publicKey), '签名私钥与内置公钥不匹配')
    } else if (command === 'sign') {
      signRelease({
        ...options,
        privateKey: loadPrivateKey(process.env.TRACEMEMO_UPDATE_PRIVATE_KEY)
      })
    } else if (command === 'verify') {
      verifyRelease(options)
    } else {
      uploadDraft(options)
    }
    console.log(`[mac-update] ${command} v${options.version} ${options.channel} arm64 + x64 OK`)
  } catch (error) {
    console.error('[mac-update]', error.message)
    process.exitCode = 1
  }
}

module.exports = {
  signManifest,
  verifyManifest,
  signRelease,
  verifyRelease,
  checkChannel,
  checkDraft
}
