import { app, dialog } from 'electron'
import { join, resolve } from 'node:path'
import { checkTarget, installPackage, withCache } from './installation'
import { findUpdate, readBuild, verifyManifest, type Build, type Offer } from './manifest'
import { downloadZip } from './transport'

export interface MacBackend {
  check: (version: string) => Promise<Offer | undefined>
  download: (signal: AbortSignal, progress: Parameters<typeof downloadZip>[4]) => Promise<void>
  install: (cleanup: () => Promise<void> | void) => Promise<void>
}

export class MacUpdater implements MacBackend {
  private active?: { build: Build; offer: Offer }
  private target = resolve(process.execPath, '../../..')

  async check(version: string): Promise<Offer | undefined> {
    this.active = undefined
    const build = await readBuild(process.resourcesPath, version, process.arch)
    const offer = await findUpdate(build)
    if (offer?.download) this.active = { build, offer }
    return offer
  }

  private package(): { build: Build; asset: ReturnType<typeof verifyManifest>; url: string } {
    const active = this.active
    if (!active?.offer.download) throw new Error('请先检查更新')
    const { build, offer } = active
    const { envelope, url } = active.offer.download
    const asset = verifyManifest(envelope, build, offer.version)
    return { build, asset, url }
  }

  async download(signal: AbortSignal, progress: Parameters<typeof downloadZip>[4]): Promise<void> {
    const { asset, url } = this.package()
    await checkTarget(this.target)
    await withCache(app.getPath('userData'), (dir) =>
      downloadZip(url, join(dir, asset.sha256 + '.zip'), asset, signal, progress)
    )
  }

  async install(cleanup: () => Promise<void> | void): Promise<void> {
    const { build, asset } = this.package()
    let shuttingDown = false
    try {
      await withCache(app.getPath('userData'), (dir) =>
        installPackage(
          this.target,
          join(dir, asset.sha256 + '.zip'),
          build,
          asset,
          () => {
            shuttingDown = true
            return cleanup()
          },
          () => app.exit(0)
        )
      )
    } catch (error) {
      if (shuttingDown) {
        console.error('[mac-update] 退出交接未完成，已停止安装')
        dialog.showErrorBox('更新已停止', '部分服务已关闭。请重新打开 TraceMemo 后再试。')
        app.quit()
      }
      throw error
    }
  }
}
