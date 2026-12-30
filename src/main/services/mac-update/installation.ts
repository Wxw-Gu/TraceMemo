import { app } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, lstat, mkdir, mkdtemp, open, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { extractApp, removeStaging } from './archive'
import { readBuild, type Build, type Package } from './manifest'
import { verifyArchive } from './transport'

const run = promisify(execFile)
const APP_NAME = 'TraceMemo.app'
const WORK_PREFIX = '.tracememo-update-'

export async function withCache<T>(userData: string, job: (dir: string) => Promise<T>): Promise<T> {
  const root = await realpath(userData)
  const dir = join(root, 'mac-update-cache')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const info = await lstat(dir)
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o777) !== 0o700 ||
    (await realpath(dir)) !== dir
  ) {
    throw new Error('更新缓存目录权限异常')
  }
  // Darwin 的 O_EXLOCK 随描述符关闭自动释放，进程崩溃不会留下死锁。
  const exclusive = 0x20
  const lock = await open(
    join(dir, 'update.lock'),
    constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK | exclusive,
    0o600
  ).catch(() => {
    throw new Error('无法锁定更新缓存，请确认没有其他更新正在运行')
  })
  try {
    const file = await lock.stat()
    if (!file.isFile() || file.nlink !== 1 || file.uid !== process.getuid?.()) {
      throw new Error('更新锁文件无效')
    }
    return await job(dir)
  } finally {
    await lock.close()
  }
}

export async function checkTarget(target: string): Promise<void> {
  if (
    target.startsWith('/Volumes/') ||
    target.includes('/AppTranslocation/') ||
    basename(target) !== APP_NAME ||
    (await realpath(target)) !== target ||
    !(await lstat(target)).isDirectory()
  ) {
    throw new Error('请先将 TraceMemo.app 拖到“应用程序”文件夹，再重新打开并更新')
  }
  try {
    await access(dirname(target), constants.W_OK | constants.X_OK)
  } catch {
    throw new Error('安装目录不可写，请将应用移到当前账户可写的位置')
  }
}

async function codeHash(appPath: string): Promise<string> {
  try {
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath], { timeout: 60000 })
    const { stderr } = await run('/usr/bin/codesign', ['-dvvv', appPath], { timeout: 10000 })
    const hash = /^CDHash=([a-f0-9]{40})$/m.exec(stderr)?.[1]
    if (hash) return hash
  } catch {
    throw new Error('应用代码签名验证失败，已停止安装')
  }
  throw new Error('无法确认应用代码签名')
}

async function prepareHelper(args: string[]): Promise<{
  start: () => Promise<void>
  cancel: () => void
}> {
  const child = spawn(join(args[1], 'Contents/Resources/tm-update'), args, {
    detached: true,
    cwd: '/',
    stdio: 'pipe'
  })
  let error = ''
  child.stderr.on('data', (chunk) => {
    error += chunk.toString().slice(0, 80)
  })
  child.stdin.on('error', () => child.stdin.destroy())
  await new Promise<void>((accept, reject) => {
    const timer = setTimeout(() => child.kill(), 120000)
    const fail = (): void => {
      clearTimeout(timer)
      const code = /^ERROR ([A-Za-z]+)\s*$/.exec(error)?.[1]
      reject(new Error(`更新助手校验失败（${code || 'launch'}），请重新下载安装包`))
    }
    child.once('error', fail)
    child.once('close', fail)
    let output = ''
    child.stdout.on('data', (chunk) => {
      output += chunk
      if (output === 'READY\n') {
        clearTimeout(timer)
        accept()
      }
    })
  })
  const start = (): Promise<void> =>
    new Promise<void>((accept, reject) => {
      if (!child.stdin.writable || child.exitCode !== null || child.signalCode !== null) {
        reject(new Error('更新助手已退出'))
        return
      }
      child.stdin.end('GO\n', (error?: Error) => {
        if (error) reject(new Error('更新助手没有响应'))
        else accept()
      })
    })
  return { start, cancel: () => child.stdin.destroy() }
}

export async function installPackage(
  target: string,
  zip: string,
  build: Build,
  asset: Package,
  cleanup: () => Promise<void> | void,
  exit: () => void
): Promise<void> {
  await checkTarget(target)
  const original = await codeHash(target)
  const work = await mkdtemp(join(dirname(target), WORK_PREFIX))
  const identity = await lstat(work)
  let handedOff = false
  try {
    const candidate = await extractApp(zip, work, (file) => verifyArchive(zip, asset, file))
    if ((await codeHash(candidate)) !== asset.cdhash) {
      throw new Error('应用签名与更新清单不匹配')
    }
    const next = await readBuild(join(candidate, 'Contents/Resources'), asset.version, build.arch)
    if (next.edition !== build.edition || next.publicKey !== build.publicKey) {
      throw new Error('应用发行类型或更新公钥不匹配')
    }
    await checkTarget(target)
    const helper = await prepareHelper([
      String(process.pid),
      target,
      work,
      build.current,
      asset.version,
      asset.cdhash,
      zip,
      asset.sha256,
      String(asset.size),
      original
    ])
    try {
      await cleanup()
      await helper.start()
    } catch (error) {
      helper.cancel()
      throw error
    }
    handedOff = true
    exit()
  } finally {
    if (!handedOff) {
      await removeStaging(work, identity).catch(() => {
        console.error('[mac-update] 无法清理安装暂存目录')
      })
    }
  }
}

export function startupConfirmation(): (phase: 'services' | 'renderer') => void {
  const challenge = process.env.TRACEMEMO_UPDATE_CHALLENGE
  const work = process.env.TRACEMEMO_UPDATE_WORK
  delete process.env.TRACEMEMO_UPDATE_CHALLENGE
  delete process.env.TRACEMEMO_UPDATE_WORK
  const pending = new Set(['services', 'renderer'])
  return (phase) => {
    if (!challenge || !work || !pending.delete(phase) || pending.size) return
    void confirmStartup(challenge, work).catch(() => {
      console.error('[mac-update] 写入启动确认失败')
    })
  }
}

async function confirmStartup(challenge: string, work: string): Promise<void> {
  const target = resolve(process.execPath, '../../..')
  if (
    !app.isPackaged ||
    process.platform !== 'darwin' ||
    !/^[\dA-F]{8}(?:-[\dA-F]{4}){3}-[\dA-F]{12}$/.test(challenge) ||
    dirname(work) !== dirname(target) ||
    !/^\.tracememo-update-[A-Za-z0-9]+$/.test(basename(work)) ||
    (await realpath(work)) !== work
  )
    return
  const dir = await lstat(work)
  if (!dir.isDirectory() || dir.uid !== process.getuid?.() || (dir.mode & 0o777) !== 0o700) return
  await writeFile(join(work, 'healthy'), `${challenge}\n${process.pid}\n${app.getVersion()}\n`, {
    mode: 0o600,
    flag: 'wx'
  })
}
