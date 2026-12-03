# 扩展中心架构

## 目标

将二次开发能力以稳定、可演进的 SDK 暴露给扩展，同时复用 TraceMemo 主程序既有的消息监听、媒体解密、语音转写、系统 OCR、视觉模型、HTML 离线渲染与发送网关，不维护第二套平行实现。

## 分层

```text
TraceMemo Core（Electron 主进程 / 渲染层）
        │
ExtensionManager ─── ExtensionRegistry（启用状态 / 授权集合）
        │             ExtensionInstaller（目录 / ZIP 安装，原子替换）
        │             ExtensionNavigationStore（固定到一级菜单的状态与排序）
        │             ExtensionNotificationStore（通知持久化、去重与未读汇总）
        │             ExtensionLogStore / ExtensionActionRegistry / ExtensionEventBus
        │
   ExtensionHost（每个扩展一个独立 Node 子进程）
        │  require(background/index.js)，注入 tm
        │
   tm.*  ── 白名单 RPC（主进程独立权限校验）──▶ 宿主能力
                            ├─ storage / secrets  → extensions-data/<id> / safeStorage
                            ├─ messages.query     → chat-service（游标分页 + 统一 messageRef）
                            ├─ media.*            → ExtensionMediaGateway
                            │                        ├─ ImageDecryptService / VoiceService / VideoAssetService
                            │                        ├─ SystemOcrService + imageTextIndexService 缓存
                            │                        ├─ VoiceTranscriptionGateway
                            │                        └─ ImageInsightService / AIProviderService
                            ├─ render.htmlToImage → HtmlRenderService（与官方群聊日报共用）
                            ├─ notifications      → ExtensionNotificationStore → 一级导航角标 & 通知中心
                            ├─ wechat.send        → ExtensionSendGateway → WechatActionGateway
                            ├─ ai.chat / vision   → AIProviderService
                            └─ capabilities       → 只读快照
```

## 目录与宿主状态

```text
<userData>/
  extensions/<id>/                扩展代码（manifest.json / ui / background）
  extensions-data/<id>/           扩展私有数据
    storage.json                  JSON 键值存储
    media-cache/{images,voices,videos}/  按需解密的媒体副本缓存
    rendered/                     tm.render.htmlToImage 生成的 PNG 长图
  extensions-state/               宿主管理状态
    registry.json                 启用状态与已授予权限
    pinned-navigation.json        用户固定到一级导航的扩展顺序
    notifications.json            扩展通知中心持久化记录
    logs/<id>.jsonl               运行日志
  extensions-staging/             安装临时目录
```

## 统一 messageRef 与按需媒体流水线

- 实时事件 `ExtensionMessageEvent` 与历史查询 `ExtensionQueriedMessage` 输出同一套 `tmref1_*` 编码的 `messageRef`，内含 `accountId / conversationId / messageId / localId? / timestamp?`。
- 扩展通过 `messageRef` 按需请求媒体与派生解析；`ExtensionMediaGateway` 强制校验当前账号一致、权限充足、并发与超时上限，并将文件副本隔离写入该扩展自己的 `extensions-data/<id>/media-cache/`。
- 本地 OCR、语音转写与图片视觉理解优先复用主程序已有缓存，避免重复解密或重复调用模型。

## 通用 HTML 渲染服务

- `src/main/services/html-render-service.ts` 统一承接官方群聊日报截图（`group-report-service.ts`）与扩展 `tm.render.htmlToImage`。
- 每次渲染创建独立隐藏 `BrowserWindow` 与临时 `Session` 分区，限制网络请求仅放行目标 HTML 文件，校验静态 HTML 与输出尺寸/体积/并发/超时，并在 `finally` 中保证销毁窗口并删除临时文件。

## 动态一级导航与通知聚合

- 扩展可在 `manifest.json` 声明 `contributions.navigation`（安全内置图标 + 标签 + 默认页）；用户在扩展详情页主动选择「固定到一级菜单 / 取消固定 / 上移 / 下移」。
- 固定入口渲染在左侧一级导航「设置」上方，点击直接复用同一个 `ExtensionPageHost` 打开扩展页面，不新建第二套页面容器。
- 已固定扩展的未读通知显示在对应固定入口角标；未固定扩展的未读通知聚合到「扩展」导航的蓝色数字角标，与红色 `!` 发送能力异常提示严格区分。
- 卸载扩展时宿主自动清理其固定导航项与全部通知记录。
