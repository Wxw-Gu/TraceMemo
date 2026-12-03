import fs from 'fs-extra'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isSafeRelativeEntryPath } from '../../src/shared/extensions/manifest'
import {
  buildExtensionPrivateMediaPreviewUrl,
  resolveExtensionProtocolFile,
  type ExtensionProtocolDependencies
} from '../../src/main/extensions/extension-protocol'
import { createExtensionPaths, isPathInside } from '../../src/main/extensions/extension-paths'

/**
 * Windows 平台路径语义：盘符、大小写、反斜杠、中文、NTFS Junction/符号链接越界。
 *
 * 必须走真实文件系统：这些行为由 Windows 内核决定，mock 掉就测不到。
 */

const tempDirs: string[] = []

function makeTempDir(prefix = 'tm-win-compat-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    // junction 先解除，否则 rm 会顺着链接删到外部目录
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) fs.unlinkSync(path.join(dir, entry.name))
      }
    } catch {
      // 目录可能已被删除
    }
    fs.removeSync(dir)
  }
})

describe('isPathInside — Windows 路径语义', () => {
  const root = 'C:\\Users\\测试 用户\\AppData\\Roaming\\tracememo\\extensions-data\\demo.ext'

  it('接受同盘同目录', () => {
    expect(isPathInside(root, path.join(root, 'media-cache', 'a.png'))).toBe(true)
  })

  it.skipIf(process.platform !== 'win32')('盘符大小写与目录大小写不同仍算内部', () => {
    const upper = root.replace('C:', 'c:').toUpperCase()
    expect(isPathInside(upper, path.join(root, 'media-cache', 'a.png'))).toBe(true)
  })

  it.skipIf(process.platform !== 'win32')('混用正反斜杠仍算内部', () => {
    expect(
      isPathInside(
        root,
        'C:/Users/测试 用户/AppData/Roaming/tracememo/extensions-data/demo.ext/x.png'
      )
    ).toBe(true)
  })

  it.skipIf(process.platform !== 'win32')('尾部斜杠不影响判定', () => {
    expect(isPathInside(`${root}\\`, path.join(root, 'a.png'))).toBe(true)
  })

  it('跨盘符一律判外部', () => {
    expect(isPathInside(root, 'D:\\Users\\测试 用户\\a.png')).toBe(false)
  })

  it('前缀相同但同级目录判外部', () => {
    expect(isPathInside(root, `${root}-evil\\a.png`)).toBe(false)
  })

  it('上跳两级判外部', () => {
    expect(isPathInside(root, path.join(root, '..', '..', 'secret.txt'))).toBe(false)
  })

  it('盘符相对路径（C:foo）按解析结果判定', () => {
    // path.resolve('C:foo') 依赖进程当前盘符工作目录，这里只断言不抛异常且结果为布尔
    expect(typeof isPathInside(root, 'C:foo')).toBe('boolean')
  })
})

describe('isSafeRelativeEntryPath — 文件名白名单', () => {
  it('ASCII 常规名放行', () => {
    expect(isSafeRelativeEntryPath('ui/index.html')).toBe(true)
    expect(isSafeRelativeEntryPath('media-cache/ab12/images/x_1.png')).toBe(true)
  })

  it('中文目录与中文文件名放行（Windows 中文用户默认场景）', () => {
    expect(isSafeRelativeEntryPath('图片/示例.png')).toBe(true)
    expect(isSafeRelativeEntryPath('ui/日报模板.html')).toBe(true)
  })

  it('拒绝父目录跳转', () => {
    expect(isSafeRelativeEntryPath('../secret.txt')).toBe(false)
    expect(isSafeRelativeEntryPath('a/../../b.txt')).toBe(false)
  })

  it('拒绝绝对路径与盘符', () => {
    expect(isSafeRelativeEntryPath('C:/Windows/win.ini')).toBe(false)
    expect(isSafeRelativeEntryPath('\\\\server\\share\\a.png')).toBe(false)
  })

  it('拒绝控制字符与双向覆盖字符（RTL override 伪装扩展名）', () => {
    expect(isSafeRelativeEntryPath('a\u0000b.png')).toBe(false)
    expect(isSafeRelativeEntryPath('图片\u202Egnp.exe')).toBe(false)
    expect(isSafeRelativeEntryPath('a\u200Bb.png')).toBe(false)
  })

  it('拒绝 Windows 保留名', () => {
    expect(isSafeRelativeEntryPath('con.txt')).toBe(false)
    expect(isSafeRelativeEntryPath('nul')).toBe(false)
  })
})

describe('扩展私有媒体 previewUrl — Windows 真实文件系统', () => {
  function makeDeps(userData: string): ExtensionProtocolDependencies {
    const paths = createExtensionPaths(userData)
    return {
      paths,
      resolveRoot: (id) => (id === 'demo.ext' ? path.join(paths.extensionsDir, id) : null)
    }
  }

  it('中文文件名生成可用 previewUrl 并可通过协议读回', async () => {
    const userData = makeTempDir()
    const deps = makeDeps(userData)
    const dataRoot = deps.paths.extensionDataDir('demo.ext')
    const filePath = path.join(dataRoot, 'media-cache', 'acct01', 'images', '报表截图.png')
    fs.ensureDirSync(path.dirname(filePath))
    fs.writeFileSync(filePath, Buffer.from('89504e470d0a1a0a', 'hex'))

    const url = buildExtensionPrivateMediaPreviewUrl('demo.ext', dataRoot, filePath)
    expect(url).toBeTruthy()
    if (!url) return

    const resolved = await resolveExtensionProtocolFile(url, deps)
    expect(resolved).not.toBeNull()
    expect(resolved?.realFile.toLowerCase()).toBe(fs.realpathSync(filePath).toLowerCase())
  })

  it('NTFS Junction 指向数据目录之外时拒绝解析', async () => {
    const userData = makeTempDir()
    const deps = makeDeps(userData)
    const dataRoot = deps.paths.extensionDataDir('demo.ext')
    const outside = makeTempDir('tm-win-outside-')
    fs.writeFileSync(path.join(outside, 'leak.png'), Buffer.from('89504e470d0a1a0a', 'hex'))

    // junction 不需要管理员权限，是 Windows 上最常见的目录重定向方式
    const linkPath = path.join(dataRoot, 'media-cache')
    fs.ensureDirSync(dataRoot)
    fs.symlinkSync(outside, linkPath, 'junction')

    const url = 'tm-extension://demo.ext/_data/media-cache/leak.png'
    const resolved = await resolveExtensionProtocolFile(url, deps)
    expect(resolved).toBeNull()
  })

  it('Junction 指向另一扩展的数据目录时拒绝解析（跨扩展隔离）', async () => {
    const userData = makeTempDir()
    const deps = makeDeps(userData)
    const victimRoot = deps.paths.extensionDataDir('victim.ext')
    fs.ensureDirSync(path.join(victimRoot, 'media-cache'))
    fs.writeFileSync(
      path.join(victimRoot, 'media-cache', 'secret.png'),
      Buffer.from('89504e470d0a1a0a', 'hex')
    )

    const attackerRoot = deps.paths.extensionDataDir('demo.ext')
    fs.ensureDirSync(attackerRoot)
    fs.symlinkSync(
      path.join(victimRoot, 'media-cache'),
      path.join(attackerRoot, 'media-cache'),
      'junction'
    )

    const resolved = await resolveExtensionProtocolFile(
      'tm-extension://demo.ext/_data/media-cache/secret.png',
      deps
    )
    expect(resolved).toBeNull()
  })

  it('符号链接文件本身拒绝解析', async () => {
    const userData = makeTempDir()
    const deps = makeDeps(userData)
    const dataRoot = deps.paths.extensionDataDir('demo.ext')
    const cacheDir = path.join(dataRoot, 'media-cache', 'acct01', 'images')
    fs.ensureDirSync(cacheDir)
    const outside = makeTempDir('tm-win-target-')
    const target = path.join(outside, 'real.png')
    fs.writeFileSync(target, Buffer.from('89504e470d0a1a0a', 'hex'))
    fs.symlinkSync(target, path.join(cacheDir, 'link.png'), 'file')

    const resolved = await resolveExtensionProtocolFile(
      'tm-extension://demo.ext/_data/media-cache/acct01/images/link.png',
      deps
    )
    expect(resolved).toBeNull()
  })

  it('大小写变体的目录段不被当作合法私有目录', async () => {
    const userData = makeTempDir()
    const deps = makeDeps(userData)
    const resolved = await resolveExtensionProtocolFile(
      'tm-extension://demo.ext/_data/MEDIA-CACHE/acct01/images/x.png',
      deps
    )
    expect(resolved).toBeNull()
  })

  it('跨盘符数据根不会被误判为内部', () => {
    const userData = makeTempDir()
    const paths = createExtensionPaths(userData)
    const dataRoot = paths.extensionDataDir('demo.ext')
    const url = buildExtensionPrivateMediaPreviewUrl(
      'demo.ext',
      dataRoot,
      path.join('D:\\完全不同的盘', 'x.png')
    )
    expect(url).toBeUndefined()
  })
})
