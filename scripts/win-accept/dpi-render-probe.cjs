/**
 * Windows DPI 渲染实测探针（Electron 主进程）。
 *
 * 用法：
 *   electron scripts/win-accept/dpi-render-probe.cjs
 *
 * 环境变量：
 *   TM_DPI_SCALE   1 | 1.25 | 1.5   强制进程级缩放（等价系统 100%/125%/150%，不改系统设置）
 *   TM_OUT_DIR     PNG 输出目录
 *   TM_FIXTURES    fixtures 目录（含 daily-report.html / long-image.html / i18n.html）
 *
 * 输出：控制台一行 PROBE_RESULT JSON + 同目录 report@<scale>.json
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { app, screen } = require('electron')

const scale = Number(process.env.TM_DPI_SCALE || '1')
const outDir = process.env.TM_OUT_DIR || path.join(__dirname, '../../artifacts/win-accept/dpi')
const fixtures = process.env.TM_FIXTURES || path.join(__dirname, 'fixtures')

// 必须在 app ready 之前设置；--force-device-scale-factor 让 Chromium 按给定倍数出物理像素，
// 等价于系统显示缩放 125%/150%，但不动用户桌面设置。
app.commandLine.appendSwitch('force-device-scale-factor', String(scale))
app.commandLine.appendSwitch('high-dpi-support', '1')
app.disableHardwareAcceleration() // 无头/远程会话下规避 GPU 差异，保证多次运行可比

const { HtmlRenderService } = require('./.build/html-render.cjs')

const CASES = [
  { name: 'daily-report', width: 430 },
  { name: 'long-image', width: 430 },
  { name: 'long-image-default', width: 430, htmlName: 'long-image', maxHeight: undefined },
  { name: 'long-image-clamped', width: 430, htmlName: 'long-image', maxHeight: 8000 },
  { name: 'i18n', width: 430 }
]

// TM_CASES 逗号分隔，用于单独复跑某个用例
const only = (process.env.TM_CASES || '').split(',').map((item) => item.trim()).filter(Boolean)
const activeCases = only.length ? CASES.filter((item) => only.includes(item.name)) : CASES

async function main() {
  fs.mkdirSync(outDir, { recursive: true })
  const service = new HtmlRenderService({ tempDir: path.join(outDir, '.tmp') })
  const results = []

  for (const item of activeCases) {
    const htmlPath = path.join(fixtures, `${item.htmlName || item.name}.html`)
    if (!fs.existsSync(htmlPath)) {
      results.push({ name: item.name, error: 'fixture-missing', htmlPath })
      continue
    }
    const pngPath = path.join(outDir, `${item.name}@${Math.round(scale * 100)}.png`)
    const started = Date.now()
    try {
      const rendered = await service.renderFileToPng({
        htmlPath,
        pngPath,
        width: item.width,
        // long-image-default 用例故意不传 maxHeight，验证默认上限是否静默截断
        ...(item.maxHeight === undefined && item.name === 'long-image-default'
          ? {}
          : { maxHeight: item.maxHeight ?? 25000 }),
        backgroundColor: '#f3f5f7',
        timeoutMs: 60000
      })
      results.push({
        name: item.name,
        ok: true,
        logicalWidth: rendered.width,
        logicalHeight: rendered.height,
        contentHeight: rendered.contentHeight,
        truncated: rendered.truncated,
        pixelWidth: rendered.pixelWidth,
        pixelHeight: rendered.pixelHeight,
        deviceScaleFactor: rendered.deviceScaleFactor,
        bytes: rendered.bytes,
        ms: Date.now() - started,
        pngPath
      })
    } catch (error) {
      results.push({
        name: item.name,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        ms: Date.now() - started
      })
    }
  }

  const report = {
    platform: process.platform,
    osRelease: os.release(),
    requestedScale: scale,
    // 进程内实际缩放，用来确认 --force-device-scale-factor 真的生效
    runtimeScaleFactor: screen.getPrimaryDisplay().scaleFactor,
    capturedAt: new Date().toISOString(),
    results
  }
  const outFile = path.join(outDir, `report@${Math.round(scale * 100)}.json`)
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2), 'utf8')
  process.stdout.write(`PROBE_RESULT ${JSON.stringify(report)}\n`)
}

app.whenReady().then(() => {
  main()
    .catch((error) => {
      process.stderr.write(`PROBE_FATAL ${error && error.stack ? error.stack : error}\n`)
      process.exitCode = 1
    })
    .finally(() => {
      // 探针只渲染，不留窗口、不留后台进程
      app.quit()
    })
})
