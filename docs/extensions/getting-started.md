# 扩展开发入门

从克隆源码到创建独立扩展的完整流程见[克隆 TraceMemo 后开发自己的扩展](./clone-and-customize.md)。本页提供第二阶段新增能力与基础 API 的快速上手。

## 1. 官方模板一览

在 TraceMemo 左侧点击「扩展」→「官方模板」可一键安装以下示例：

| 模板 | 演示能力 |
| --- | --- |
| `keyword-bot` | 消息事件订阅、关键词回复、Gateway 发送、自动化动作 |
| `group-chat-bot` | 多套群聊人格、长短期记忆、文字/语音回复、按需图片 OCR/视觉与语音转写 |
| `morning-digest` | 多任务多群、cursor 分页读全时段、多模态处理、分块 AI 总结、三套模板与自定义模板长图渲染、历史与运行记录、扩展通知、一级导航固定与确认后发送（宿主缺口见 [morning-digest-sdk-gaps](./morning-digest-sdk-gaps.md)） |
| `smart-monitor` | 只读的重要消息监控：指定群聊范围、关键词 / AI / 混合三种识别、图片 OCR 与语音转写、应用内通知与一级导航角标、规则测试与历史试运行；不申请发送权限（宿主缺口见 [smart-monitor-sdk-gaps](./smart-monitor-sdk-gaps.md)） |
| `video-api-bot` | 群内 @我 发送分类指令取回视频并回发；视频服务适配层、来源审核、待确认队列、限流与缓存清理 |
| `douyin-sender` | 外部 Python 脚本协作、视频下载与发送 |

## 2. 最小扩展与固定到一级菜单

```json
{
  "manifestVersion": 1,
  "id": "com.example.my-extension",
  "name": "我的扩展",
  "version": "1.0.0",
  "apiVersion": "1",
  "minAppVersion": "2.7.0",
  "permissions": ["storage", "notifications.create"],
  "entrypoints": { "page": "ui/index.html", "background": "background/index.js" },
  "contributions": {
    "pages": [{ "id": "main", "title": "我的扩展" }],
    "navigation": { "label": "我的工具", "icon": "spark", "pageId": "main" }
  }
}
```

用户在扩展详情页点击「固定到一级菜单」后，该入口会出现在左侧「设置」上方；点击可直接打开扩展页面。

## 3. 按需分页读取消息与解析图片/语音

```js
module.exports = function activate(tm) {
  tm.page.onRequest('runDigest', async ({ conversationId }) => {
    const endTime = Date.now()
    const startTime = endTime - 24 * 60 * 60 * 1000
    const messages = []
    let cursor

    do {
      const page = await tm.messages.query({
        conversationId,
        startTime,
        endTime,
        order: 'asc',
        limit: 100,
        cursor
      })
      messages.push(...page.messages)
      cursor = page.nextCursor
      if (!page.hasMore) break
    } while (cursor)

    const items = messages
      .filter((m) => m.type === 'image' || m.type === 'voice')
      .slice(-6)
      .map((m) => ({
        op: m.type === 'image' ? 'ocrImage' : 'transcribeVoice',
        messageRef: m.messageRef
      }))

    const media = items.length ? await tm.media.batch({ items, concurrency: 2 }) : { results: [] }
    const rendered = await tm.render.htmlToImage({
      html: `<main><h1>今日速览</h1><p>共 ${messages.length} 条消息</p></main>`,
      css: 'main{padding:24px;font-family:-apple-system,sans-serif;}',
      width: 460
    })
    await tm.notifications.create({
      title: '今日速览已生成',
      body: `分析 ${messages.length} 条消息，解析 ${media.results.length} 条媒体`,
      level: 'success',
      dedupeKey: `digest-${new Date().toISOString().slice(0, 10)}`,
      pageId: 'main'
    })
    return { count: messages.length, imagePath: rendered.path }
  })
}
```

## 4. 独占消息路由（多个扩展抢同一条消息时）

默认情况下多个扩展订阅同一条消息会各自回复。用 `tm.routing.registerHandler` 声明「我要处理什么」，
宿主保证同一条消息只有一个扩展执行：

```js
module.exports = function activate(tm) {
  const handle = async (event) => {
    const reply = pickReply(event.text)
    if (reply) await tm.wechat.send({ to: event.conversationId, text: reply })
  }

  if (tm.routing && typeof tm.routing.registerHandler === 'function') {
    tm.routing.registerHandler({
      id: 'my-keyword',
      // 阶段一：只判断，不能有副作用，几百毫秒内返回
      match(event) {
        return pickReply(event.text) ? { claim: true, reason: '命中关键词' } : null
      },
      // 阶段二：只有认领成功才执行
      handle
    })
  }
  // 必须同时保留广播监听：路由关闭时只有这条能收到消息
  tm.events.on('message.received', (event) => void handle(event))
}
```

模式（`exclusive` / `observer` / `fallback`）与优先级由用户在「扩展 → 优先级管理」里配置，
扩展只能在 manifest 里给推荐值：`"contributions": { "routing": { "recommendedMode": "exclusive" } }`。

认领成功后宿主签发 `claimToken`，`handle` 期间调用 `tm.wechat.send` 会自动携带；
换会话或换扩展复用票据会被发送网关拒绝。完整规则见[扩展优先级与独占消息路由](./message-routing.md)。

## 5. 开发调试与安全约定

- 后台进程属于受信任本地代码；涉及敏感权限（读取消息/媒体、发微信、写通知）均由主进程独立校验，请按最小权限原则声明。
- 涉及微信发送的扩展默认应关闭自动发送，先通过离线渲染与预览确认内容后再由用户手动触发测试发送。
- 修改源码后可通过「二次开发 → 链接本地项目 + 重载」快速验证，无需反复重新打包安装。
