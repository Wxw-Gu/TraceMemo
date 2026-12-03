# 扩展优先级与独占消息路由

> 排查「消息没触发 / 优先级不生效」先看[交接文档](./routing-handoff.md)，里面有已知阻塞、判定流程与坑清单。

多个扩展同时订阅 `message.received` 时，在过去（API v1 广播语义）每条消息都会被推送给**所有**订阅者。只要两个扩展的触发条件有交集，用户就会收到两条回复，甚至来回抢答。

本阶段引入宿主级的**两阶段消息路由**：每条消息先由各扩展做一次无副作用的"认领判定"，只有认领成功的那个扩展才执行。老扩展不做任何改动也能继续工作——它们走传统广播路径。

---

## 1. 运行模式

每个已安装扩展在宿主里都有一个 `mode` 与 `priority`。二者都由用户在「扩展」→「优先级管理」里设置并持久化到本机，扩展的 manifest 只能给出**推荐值**，改不了宿主的配置。

| 模式 | 中文名 | 行为 |
| --- | --- | --- |
| `exclusive` | 独占认领 | 按 `priority` 升序依次询问，第一个返回 `claim: true` 的扩展独占处理，其余扩展**不再被询问** |
| `observer` | 观察者 | 与认领流程并行，收到每条消息的广播副本；不参与认领、不影响别人的执行 |
| `fallback` | 兜底 | 只在独占链**全部**未认领时才按 `priority` 依次询问 |

`priority` 数值越小越先，范围 `1..999`。`exclusive` 与 `fallback` 各自独立排序，`observer` 不排序。

官方扩展的默认值（可用「恢复默认」一键回到这张表）：

| 扩展 | 模式 | 优先级 |
| --- | --- | --- |
| `com.example.morning-digest` | exclusive | 10 |
| `com.example.video-api-bot` | exclusive | 20 |
| `com.example.douyin-sender` | exclusive | 30 |
| `com.example.keyword-bot` | exclusive | 40 |
| `com.example.group-chat-bot` | fallback | 90 |
| `com.example.smart-monitor` | observer | 100 |

> `morning-digest` 不订阅消息事件（只由自动化定时触发），因此在优先级管理页会显示为「未声明消息订阅（不参与消息路由）」。保留它的默认条目是为了它将来订阅消息时顺序已经就位。

---

## 2. 两阶段协议

```
message.received
      │
      ├─ observer + 传统扩展 ──► 立即广播（不等任何人）
      │
      ├─ 阶段一 match（严格限时，默认 300ms）
      │      exclusive[0] → claim? ──是──► 认领
      │      exclusive[1] → claim? ──是──► 认领
      │      ...
      │
      ├─ 阶段二 execute（默认 30s，只有认领者）
      │
      └─ 无人认领且配了 fallback ──► 再跑一轮 match
```

两条硬规则：

1. **`match` 必须无副作用。** 不要在里面下载、发消息、调 AI、写台账。宿主给的预算只有几百毫秒，超时按「未认领」处理，后面的扩展继续匹配。
2. **`execute` 失败不触发兜底。** 认领者执行失败时记录 `failed`，不会再让 fallback 重做一遍——重复发送比不回复更难收拾。

同一条消息（`accountId + conversationId + eventId`）在同一时刻只会在路由管道里存在一份，重复投递不会重复执行。

**订阅声明仍然是硬边界。** `subscriptions.messageTypes / conversationIds / requireMentionMe / includeSelf`
先过滤一遍候选，再进入 match：范围外的会话连「问一句」都不会问，扩展无法通过 match 看到自己无权访问的消息。

---

## 3. 扩展侧接入

```js
module.exports = function activate(tm) {
  const handler = {
    id: 'video-keyword', // 同扩展内唯一
    // 阶段一：只判断，不改状态，快速返回
    async match(event) {
      if (event.type !== 'text' || !event.mentionsMe) return null
      if (!event.text.endsWith('视频')) return null
      return { claim: true, reason: `关键词「${event.text}」` }
    },
    // 阶段二：只有认领成功才会执行
    async handle(event, context) {
      const video = await fetchVideo(event.text)
      await tm.wechat.send({ to: event.conversationId, path: video.path })
      // context.claimToken 会自动附加到上面这次发送
    }
  }

  if (tm.routing && typeof tm.routing.registerHandler === 'function') {
    tm.routing.registerHandler(handler)
  }
  // 必须同时保留广播监听：路由被关闭时只有 events.on 能收到消息。
  tm.events.on('message.received', (event) => handleLegacy(event))
}
```

### 为什么两条路都要注册

- 路由**开启**时，宿主把消息交给 router，`tm.events.on` 的监听器**不会**被调用；只有认领到的扩展会拿到 `handle`。
- 路由**关闭**时（用户在优先级管理页关掉总开关），宿主退回传统广播，`tm.events.on` 是唯一入口。

两者互斥，不会重复处理。只注册一条会在另一种模式下彻底失聪。

### `match` 的返回值

| 返回 | 含义 |
| --- | --- |
| `{ claim: true, reason }` | 认领，`reason` 会写进诊断记录 |
| `{ claim: false, reason }` / `null` | 不认领，继续问下一个 |
| 抛异常 / 超时 | 等同不认领，记录为 `rejected` / `timed_out` |

`reason` 会显示在「优先级管理」的路由记录里，请写人类可读的短语，**不要放聊天正文**。

---

## 4. 认领票据与发送拦截

认领成功后宿主签发一张 `claimToken`，它绑定四元组：

```
账号 accountId + 会话 conversationId + 事件 eventId + 扩展 extensionId
```

规则：

- 在 `handle` 执行期间调用 `tm.wechat.send`，宿主自动把票据附在请求上，扩展不需要手动传。
- 票据只在**内存**里，默认 2 分钟过期；进程重启、扩展停用/卸载、账号切换都会立刻作废。
- 换一个会话发送、换一个扩展发送、票据过期，都会被发送网关拒绝（`ROUTE_CLAIM_INVALID`）。

**什么时候要求票据**：独占路由开启 **且** 该扩展已注册 routing handler。以下情况不要求：

- 路由总开关关闭；
- 扩展还没适配 `tm.routing`（传统广播扩展）；
- 用户手动触发的测试发送、自动化动作、定时任务。

这条设计保证了「没被认领的扩展抢发消息」在协议层面就是不可能的，而不依赖各扩展自觉。

---

## 5. 兼容性：API v1 老扩展怎么办

| 情况 | 行为 |
| --- | --- |
| 扩展只写了 `tm.events.on`，没注册 handler | 在任何模式下都收到广播（等价于过去的语义），在界面标记为「传统广播」 |
| 路由总开关关闭 | 所有扩展退回广播，诊断记录写「独占路由已关闭，全部走传统广播」 |
| 扩展注册了 handler 但 `match` 永远返回 `null` | 在 exclusive 模式下不会收到消息——这是它自己声明的语义 |

升级建议：先在「测试消息路由」里输入几条真实语句，看自己的扩展是否在期望位置被询问；确认无误后再打开总开关。

---

## 6. 诊断

「优先级管理」页面底部提供两块内容：

- **最近路由记录**：每条消息的 `claimedBy`、每个参与者的状态（未匹配 / 已认领 / 已完成 / 失败 / 匹配超时 / 拒绝认领）、耗时、是否走了兜底，以及未参与认领的原因。预览文本最多 40 字，**不落完整聊天正文**。
- **测试消息路由**：输入一段文本模拟一条消息，只跑 `match` 阶段，不执行 `handle`、不产生通知与发送。

---

## 7. manifest 声明

```json
{
  "contributions": {
    "routing": { "recommendedMode": "exclusive" }
  }
}
```

`recommendedMode` 只影响「首次出现的扩展」用什么模式兜底，用户改过之后以用户配置为准。取值必须是 `exclusive` / `observer` / `fallback`，其他值会被 manifest 校验拒绝。

---

## 8. 实现位置

| 文件 | 职责 |
| --- | --- |
| `src/shared/extensions/routing.ts` | 模式、状态、记录的类型契约与默认顺序 |
| `src/main/extensions/extension-routing-store.ts` | 用户配置持久化（`<stateDir>/routing.json`） |
| `src/main/extensions/extension-route-claims.ts` | 认领票据签发与四元组校验（纯内存） |
| `src/main/extensions/extension-message-router.ts` | 两阶段路由、并发控制、诊断记录 |
| `src/main/extensions/extension-host.ts` | `routing-match` / `routing-execute` 的 RPC 与超时 |
| `src/main/extensions/host-runtime.ts` | `tm.routing.registerHandler`、票据自动附加 |
| `src/main/extensions/extension-send-gateway.ts` | `ROUTE_CLAIM_INVALID` 拦截 |
