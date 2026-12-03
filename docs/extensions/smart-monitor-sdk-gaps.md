# 重要消息监控：SDK 能力缺口清单

开发「重要消息监控」（`examples/extensions/smart-monitor`）时遇到的宿主能力缺口。每条写明缺什么、扩展当前如何保守处理、以及最小的宿主方案。**这里只记录缺口，不修改宿主源码。**

## 1. 订阅范围是静态的，无法按用户配置动态收窄

- **缺口**：`manifest.subscriptions.conversationIds` 是安装时固定的数组。要支持用户在页面里动态选群，扩展只能声明 `conversationIds: []`（全部会话）订阅所有消息，再在后台收到事件后立即按配置过滤。
- **影响**：所有群聊与私聊的实时事件都会投递到扩展后台；未选中的群不处理、不计数（除「范围外忽略」计数）、不持久化，但仍有一次 IPC 投递成本。声明静态范围时宿主会强制限制查询与媒体读取，扩展无法享受这层保护。
- **扩展当前处理**：`lib/engine.js` 的 `onEvent()` 第一步做同步范围检查，范围外直接返回；只有命中范围的群才进入队列、计数与落盘。
- **最小宿主方案**：提供运行期接口 `tm.subscriptions.update({ conversationIds })`（≤200 个会话，主进程校验并同步更新媒体 / 查询范围），或在 manifest 增加 `scope: 'group-only'` 粗筛开关减少私聊投递。

## 2. 群列表只能在页面获取，后台拿不到群名称

- **缺口**：`contacts.listGroups` 只存在于页面桥白名单，后台 `tm.*` 没有群列表接口。实时事件与历史查询都不携带群名称。
- **影响**：收件箱与通知要显示群名时，必须由页面拉取群列表后通过 `groups.cacheNames` 同步给后台；后台先于页面启动时只能显示群 ID。
- **扩展当前处理**：页面打开时同步一次群名到配置；名称缺失时回退显示群 ID。
- **最小宿主方案**：在后台 RPC 增加受 `contacts.list` 权限保护的 `contacts.listGroups`，或在事件里带上 `conversationName`。

## 3. 无法识别微信原生公告

- **缺口**：`message.received` 事件与 `messages.query` 结果都没有公告的结构化标识（如 `isAnnouncement` 或子类型）。系统消息类型的 `text` 为空。
- **影响**：扩展不能把任何消息标成「已验证的微信原生公告」。AI 判断出的公告只能标注为「内容推断」。
- **扩展当前处理**：`lib/ai-judge.js` 的 `validateJudgeOutput()` 只接受 `announcement ∈ { none, inferred }`；模型即便声称是原生公告，也只记录为 `inferred`，界面明确显示「内容推断的公告，非微信原生公告」。
- **最小宿主方案**：从消息表读取公告子类型并在事件 / 查询结果里增加 `subtype: 'announcement'`，扩展据此标注 `native`。

## 4. 通知不能定位到具体记录

- **缺口**：`tm.notifications.create` 只接受 `pageId`，点击通知只能打开某个页面，无法传入收件箱记录 id。
- **影响**：点击通知进入收件箱后只能按「未读优先」排序让最新命中的记录排在前面，不能直接打开详情。
- **最小宿主方案**：通知请求增加可选 `anchor`（≤128 字符，主进程校验字符集），打开页面时作为 URL hash 附加到 `tm-extension://` 地址。

## 5. 没有删除通知的接口

- **缺口**：`tm.notifications` 只有 `create / list / markRead`。
- **影响**：用户删除收件箱记录后，通知中心里的那条通知仍然存在（已读、不占未读数）。
- **扩展当前处理**：删除记录时把对应通知标记为已读，保证角标正确减少。
- **最小宿主方案**：增加强绑定 `extensionId` 的 `notifications.remove({ id })`。

## 6. 通知已读没有事件

- **缺口**：宿主没有「通知已读 / 变更」的事件推送。
- **影响**：在宿主通知中心点开一条通知后，收件箱的已读状态要等到下一次读取收件箱时才同步。
- **扩展当前处理**：`syncNotificationReadState()` 在读取收件箱列表 / 详情时拉取 `notifications.list()` 对账（2 秒节流）。
- **最小宿主方案**：`tm.events.on('notifications.changed')`，或页面在 `extension.info` 里附带未读快照。

## 7. 非文本消息的事件不带内容

- **缺口**：只有 `type: 'text'` 的事件携带 `text`；`link / file / system / video` 等类型 `text` 为空，也没有读取链接标题或文件名的接口。
- **影响**：扩展只能订阅 `text / image / voice`；链接、文件、系统消息不参与监控。
- **最小宿主方案**：为 `link` 提供受限的标题 / URL 摘要，为 `system` 提供受限正文（≤500 字符）。

## 8. 宿主主题不传入扩展 iframe

- **缺口**：扩展页面在 `sandbox="allow-scripts"` iframe 里，拿不到宿主当前的 `data-theme`。
- **影响**：页面通过 `prefers-color-scheme` 跟随系统深浅色；用户在宿主里手动切换主题时扩展页面不会跟着变。
- **最小宿主方案**：`ExtensionPageHost` 在 iframe `load` 后 `postMessage({ source: 'tracememo-extension-host', type: 'theme', theme })`，主题变化时重发。

## 9. 事件处理 10 秒超时且无背压信号

- **缺口**：`host-runtime.ts` 对单个事件处理器有 10 秒超时；队列满载时扩展只能丢弃，宿主不知道扩展处于积压状态。
- **影响**：媒体识别与 AI 判断必须放进扩展自己的有界异步队列；队列满时扩展丢弃并记入 `droppedQueueFull`，宿主不会重投。
- **最小宿主方案**：允许处理器返回 `{ retryAfterMs }` 让宿主延后重投，或在 `capabilities.get()` 中暴露扩展事件总线的去重 / 丢弃统计。

## 10. 不暴露当前登录账号

- **缺口**：`tm.capabilities.get()` 不返回当前账号的 wxid 与昵称。
- **影响**：「指定发送者」需要用户手填 wxid 或昵称，页面无法预填「我」的身份；事件里的 `isSelf / mentionsMe` 已能满足大多数判断。
- **最小宿主方案**：`capabilities.get()` 增加 `self: { nickname }`（不含 wxid），用于页面提示。

## 11. 没有可靠的离线回补

- **缺口**：实时事件只在扩展后台运行期间投递；后台重启、应用离线期间的消息没有「从上次游标继续」的接口。
- **影响**：扩展不承诺离线零遗漏；历史试运行只反映所选时间窗，页面明确展示监听覆盖范围。
- **最小宿主方案**：提供 `tm.events.resume({ since })`（主进程按 `lastEventId` 有界重放，超限返回 `truncated`）。

## 12. 语音转写完成没有事件

- **缺口**：`tm.media.transcribeVoice` 返回 `pending` 后，扩展只能定时重试；没有「转写完成」通知。
- **影响**：扩展按配置延时重排（默认 20 秒、最多 3 次），超过后如实记为「转写未就绪」。
- **最小宿主方案**：`tm.events.on('media.transcribed', { messageRef, state, transcript })`。

## 13. 页面请求 90 秒超时与 64KB 响应上限

- **现状**：历史试运行等长任务必须做成 job（`start` 返回 jobId，页面轮询状态），列表接口必须分页并截断字段。
- **最小宿主方案**：可选的 `page.onProgress(push)` 让后台主动推送进度，减少轮询。

## 14. 媒体并发满载只能靠重试

- **缺口**：`CONCURRENCY_LIMITED` 抛错后没有排队通知，扩展只能延时重试一次。
- **最小宿主方案**：在 `media.batch` / 单项接口里增加可选 `waitMs`，让宿主在并发满载时短暂等待而不是立即失败。

## 15. 声明了一级导航入口但不会自动固定

- **缺口**：`contributions.navigation` 只提供元数据（label / icon / pageId / order），安装后 `pinnedToNav` 为 false，需要用户在扩展中心手动「固定到一级菜单」才会出现在左侧导航。
- **影响**：未固定时入口只在扩展中心内，未读角标聚合到「扩展」而不是扩展自己的入口。
- **最小宿主方案**：manifest 增加可选的 `navigation.autoPin`（默认 false），或在安装向导里提供固定选项。

## 16. 扩展入口依赖已连接微信数据库

- **现状**：全新配置首次启动停在数据库连接页，主壳（含扩展中心）以已连接数据库为前提。
- **影响**：数据库未连接时用户无法打开扩展中心与任何扩展页面；扩展页面内只能靠 `capabilities.get()` 的 `databaseReady` 显示提示。
- **最小宿主方案**：允许在未连接数据库时进入「扩展」中心，或提供不依赖数据库的扩展页面打开方式。

## 17. `contacts.listGroups` 可能返回空列表且不报错

- **缺口**：宿主用同步的 `listContacts()` 实现群列表并吞掉异常。在只拷贝了密钥的隔离 profile 里，数据库已连接、渲染层 `getContacts()` 能返回 267 个群，但扩展的 `contacts.listGroups` 持续返回空数组。
- **影响**：群选择器拿不到群，页面只能提示手动添加群 ID；历史试运行无法从界面选群。
- **最小宿主方案**：改用 `listContactsAsync()`（含会话与显示名补全），失败时抛出带原因的错误而不是返回空数组。
