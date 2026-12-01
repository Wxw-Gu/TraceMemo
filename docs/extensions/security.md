# 扩展安全模型

## 信任分级与进程边界

| 类型 | 说明 | 支持状态 |
| --- | --- | --- |
| 声明式 UI 扩展 | 仅页面，经 `postMessage` 白名单访问存储与能力查询 | 支持 |
| 受信任本地代码扩展 | 后台为独立 Node 子进程（`ELECTRON_RUN_AS_NODE`），具备当前系统用户的 Node 权限 | 支持（安装即视为受信任本地代码） |

**明确边界：独立 Node 子进程属于受信任本地代码，不构成强安全沙箱。** 我们不夸大进程隔离的安全性——子进程未受操作系统级 sandbox（如 seatbelt / AppContainer）约束。宿主边界保护的是 **TraceMemo 内部敏感资产与受控网关**：

- 扩展无法获取微信数据库句柄、数据库解密密钥、图片 AES/XOR 密钥、AI/TTS API Key 明文或原生发送 Runtime 句柄；
- 扩展不能 `require` 主进程模块，也不能伪造宿主可信字段（`origin` / `purpose` / `triggerType` / 幂等键）；
- 扩展的后台代码崩溃、死循环或挂死不会拖垮主进程（具备启动超时、调用超时、退避重启与连续崩溃熔断）。

## 主进程独立权限校验

子进程 SDK 侧的 `requirePermission` 仅用于提前给出可读错误提示；**所有 RPC 方法在主进程 `ExtensionHost`、`ExtensionManager`、`ExtensionMediaGateway` 与 `ExtensionSendGateway` 均独立校验权限、启用状态与暂停状态**，绝不信任子进程上报的数据。

## 媒体 Gateway 安全与隔离

- **账号身份与签名防伪造**：实时事件与历史查询签发的 `messageRef` 均由主进程附加运行期 HMAC-SHA256 签名与账号世代标识；未签名伪造、篡改、跨账号（`ACCOUNT_MISMATCH`）或账号切换前的旧引用一律拒绝；若扩展声明了 `subscriptions.conversationIds`，查询与媒体读取同样强制校验会话范围（`PERMISSION_DENIED`）。
- **跨扩展与跨账号缓存隔离**：图片、语音、视频副本严格落盘到 `<extensions-data>/<extensionId>/media-cache/<accountHash>/`，写入前经 `isPathInside` 与 `realpath` 双重校验，绝不返回微信原始目录或数据库路径。
- **错误脱敏**：底层异常中的本地绝对路径与密钥键名在返回扩展前自动脱敏。
- **资源保护**：全局并发上限、单扩展并发上限、单次批量项数上限（≤ 20）及单项超时（`ACTION_TIMEOUT`）防止扩展拖垮本地 OCR、语音转写队列或主进程 I/O。

## 离线 HTML 渲染安全

- 扩展调用 `tm.render.htmlToImage` 仅允许静态 HTML/CSS：入口即拒绝 `<script>`、`<iframe>`、`<object>`、`<embed>`、`<meta http-equiv="refresh">`、内联事件（`on*=`）、`javascript:` 协议及任何 `http(s)/ws/ftp/file` 外链。
- 渲染窗口强制 `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、独立随机 `partition`、`will-navigate` 拦截、弹窗拒绝、严格响应头 CSP（`default-src 'none'; script-src 'none'; img-src data:; style-src 'unsafe-inline'`）与 `webRequest.onBeforeRequest` 单文件白名单。
- 强制限制 HTML 体积、输出宽高、PNG 体积、渲染并发数与执行超时；无论成功或失败都在 `finally` 中销毁窗口、注销过滤器并删除临时 HTML 文件。
- 输出文件名经 `isSafeRelativeEntryPath`、`isPathInside` 与 `realpath` 校验，杜绝 `../` 路径穿越与符号链接逃逸。

## 发送与授权安全

- 所有扩展发送（文本、图片、视频、语音）均经 `ExtensionSendGateway` → `WechatActionGateway` → `WechatSendGateway`，不可绕过 Pro entitlement、频率限制、会话范围与 Action Audit。
- 真实微信测试默认禁止自动发送；官方模板（如「AI 晨报」）默认关闭自动发送微信开关，仅在用户人工确认并显式开启或点击测试发送时才调用发送链路。

## 页面、导航与通知安全

- 扩展页面运行在 `tm-extension://<id>/<path>` 自定义协议与 `sandbox="allow-scripts"` iframe 中，固定到一级导航后仍复用同一个 `ExtensionPageHost`，不暴露 `window.api` 或 Node。
- 扩展私有媒体预览仅开放 `tm-extension://<id>/_data/{rendered,media-cache}/` 白名单媒体扩展名（图片/音频/视频），禁止访问 `storage.json`、其他目录、符号链接与脚本/HTML 类型，不向扩展页面开放本地文件系统。
- `contributions.navigation.icon` 仅允许预定义安全图标枚举，不加载扩展提供的原始 SVG 到主进程/主界面 DOM。
- 停用扩展拒绝写入新通知；单扩展通知受滑动窗口限频保护防刷屏；卸载扩展自动清理固定导航项与通知持久化状态。
