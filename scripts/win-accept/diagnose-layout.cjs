/**
 * 布局溢出诊断：加载一个 HTML，报告 scrollWidth 与实际超宽元素。
 *
 * 用法：electron scripts/win-accept/diagnose-layout.cjs <htmlPath> [width]
 * 输出：artifacts/win-accept/layout/<name>.json
 */
const path = require('node:path')
const fs = require('node:fs')
const { app } = require('electron')

const scale = Number(process.env.TM_DPI_SCALE || '1')
app.commandLine.appendSwitch('force-device-scale-factor', String(scale))
app.disableHardwareAcceleration()

// Electron 会把自身的命令行开关留在 argv 里，位置不可靠，统一用环境变量传参。
const htmlPath = process.env.TM_HTML
const width = Number(process.env.TM_WIDTH || 430)
const outDir = path.join(__dirname, '../../artifacts/win-accept/layout')

async function main() {
  const { BrowserWindow } = require('electron')
  fs.mkdirSync(outDir, { recursive: true })
  const win = new BrowserWindow({
    show: false,
    width,
    height: 800,
    frame: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  await win.loadFile(htmlPath)
  await win.webContents.executeJavaScript('document.fonts ? document.fonts.ready : Promise.resolve()')

  const metrics = await win.webContents.executeJavaScript(`(() => {
    const vw = ${width}
    const overflowing = []
    for (const el of document.querySelectorAll('*')) {
      const r = el.getBoundingClientRect()
      // 记录所有超出视口的元素；父子会重复命中，取前 40 条足够定位
      if (r.right > vw + 0.5 || r.left < -0.5) {
        const cls = typeof el.className === 'string' ? el.className : ''
        overflowing.push({
          tag: el.tagName.toLowerCase(),
          cls: cls.slice(0, 60),
          left: Math.round(r.left * 100) / 100,
          right: Math.round(r.right * 100) / 100,
          width: Math.round(r.width * 100) / 100,
          text: (el.textContent || '').trim().slice(0, 60)
        })
      }
    }
    return {
      viewport: vw,
      scrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body ? document.body.scrollWidth : 0,
      scrollHeight: document.documentElement.scrollHeight,
      elementCount: document.querySelectorAll('*').length,
      overflowing: overflowing.slice(0, 40)
    }
  })()`)

  const out = {
    htmlPath,
    scale,
    scaleFactor: require('electron').screen.getPrimaryDisplay().scaleFactor,
    metrics
  }
  const name = path.basename(htmlPath, '.html')
  fs.writeFileSync(path.join(outDir, `${name}@${Math.round(scale * 100)}.json`), JSON.stringify(out, null, 2))
  win.destroy()
}

app.whenReady().then(async () => {
  try {
    await main()
  } catch (error) {
    fs.mkdirSync(outDir, { recursive: true })
    fs.writeFileSync(
      path.join(outDir, `error@${Math.round(scale * 100)}.json`),
      JSON.stringify({ htmlPath, error: String(error && error.stack ? error.stack : error) }, null, 2)
    )
  } finally {
    app.quit()
  }
})
