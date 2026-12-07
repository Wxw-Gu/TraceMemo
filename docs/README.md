# TraceMemo 文档

文档按产品任务和使用场景组织。需要集成或开发时，再看 Agent、概念和开发文档。

## 档案与搜索

- [第一次使用](./user-guide/getting-started.md)：安装、连接微信并完成第一次搜索。
- [Intel Mac 获取微信密钥](./user-guide/intel-mac-key.md)：按页面检查结果准备环境并获取密钥。
- [聊天档案与搜索](./user-guide/chat-archive.md)：浏览联系人和群聊，按关键词、备注、昵称、微信号或 wxid 查找消息；也包含档案中的文字转语音入口，以及群聊里的「群发言统计」。

## AI 与知识库

- [AI Search / 问问微信](./user-guide/ai-search.md)：用自然语言找回记得大意、但不知道在哪个会话里的内容，并查看 Evidence、Citation 和 Search Trace。
- [本地知识库](./user-guide/knowledge.md)：主动建立本地索引，提升跨会话、跨时间查询的稳定性；也包括在本机识别图片文字、让截图和公告图变得可搜索的「图片文字索引」。
- [如何核对 AI 的回答来源](./concepts/answer-sources.md)：从来源回到原始消息，检查上下文和覆盖范围。
- [从微信数据到回答、日报和导出](./concepts/how-it-works.md)：了解哪些步骤在本机完成，哪些 AI 功能可能调用 Provider。

## 日报与自动化

- [群聊日报](./user-guide/report.md)：手动生成今日、昨日或近 7 天的群聊报告，也可以在「自动化」里创建定时日报。
- 「自动化」按三类规则执行：**@我生成日报**、**定时日报**、**退群通知**。定时日报会依次生成报告、保存 Report History，再按当前微信发送能力尝试通知；发送失败时可复用已有 PNG 重试。
- 自动发送和监控动作通过统一执行边界，并保留执行记录；简要说明见[产品工作方式](./concepts/how-it-works.md#动作执行与审计)。

## 群聊与监控

- [群聊发言统计与退群监控](./user-guide/group-monitoring.md)：查看群成员发言统计，或按成员快照记录退出事件。监控关闭期间的变化不会在重新开启后补报。

## 语音能力

- [语音转文字](./user-guide/voice.md)：在本机转写微信语音，结果可用于搜索、Knowledge 和导出。
- [聊天档案与搜索](./user-guide/chat-archive.md#文字转语音)：把文字生成微信语音，试听后发送到当前联系人或群聊；实际发送依赖本机发送能力。

## Agent / API

Agent Hub 让微信机器人调用本机 TraceMemo；Reader Skill 指导外部 Agent 主动查询历史；Local HTTP API 另行提供 SSE 消息订阅和受控操作，由集成方处理连接与完整性。WorkBuddy 可按配置将符合条件的消息提交为 Agent 任务。

- [Agent 接入概览](./agent/overview.md)
- [WorkBuddy 消息任务接入](./agent/workbuddy.md)：按会话白名单和命令前缀将消息提交为任务。
- [Agent Hub](./agent/agent-hub.md)
- [Reader Skill](./agent/reader-skill.md)
- [Local HTTP API](./agent/api.md)
- [API 安全](./agent/api-security.md)

## 扩展中心

- [扩展中心说明](./extensions/overview.md)：安装方式、Extension SDK、官方模板及权限边界。
- [扩展开发入门](./extensions/getting-started.md)
- [克隆 TraceMemo 后开发自己的扩展](./extensions/clone-and-customize.md)
- [扩展 API 参考](./extensions/api-reference.md)
- [消息路由与优先级](./extensions/message-routing.md)
- [扩展安全模型](./extensions/security.md)

## 导出与隐私

- [导出聊天](./user-guide/export.md)：导出 HTML、Markdown、CSV 或 JSON 档案。
- [数据、隐私与安全](./user-guide/privacy.md)：本地处理、Provider、媒体和 Token 的数据边界。
- [常见问题与排查](./user-guide/troubleshooting.md)：按安装、连接、AI、媒体和 Agent 现象排查。
- [macOS 更新27后读不到微信数据](./user-guide/macos27-permission-recovery.md)：升级 macOS 或更新应用后失去微信数据访问权限的恢复步骤。

## 开发文档

- [开发、测试与构建](./development/overview.md)
- [界面开发规范：按钮与主题色](./development/ui-guidelines.md)
- [微信系统消息解析与格式兼容](./development/wechat-system-message-parsing.md)
- [企业微信插件会话只读验收](./development/wecom-enterprise-acceptance.md)
- [Query Agent POC（开发测试入口）](./development/query-agent-poc.md)
- [本地启动排障](./development/local-startup-troubleshooting.md)
- [macOS 数据访问说明](./platform/macos.md)
- [关闭 SIP 教程](./mac-disable-sip.md)

## 实验性功能与第三方

- [实验性：自托管微信分享卡片](./deployment/experimental-wechat-share-card.md)
- [微信分享卡片自动部署 Skill](./skill/setup-wechat-share-card/SKILL.md)
- [TraceMemo Reader Skill 文件](./skill/tracememo-reader/SKILL.md)

## 版本说明

- [v2.2.0 品牌与安全迁移](./agent/release-notes-v2.2.0.md)
- [v2.1.9 API 鉴权迁移](./agent/release-notes-v2.1.9.md)

文档按当前正式版和 `main` 已具备的能力维护，不把 develop 中尚未发布的功能写成正式能力。版本兼容性、AI Provider 行为和媒体读取结果可能随系统、微信客户端和服务商变化。
