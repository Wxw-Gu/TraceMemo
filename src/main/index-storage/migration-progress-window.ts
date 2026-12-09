import { BrowserWindow } from 'electron'
import type { IndexStorageMigrationProgress } from '../../shared/index-storage'

/**
 * 索引迁移进度窗。
 *
 * 为什么需要独立一个小窗：迁移必须在索引服务初始化**之前**跑完，那时主窗口
 * 还没创建（`createWindow()` 在服务初始化之后）。如果什么都不显示，用户看到的是
 * 「双击图标，几分钟没反应」—— 和卡死无法区分。
 *
 * 关闭窗口 = 取消迁移（源索引不动）。这是唯一一个不依赖 preload/IPC 的取消通道，
 * 沙箱页面里 `window.close()` 就够用。
 */
export interface MigrationProgressWindow {
  update: (progress: IndexStorageMigrationProgress) => void
  close: () => void
  onCancel: (callback: () => void) => void
  isDestroyed: () => boolean
}

function formatBytes(value: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = Math.max(0, value)
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  return `${size.toFixed(index === 0 ? 0 : 1)} ${units[index]}`
}

const PHASE_TEXT: Record<IndexStorageMigrationProgress['phase'], string> = {
  pending: '准备迁移',
  copying: '正在复制索引数据',
  verifying: '正在校验数据完整性',
  committing: '正在切换索引位置',
  completed: '迁移完成',
  'cleanup-pending': '迁移完成',
  failed: '迁移未完成'
}

function buildHtml(): string {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" />
<style>
  :root { color-scheme: light dark; }
  html, body { margin: 0; height: 100%; font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; }
  body { display: flex; align-items: center; justify-content: center;
         background: #fafafa; color: #1f2328; }
  @media (prefers-color-scheme: dark) { body { background: #1b1b1d; color: #f2f2f2; } }
  .card { width: 360px; padding: 22px 24px; }
  h1 { font-size: 15px; font-weight: 600; margin: 0 0 6px; }
  p { font-size: 12px; line-height: 1.6; margin: 0 0 14px; opacity: .72; }
  .bar { height: 6px; border-radius: 999px; background: rgba(127,127,127,.22); overflow: hidden; }
  .bar > i { display: block; height: 100%; width: 0%; border-radius: 999px;
             background: #2f6feb; transition: width .18s ease; }
  .meta { display: flex; justify-content: space-between; font-size: 11px; margin-top: 8px; opacity: .62;
          font-variant-numeric: tabular-nums; }
  button { margin-top: 16px; font-size: 12px; padding: 6px 12px; border-radius: 8px; cursor: pointer;
           border: 1px solid rgba(127,127,127,.35); background: transparent; color: inherit; }
  button:hover { border-color: rgba(127,127,127,.6); }
  .err { color: #d1242f; }
</style></head>
<body>
  <div class="card">
    <h1 id="title">正在迁移本地索引</h1>
    <p id="desc">索引会完整复制到新位置并校验后再切换，原索引在新位置验证通过前不会被删除。</p>
    <div class="bar"><i id="fill"></i></div>
    <div class="meta"><span id="bytes">0 B</span><span id="percent">0%</span></div>
    <button id="cancel">取消并关闭</button>
  </div>
  <script>
    window.__tmUpdate = function (payload) {
      var title = document.getElementById('title');
      var desc = document.getElementById('desc');
      var fill = document.getElementById('fill');
      var bytes = document.getElementById('bytes');
      var percent = document.getElementById('percent');
      var total = payload.totalBytes || 0;
      var copied = payload.copiedBytes || 0;
      var ratio = total > 0 ? Math.min(1, copied / total) : (payload.phase === 'failed' ? 0 : 1);
      title.textContent = payload.title || '';
      title.className = payload.error ? 'err' : '';
      if (payload.error) desc.textContent = payload.error;
      fill.style.width = (ratio * 100).toFixed(1) + '%';
      bytes.textContent = payload.bytesText || '';
      percent.textContent = (ratio * 100).toFixed(0) + '%';
    };
    document.getElementById('cancel').addEventListener('click', function () { window.close(); });
  </script>
</body></html>`
}

export function createMigrationProgressWindow(): MigrationProgressWindow {
  const window = new BrowserWindow({
    width: 420,
    height: 240,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    center: true,
    show: true,
    title: 'TraceMemo 索引迁移',
    backgroundColor: '#fafafa',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      devTools: false
    }
  })
  window.setMenuBarVisibility(false)
  void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildHtml())}`)

  let cancelCallback: (() => void) | null = null
  let closing = false
  window.on('closed', () => {
    closing = true
    cancelCallback?.()
  })

  return {
    update(progress) {
      if (closing || window.isDestroyed()) return
      const payload = {
        title: PHASE_TEXT[progress.phase] ?? '正在迁移本地索引',
        copiedBytes: progress.copiedBytes,
        totalBytes: progress.totalBytes,
        bytesText:
          progress.phase === 'copying'
            ? `${formatBytes(progress.copiedBytes)} / ${formatBytes(progress.totalBytes)}`
            : `${formatBytes(progress.copiedBytes)}`,
        error: progress.error
      }
      window.webContents
        .executeJavaScript(`window.__tmUpdate(${JSON.stringify(payload)})`)
        .catch(() => undefined)
    },
    close() {
      closing = true
      cancelCallback = null
      if (!window.isDestroyed()) window.destroy()
    },
    onCancel(callback) {
      cancelCallback = callback
    },
    isDestroyed() {
      return window.isDestroyed()
    }
  }
}
