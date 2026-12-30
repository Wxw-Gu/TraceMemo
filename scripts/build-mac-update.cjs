/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
const { execFileSync } = require('node:child_process')
const { createPublicKey } = require('node:crypto')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

function publicKeyForBuild(file) {
  if (!file) return ''
  const pem = readFileSync(file, 'utf8')
  if (!pem.startsWith('-----BEGIN PUBLIC KEY-----')) throw new Error('需要 SPKI PEM 公钥')
  const key = createPublicKey(pem)
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('需要 P-256 更新公钥')
  }
  return key.export({ format: 'pem', type: 'spki' })
}

function sourceRevision() {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: join(__dirname, '..'),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  try {
    if (!git('status', '--porcelain')) return git('rev-parse', 'HEAD')
  } catch {
    return null
  }
  return null
}
exports.sourceRevision = sourceRevision

exports.buildMacUpdate = function buildMacUpdate(resources, arch, sendRuntime) {
  const edition = process.env.TRACEMEMO_EDITION || (sendRuntime ? 'send-runtime' : 'standard')
  if (!['standard', 'native', 'public', 'send-runtime'].includes(edition)) {
    throw new Error('未知发行类型')
  }
  const publicKey = publicKeyForBuild(process.env.TRACEMEMO_UPDATE_PUBLIC_KEY)
  const revision = publicKey ? sourceRevision() : null
  writeFileSync(
    join(resources, 'mac-update.json'),
    JSON.stringify({ edition, publicKey, revision })
  )
  if (!publicKey) {
    console.warn('[mac-update] 未指定更新公钥，此构建仅支持手动下载')
    return
  }

  const helper = join(resources, 'tm-update')
  const cpu = arch === 'x64' ? 'x86_64' : 'arm64'
  execFileSync('/usr/bin/xcrun', [
    'swiftc',
    '-O',
    '-target',
    cpu + '-apple-macos12.0',
    join(__dirname, '../native/mac-update/main.swift'),
    '-o',
    helper
  ])
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', helper])
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', helper])
}
