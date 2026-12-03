#!/usr/bin/env node
/**
 * 把 examples/extensions 里的扩展同步到用户本机的安装副本。
 *
 * 为什么需要这个脚本：宿主从 `<userData>/extensions/<id>` 加载扩展代码，
 * 而不是从仓库。只改仓库的话，用户打开的仍是旧代码——曾经因此出现
 * 「代码改了、行为没变」的排查事故。
 *
 * 用法：
 *   node scripts/sync-installed-extensions.cjs --dry-run
 *   node scripts/sync-installed-extensions.cjs --id com.example.keyword-bot
 *   node scripts/sync-installed-extensions.cjs --all
 *
 * 选项：
 *   --all             同步 examples 里全部扩展（默认只同步已安装过的）
 *   --id <id>         只同步指定扩展，可重复
 *   --user-data <dir> 指定 userData 根目录（默认按平台推断，覆盖 WXE_USER_DATA）
 *   --force           应用正在运行时仍然替换（会导致 registry 被内存态回写）
 *   --dry-run         只打印将要做什么
 *
 * 退出码：0 成功；1 参数或环境错误；2 应用运行中且未加 --force。
 */

'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const REPO_ROOT = path.resolve(__dirname, '..')
const SOURCE_ROOT = path.join(REPO_ROOT, 'examples/extensions')
const DIGEST_SOURCE = path.join(REPO_ROOT, 'src/main/extensions/extension-code-digest.ts')
const REGISTRY_VERSION = 1

/**
 * 与安装器保持一致：这些内容不属于扩展产物，不复制、也不计入摘要。
 *
 * 模板（ZIP）安装还额外剔掉测试与私有脚本，见 `TEMPLATE_*`：两条安装路径产物不同，
 * 用同一套规则就会算出永久对不上的摘要。
 */
const IGNORED_DIRECTORIES = new Set(['.git', '.hg', '.svn', 'node_modules', '__pycache__', '.venv', 'venv'])
const IGNORED_FILES = new Set(['.DS_Store', 'Thumbs.db'])
const IGNORED_EXTENSIONS = new Set(['.pyc', '.log'])
const TEMPLATE_IGNORED_DIRECTORIES = new Set(['tests', 'coverage'])
const TEMPLATE_IGNORED_EXTENSIONS = new Set(['.pyc', '.log', '.env', '.local'])
const TEMPLATE_IGNORED_PATHS = new Set(['scripts/douyin.py', 'lib/bot-engine.js'])

function parseArgs(argv) {
  const options = { all: false, force: false, dryRun: false, ids: [], userData: '' }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '--all') options.all = true
    else if (token === '--force') options.force = true
    else if (token === '--dry-run') options.dryRun = true
    else if (token === '--id') options.ids.push(String(argv[(index += 1)] || '').trim())
    else if (token === '--user-data') options.userData = String(argv[(index += 1)] || '').trim()
    else if (token === '--help' || token === '-h') {
      console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0])
      process.exit(0)
    } else {
      throw new Error(`未知参数：${token}`)
    }
  }
  return options
}

function defaultUserData() {
  // 宿主把 userData 固定为产品名（app.setName），不使用 Electron 默认的 dev 后缀。
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library/Application Support/TraceMemo')
  }
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming'), 'TraceMemo')
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'TraceMemo')
}

function resolveUserData(explicit) {
  const fromEnv = String(process.env.WXE_USER_DATA || '').trim()
  const selected = explicit || fromEnv || defaultUserData()
  const resolved = path.resolve(selected)
  if (!fs.existsSync(resolved)) {
    throw new Error(`userData 目录不存在：${resolved}`)
  }
  return resolved
}

function isAppRunning() {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq TraceMemo.exe'], { encoding: 'utf8' })
      return /TraceMemo\.exe/i.test(out)
    }
    const out = execFileSync('pgrep', ['-fl', 'TraceMemo'], { encoding: 'utf8' })
    // 过滤掉本脚本自身与 IDE 里的同名路径，只认真实的应用进程。
    return out
      .split('\n')
      .filter(Boolean)
      .some((line) => /Electron|TraceMemo\.app|TraceMemo\.exe/i.test(line))
  } catch {
    return false
  }
}

function copyFilter(forTemplate, relative) {
  const name = path.basename(relative)
  if (TEMPLATE_IGNORED_PATHS.has(relative.split(path.sep).join('/'))) return false
  if (fs.statSync(relative).isDirectory()) {
    if (IGNORED_DIRECTORIES.has(name)) return false
    return !(forTemplate && TEMPLATE_IGNORED_DIRECTORIES.has(name))
  }
  if (IGNORED_FILES.has(name)) return false
  const extension = path.extname(name).toLowerCase()
  if (IGNORED_EXTENSIONS.has(extension)) return false
  return !(forTemplate && TEMPLATE_IGNORED_EXTENSIONS.has(extension))
}

/** 复制时按安装路径的规则过滤；staging 目录用来算「这份代码应该长什么样」。 */
function copyTree(from, to, forTemplate) {
  fs.mkdirSync(to, { recursive: true })
  fs.cpSync(from, to, { recursive: true, filter: (item) => copyFilter(forTemplate, item) })
  return countFiles(to)
}

function copyExtension(from, to, forTemplate) {
  fs.rmSync(to, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(to), { recursive: true })
  return copyTree(from, to, forTemplate)
}

function countFiles(root) {
  let total = 0
  const stack = [root]
  while (stack.length) {
    const current = stack.pop()
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory()) stack.push(path.join(current, entry.name))
      else total += 1
    }
  }
  return total
}

/** 摘要算法复用宿主的实现：不同源会让"代码未被修改"的判定永久漂移。 */
function loadDigest() {
  const compile = (() => {
    try {
      return require('esbuild').buildSync
    } catch {
      return null
    }
  })()
  if (!compile) return null
  const output = path.join(os.tmpdir(), `tm-code-digest-${process.pid}.cjs`)
  try {
    compile({
      entryPoints: [DIGEST_SOURCE],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile: output,
      logLevel: 'silent'
    })
    const module = require(output)
    return typeof module.computeDirectoryDigest === 'function' ? module.computeDirectoryDigest : null
  } catch {
    return null
  } finally {
    fs.rmSync(output, { force: true })
  }
}

function readManifest(dir) {
  const file = path.join(dir, 'manifest.json')
  if (!fs.existsSync(file)) return null
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function listSources() {
  const entries = []
  for (const entry of fs.readdirSync(SOURCE_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = path.join(SOURCE_ROOT, entry.name)
    const manifest = readManifest(dir)
    if (!manifest || !manifest.id) continue
    entries.push({ dir, dirName: entry.name, id: manifest.id, version: String(manifest.version || '') })
  }
  return entries
}

/** 摘要不可用（esbuild 缺失）时返回空串，调用方据此退化成「只比版本」。 */
function installDigest(compute, dir) {
  if (!compute || !fs.existsSync(dir)) return ''
  try {
    return compute(dir)
  } catch {
    return ''
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const userData = resolveUserData(options.userData)
  const registryPath = path.join(userData, 'extensions-state/registry.json')
  const installRoot = path.join(userData, 'extensions')
  if (!fs.existsSync(registryPath)) {
    throw new Error(`找不到扩展状态文件：${registryPath}`)
  }
  const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'))
  if (registry.version !== REGISTRY_VERSION) {
    throw new Error(`registry 版本 ${registry.version} 与脚本支持的 ${REGISTRY_VERSION} 不一致`)
  }

  const running = isAppRunning()
  if (running && !options.force && !options.dryRun) {
    console.error('TraceMemo 正在运行。')
    console.error('宿主启动时会把 registry 读进内存，运行期任何保存都会覆盖这里的改写，')
    console.error('结果是「代码版本与状态记录不一致」→ 扩展被暂停。')
    console.error('')
    console.error('请先退出 TraceMemo 再重跑本脚本；确认要在运行中替换则加 --force。')
    process.exit(2)
  }

  const sources = listSources()
  const byId = new Map(sources.map((item) => [item.id, item]))
  const records = new Map((registry.extensions || []).map((record) => [record.id, record]))
  const explicit = options.ids.filter(Boolean)
  const targets = explicit.length
    ? explicit
    : options.all
      ? sources.map((item) => item.id)
      : sources.filter((item) => records.has(item.id)).map((item) => item.id)

  const computeDigest = loadDigest()
  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-ext-sync-'))
  // 任何退出路径（含抛错）都要清掉 staging，否则临时目录会一直堆。
  process.on('exit', () => {
    try {
      fs.rmSync(stagingRoot, { recursive: true, force: true })
    } catch {
      // 清理失败不影响结果。
    }
  })
  const rows = []
  let changed = 0

  for (const id of targets) {
    const source = byId.get(id)
    const record = records.get(id)
    if (!source) {
      rows.push({ id, status: '跳过', detail: 'examples 里没有该扩展' })
      continue
    }
    if (!record && !options.all) {
      rows.push({ id, status: '跳过', detail: '本机未安装' })
      continue
    }
    // 用户独立安装的 package 包可能含私有运行时，未显式指定 --id 时禁止用仓库模板壳覆写。
    if (record && record.source === 'package' && explicit.length === 0) {
      rows.push({ id, status: '跳过', detail: '用户独立安装包（如需强制覆写请显式指定 --id）' })
      continue
    }

    const installDir = path.join(installRoot, id)
    const installedManifest = readManifest(installDir)
    const installedVersion = installedManifest ? String(installedManifest.version || '') : '(未安装)'
    const versionDiffers = installedVersion !== source.version
    const forTemplate = record ? record.source === 'template' : false
    // 版本号相同不等于代码相同：只改逻辑不升版本时，只比版本会得出"已最新"的错结论。
    // 摘要必须算「按安装路径过滤后」的内容，否则 tests/ 之类的差异会永远对不上。
    const staging = path.join(stagingRoot, id)
    copyTree(source.dir, staging, forTemplate)
    const sourceDigest = computeDigest ? computeDigest(staging) : ''
    const contentDiffers = Boolean(installedManifest) && Boolean(sourceDigest) && sourceDigest !== installDigest(computeDigest, installDir)
    const needsCopy = !installedManifest || versionDiffers || contentDiffers
    const needsVersionFix = Boolean(record) && record.version !== source.version

    if (!needsCopy && !needsVersionFix) {
      rows.push({ id, status: '已最新', detail: `v${source.version}` })
      continue
    }

    if (options.dryRun) {
      rows.push({
        id,
        status: '待替换',
        detail: versionDiffers
          ? `安装 v${installedVersion} → 仓库 v${source.version}`
          : `版本相同，代码不同（仓库内有未同步的修改）`
      })
      changed += 1
      continue
    }

    if (record) {
      const backupDir = path.join(userData, 'extensions-state/backup', `${id}-${Date.now()}`)
      if (fs.existsSync(installDir)) {
        fs.mkdirSync(path.dirname(backupDir), { recursive: true })
        fs.cpSync(installDir, backupDir, { recursive: true })
      }
    }

    const files = copyExtension(staging, installDir, forTemplate)
    if (record) {
      record.version = source.version
      // 只有原本就记过摘要、或模板来源的扩展才需要摘要；目录安装的类型没有这道校验。
      if (record.source === 'template' || record.installedCodeDigest) {
        if (computeDigest) record.installedCodeDigest = computeDigest(installDir)
      }
      record.updatedAt = Date.now()
    }
    rows.push({
      id,
      status: '已替换',
      detail: `v${installedVersion} → v${source.version}，${files} 个文件`
    })
    changed += 1
  }

  if (!options.dryRun && changed > 0) {
    fs.writeFileSync(registryPath, `${JSON.stringify(registry, null, 2)}\n`)
  }

  const width = Math.max(...rows.map((row) => row.id.length), 8)
  for (const row of rows) {
    console.log(`${row.id.padEnd(width)}  ${row.status}  ${row.detail}`)
  }
  console.log('')
  console.log(
    options.dryRun
      ? `预览完成：${changed} 个扩展需要替换（未改动任何文件）。`
      : changed > 0
        ? `已替换 ${changed} 个扩展。registry: ${registryPath}`
        : '所有扩展都是最新版本，无需替换。'
  )
  if (changed > 0 && !options.dryRun) {
    console.log('重启 TraceMemo 后新代码才会生效（扩展后台在启动时加载）。')
  }
  if (!computeDigest && rows.some((row) => row.status === '已替换')) {
    console.log('提示：未能加载 esbuild，已跳过程序摘要更新；下次模板更新可能提示「代码已被修改」。')
  }
}

try {
  main()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
