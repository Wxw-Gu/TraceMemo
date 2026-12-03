/**
 * 恶意 HTML 拦截验证（真实 Electron 加载）。
 *
 * 两条链路都要测：
 *   1) renderFileToPng —— 文件级渲染，靠 createDocumentIsolationHandler 拦网络与本地文件
 *   2) renderExtensionHtmlToPng —— 扩展链路，靠 assertSafeStaticHtml 在进窗口前拒绝
 *
 * 用法：electron scripts/win-accept/malicious-probe.cjs
 * 输出：artifacts/win-accept/malicious/report.json
 */
const path = require('node:path')
const fs = require('node:fs')
const { app } = require('electron')

app.disableHardwareAcceleration()
const { HtmlRenderService } = require('./.build/html-render.cjs')

const outDir = path.join(__dirname, '../../artifacts/win-accept/malicious')
const fixtures = path.join(__dirname, 'fixtures')

async function main() {
  fs.mkdirSync(outDir, { recursive: true })
  const service = new HtmlRenderService({ tempDir: path.join(outDir, '.tmp') })
  const result = {}

  // 1) 文件级渲染：恶意资源必须全部被拦，页面本身仍能渲染
  const blocked = []
  try {
    const rendered = await service.renderFileToPng({
      htmlPath: path.join(fixtures, 'malicious.html'),
      pngPath: path.join(outDir, 'malicious.png'),
      width: 430,
      maxHeight: 2000,
      timeoutMs: 30000,
      onBlockedRequest: (details, reason) => blocked.push({ url: details.url, reason })
    })
    result.fileRender = { ok: true, width: rendered.width, height: rendered.height, blocked }
  } catch (error) {
    result.fileRender = { ok: false, error: String(error && error.message ? error.message : error), blocked }
  }

  // 2) 扩展链路：静态校验必须在建窗口前就拒绝
  const cases = {
    scriptTag: '<div>hi</div><script>1</script>',
    externalImg: '<img src="https://example.com/x.png">',
    localFileImg: '<img src="file:///C:/Windows/win.ini">',
    inlineEvent: '<div onclick="alert(1)">x</div>',
    metaRefresh: '<meta http-equiv="refresh" content="0;url=https://example.com">',
    protocolRelative: '<img src="//evil.example/x.png">',
    cssImport: '<div class="a">x</div>',
    backgroundUrl: '<div>ok</div>'
  }
  const cssCase = {
    cssImport: '@import url("https://example.com/a.css");',
    backgroundUrl: '.a{background:url(file:///C:/Windows/win.ini)}'
  }

  const rejection = {}
  for (const [name, html] of Object.entries(cases)) {
    try {
      await service.renderExtensionHtmlToPng({
        html,
        css: cssCase[name],
        extensionDataRoot: path.join(outDir, 'extdata'),
        extensionId: 'demo.ext'
      })
      rejection[name] = 'ALLOWED'
    } catch (error) {
      rejection[name] = `${error && error.code ? error.code : 'ERR'}:${error && error.message ? error.message : error}`
    }
  }
  result.staticValidation = rejection

  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(result, null, 2))
  process.stdout.write(`MALICIOUS_RESULT ${JSON.stringify(result)}\n`)
}

app.whenReady().then(async () => {
  try {
    await main()
  } catch (error) {
    fs.mkdirSync(outDir, { recursive: true })
    fs.writeFileSync(
      path.join(outDir, 'fatal.json'),
      JSON.stringify({ error: String(error && error.stack ? error.stack : error) }, null, 2)
    )
  } finally {
    app.quit()
  }
})
