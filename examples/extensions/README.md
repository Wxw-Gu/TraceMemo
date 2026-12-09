# 扩展示例

六个可直接安装的官方模板示例，覆盖扩展中心从安装、媒体解析、离线渲染、通知中心到受控发送的完整链路；另有一个对接外部系统的示例（`tradevisual-sync/`，不在官方模板列表里，用「安装目录」安装）。

| 目录 | 用途 | 申请权限 |
| --- | --- | --- |
| `keyword-bot/` | 消息事件、关键词匹配、Gateway 发送、自动化动作 | `messages.subscribe`、`contacts.list`、`wechat.send.text`、`storage`、`automation.action` |
| `group-chat-bot/` | 多套群聊人格、单群长期与短期记忆、按需解析图片与语音、随机回复文字或语音 | `messages.subscribe`、`messages.query`、`media.ocr`、`media.transcribe`、`ai.vision`、`contacts.list`、`wechat.send.text`、`wechat.send.voice`、`ai.chat`、`notifications.create`、`storage` |
| `morning-digest/` | 自定义 AI 晨报：多任务多群、时间范围、cursor 分页读全时段、多模态处理、分块 AI 总结、三套模板长图渲染、历史与运行记录、确认后发送 | `messages.query`、`media.read`、`media.ocr`、`media.transcribe`、`ai.chat`、`ai.vision`、`render.html`、`notifications.create`、`contacts.list`、`wechat.send.image`、`automation.action`、`storage` |
| `smart-monitor/` | 重要消息监控：指定群聊 + 关键词 / AI / 混合识别 + 图片 OCR 与语音转写，只读收件箱与应用内通知，不发送任何消息 | `messages.subscribe`、`messages.query`、`media.read`、`media.ocr`、`media.transcribe`、`ai.chat`、`ai.vision`、`notifications.create`、`contacts.list`、`storage` |
| `video-api-bot/` | 趣味视频机器人：群内 @我 发送分类指令 → 调视频服务取回 → 回发原群；分类与触发词可配、需自填接口地址模板、未审核分类进待确认队列、限流与缓存清理、三 Tab 配置页 | `messages.subscribe`、`contacts.list`、`wechat.send.video`、`notifications.create`、`storage` |
| `douyin-sender/` | @我 发抖音链接 → 解析 → 下载 → 发回视频；配置页可测试发送 | `messages.subscribe`、`contacts.list`、`wechat.send.video`、`wechat.send.text`、`storage` |
| `tradevisual-sync/` | 对接 trade-visual：选定群聊按断点增量推送到入库接口；私聊盯盘指令转发到盯盘收件接口。只读消息，不发送微信 | `messages.subscribe`、`messages.query`、`contacts.list`、`media.ocr`、`media.transcribe`、`storage`、`secrets` |

## 安装

TraceMemo → 左侧「扩展」→「官方模板」一键安装，或点「安装目录」选择对应目录。

安装后扩展默认**未启用**：

- `keyword-bot` 的 `enabled` 为 `false`，需要在配置页手动打开才会回复；
- `group-chat-bot` 需要本机已配置 AI Provider（需要语音回复时在「设置 → 文字转语音」配置音色），并在配置页勾选生效群聊；
- `douyin-sender` 依赖本机的 `python3`、Chrome 和抖音解析脚本，安装前先看它自己的 README；
- `morning-digest` 需要本机已配置 AI Provider，生成后只写入历史与通知，任何微信发送都需要在确认弹窗里二次确认；
- `smart-monitor` 安装后默认规则未选择任何群聊，先在「监控规则」里为规则选择群聊才会开始监控；AI 模式需要在 TraceMemo 设置里配置 AI Provider。

## 测试建议

- 关键词机器人默认监听全部群聊 + 私聊；想只对某个群生效，在「监听范围」里搜索并多选群聊。
- 冷却时间按「会话 + 规则」计算，避免同一句话连续刷屏。
- 扩展的发送走 `tm.wechat.send`，最终仍由 TraceMemo Gateway 做权限、授权校验、限流与审计。
- 多个扩展可能抢同一条消息（例如「@我 来点视频」同时命中关键词机器人与视频机器人）。在「扩展 → 优先级管理」里调顺序，或直接用「测试消息路由」输入一句话，看最终由谁认领；规则见 [docs/extensions/message-routing.md](../../docs/extensions/message-routing.md)。

## 开发

扩展目录里只需要 `manifest.json` 与入口文件：

```text
my-extension/
  manifest.json
  ui/index.html
  background/index.js
```

`background/index.js` 导出 `activate(tm)`（或 `module.exports = { activate }`）。页面通过
`postMessage` 与宿主通信，协议见 `docs/extensions/api-reference.md`。
- `video-api-bot` 默认不启用、不监听任何群聊，内置四个「已审核」成年人非色情分类；未审核分类只会进入待确认队列，不会自动发送。

### 改完代码后要替换安装副本

宿主从 `<userData>/extensions/<id>` 加载扩展代码，**不从本仓库加载**。只改这里的文件不会影响已经装好的副本，界面上仍是旧行为。

```bash
node scripts/sync-installed-extensions.cjs --dry-run   # 先看哪些副本落后
# 退出 TraceMemo
node scripts/sync-installed-extensions.cjs --all       # 覆盖安装副本，并对齐 registry 版本与代码摘要
# 重启 TraceMemo
```

脚本会备份旧副本、对齐 `extensions-state/registry.json` 的 `version`、重算 `installedCodeDigest`。这三步缺任何一个都会让宿主判定「代码版本与状态记录不一致」并暂停扩展。不要手工 `cp` 覆盖安装目录。

各平台 userData 路径：macOS `~/Library/Application Support/TraceMemo`，Windows `%APPDATA%\TraceMemo`，Linux `~/.config/TraceMemo`。
