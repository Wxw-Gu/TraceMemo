# 自定义 AI 晨报 (`com.example.morning-digest`)

TraceMemo 官方扩展模板。选择群聊与统计时段，程序负责读全时间范围并算出统计数字，AI 只负责解读与提炼，最终输出可预览、可保存、确认后可发送的晨报长图。

## 页面

| 页面 | 内容 |
| --- | --- |
| 晨报配置 | 多任务、每任务绑定一个群聊；时间范围（6h / 12h / 24h / 48h / 3d / 7d / 昨天 / 自定义）；多模态开关；9 个内容模块；自定义 Prompt；模板与定时 |
| 晨报预览 | 生成进度、分段预览、模板即时切换、「测试生成图片」（绝不发送）、「测试发送」（独立确认弹窗） |
| 历史晨报 | 历史列表、缩略图、重新预览、导出 PNG、删除、重发 |
| 运行记录 | 每次生成的触发来源、阶段、耗时、错误与媒体失败明细 |

四页面共用 `ui/app.js`，按 `body[data-page]` 决定渲染哪个视图；浅色 / 深色主题跟随主程序，也可在页面内手动切换。

## 数据流

1. `lib/message-fetcher.js`：`tm.messages.query` 按 `cursor` 分页读完整时间范围；游标停滞、超页数或超条数上限时标记 `truncated`，并在晨报「数据覆盖」区块显式说明。
2. `lib/media-pipeline.js`：图片 / 语音按「最近优先」挑选后交给 `tm.media.batch`（OCR、语音转写、可选 AI 图片理解）。每条媒体都保留 `原始 / 成功 / 失败 / pending / 截断` 状态，失败条目在晨报中列出。
3. `lib/ai-analyst.js`：聊天记录分块总结再合并（map-reduce），输出按 JSON Schema 校验；链接与通知只保留统计阶段真实存在的内容。
4. `lib/renderer.js`：`tm.render.htmlToImage` 输出 PNG；单图高度接近上限时自动二分分段，长列表区块会再切块，确保不截断。
5. `lib/history-store.js`：历史、运行记录、幂等账本与 PNG 落在扩展私有目录；`tm.storage` 只保存任务与界面偏好。

## 模板

内置 `business`（简约商务）、`news`（新闻早报）、`tech`（深色科技）三套；支持自定义 HTML + CSS 模板，编辑器内提供变量说明与即时预览。自定义模板按纯静态处理：不允许脚本、事件属性、外链与嵌入型标签，所有动态文本在填入前统一转义。

## 定时与发送

- 槽位幂等：`ledger.json` 记录 `taskId → slotKey`，同一周期重复触发只生成一次。
- 自动发送仅在「定时触发 + 任务开启自动发送」时发生；手动生成与测试模式永不自动发送。
- 发送目标：自己（需宿主提供当前账号身份）、文件传输助手、本任务群聊。「测试发送」目标与正式目标完全独立。
- 自动发送使用确定性 `dedupeKey`，宿主层去重；超时类错误标记为 `uncertain` 并停止后续分段。

当前宿主尚无「定时触发器调用扩展动作」与「暴露当前登录账号 wxid」两项能力，详见 [`docs/extensions/morning-digest-sdk-gaps.md`](../../docs/extensions/morning-digest-sdk-gaps.md)。扩展不自建调度器，只提供 `morning-digest.run-task` 动作供宿主触发。

## 权限

`messages.query`、`media.read`、`media.ocr`、`media.transcribe`、`ai.chat`、`ai.vision`、`render.html`、`notifications.create`、`contacts.list`、`wechat.send.image`、`automation.action`、`storage`

## 开发与测试

```bash
cd examples/extensions/morning-digest
node --test 'tests/*.test.mjs'
```

`tests/` 不随模板 ZIP 分发。打包由仓库根目录 `scripts/build-extension-templates.cjs` 统一完成，同版本内容变化需要升版本或运行 `--update-lock`。
