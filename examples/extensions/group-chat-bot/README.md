# 群聊机器人 (`com.example.group-chat-bot`)

> **这是模板壳，不是完整运行包。** 本目录不含 `lib/bot-engine.js` 运行时核心。直接把本目录打成 ZIP 安装，后台会走 `background/index.js` 的静默壳逻辑，页面可预览配置但不会执行自动回复。

TraceMemo 官方扩展模板。结合 TraceMemo 已配置的 AI 模型、文字转语音（TTS）音色、本地系统 OCR、AI 视觉理解与语音转写能力，在指定微信群聊中按角色设定自然接话，支持单群长期记忆、按需解析图片与语音内容，以及随机回复文字 / 发送语音。

## 核心特性

1. **多套群聊人格（Persona）**：内置四套预设人格并支持自定义编辑，可按群绑定不同人格。
2. **短期上下文 + 单群长期记忆（Memory）**：按群维护固定备注与 AI 提炼的互动摘要。
3. **按需图片与语音理解（v1.1 新增）**：
   - 订阅范围已扩展至 `text` / `image` / `voice`，通过统一的 `messageRef` 按需调用 `tm.media.ocrImage`、`tm.media.analyzeImage` 与 `tm.media.transcribeVoice`。
   - 图片优先走本地系统 OCR（零联网消耗），按需降级/切换视觉模型；语音复用主程序转写队列与缓存。
4. **随机回复文字 / 发送语音 + 动态一级导航**：声明 `contributions.navigation`，支持在扩展详情页一键「固定到一级菜单」。

## 申请权限

| 权限 | 用途 |
| --- | --- |
| `messages.subscribe` | 接收微信群聊文本、图片与语音新消息事件 |
| `messages.query` | 分页读取触发群聊最近的上下文消息 |
| `media.ocr` | 按需识别群聊图片中的文字（纯本地，不联网） |
| `media.transcribe` | 按需将群聊语音转为文字（复用主程序转写缓存） |
| `ai.vision` | 按需调用已配置的视觉模型理解图片内容 |
| `contacts.list` | 在配置页读取群聊列表供勾选生效范围 |
| `wechat.send.text` | 经 TraceMemo Gateway 发送群聊文字回复 |
| `wechat.send.voice` | 经 TraceMemo 文字转语音服务与 Gateway 发送群聊语音气泡 |
| `ai.chat` | 调用 TraceMemo 已配置的 AI Provider 进行思考回复与记忆提炼 |
| `notifications.create` | 在扩展通知中心汇报关键状态 |
| `storage` | 保存机器人配置、单群长期记忆与今日统计 |
