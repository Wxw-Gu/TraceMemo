# TraceMemo（迹忆）

<p align="center">
  <img src="./build/icon.png" width="112" alt="TraceMemo Logo" />
</p>

<h2 align="center">把微信里的信息，记住、理解、监控，并在需要时行动</h2>

<p align="center">本地优先的微信数据、AI 分析与自动化工作台</p>

<p align="center">
  <img src="https://img.shields.io/github/stars/Wxw-Gu/TraceMemo?style=for-the-badge" alt="GitHub stars" />
  <img src="https://img.shields.io/github/downloads/Wxw-Gu/TraceMemo/total?style=for-the-badge" alt="GitHub downloads" />
  <img src="https://img.shields.io/github/v/release/Wxw-Gu/TraceMemo?style=for-the-badge" alt="Latest release" />
</p>

<p align="center">
  <a href="https://github.com/Wxw-Gu/TraceMemo/releases"><b>下载 TraceMemo</b></a>
  · <a href="./docs/user-guide/getting-started.md">第一次使用</a>
  · <a href="./docs/README.md">文档导航</a>
  · <a href="./CONTRIBUTING.md">参与贡献</a>
</p>

TraceMemo（迹忆）原名 **WechatExplorer**。它读取本机微信数据，提供档案搜索、AI 问答、群聊日报、监控与自动化。普通浏览、搜索和导出不需要 AI。

## 核心功能

| 功能 | 简介 |
| --- | --- |
| [聊天档案](./docs/user-guide/chat-archive.md) | 浏览与搜索微信历史，查看群发言统计、企业微信插件会话，并可将文字合成为语音。 |
| [问问微信](./docs/user-guide/ai-search.md) | 用自然语言跨会话检索文字、图片 OCR 和语音转写，答案可跳回原消息核对。 |
| [AI 日报](./docs/user-guide/report.md) | 总结今日、昨日或近 7 天的群聊，保留历史报告并支持社区模板。 |
| [消息监控](./docs/user-guide/group-monitoring.md) | 记录群成员退出事件，扩展还可按规则整理重要文字、图片和语音。 |
| [自动化](./docs/README.md#日报与自动化) | 按消息或时间生成日报、发送通知；实际发送取决于本机发送能力。 |
| [扩展中心](./docs/extensions/overview.md) | 从目录、ZIP 或本地项目安装扩展，为消息、媒体、AI 和通知增加独立能力。 |
| [Agent / API](./docs/agent/overview.md) | 通过 Agent Hub、Reader Skill、Local HTTP API 或 [WorkBuddy](./docs/agent/workbuddy.md) 接入本机数据与任务。 |
| [聊天导出](./docs/user-guide/export.md) | 将一个或多个会话保存为 HTML、Markdown、CSV 或 JSON。 |

![问问微信根据虚拟项目群生成结论、待办与多条证据](./public/ai-search-current.png)

## 扩展中心

**把二次开发从官方源码里剥离出来。**

扩展可带独立配置页、后台逻辑和私有数据。请只安装可信来源的扩展；权限声明保护宿主开放的受控接口，不等于操作系统安全沙箱。详见[扩展中心说明](./docs/extensions/overview.md)。

| 官方模板 | 用途 |
| --- | --- |
| [自定义 AI 晨报](./examples/extensions/morning-digest/README.md) | 多群、多时段总结与长图排版。 |
| [重要消息监控](./examples/extensions/smart-monitor/README.md) | 按规则整理文字、图片和语音中的重要信息。 |
| [趣味视频机器人](./examples/extensions/video-api-bot/README.md) | 接入用户配置的视频 API。 |
| [抖音视频搬运](./examples/extensions/douyin-sender/README.md) | 解析分享链接并回传视频。 |
| [关键词回复机器人](./examples/extensions/keyword-bot/README.md) | 按自定义关键词自动回复。 |
| [群聊机器人](./examples/extensions/group-chat-bot/README.md) | AI 人设、群聊记忆与多模态回复；公开模板不含完整运行核心。 |

![扩展中心展示六套官方模板](./public/extensions.png)

## 社区日报模板

<p align="center">
  <a href="https://github.com/Wxw-Gu/TraceMemo-Templates"><b>浏览 TraceMemo 模板社区</b></a>
  · <a href="https://github.com/Wxw-Gu/TraceMemo-Templates/tree/main/skills/tracememo-template-contributor">用 AI 制作并投稿模板</a>
</p>

在 **日报 → 社区模板市场** 安装模板，也可使用投稿 Skill 制作并提交自己的版式。

![AI 日报生成与历史记录](./public/ai-report.png)

## 下载与平台

从 [GitHub Releases](https://github.com/Wxw-Gu/TraceMemo/releases) 下载 Windows x64、macOS Apple Silicon（arm64）或 Intel（x64）安装包。

首次连接见[第一次使用](./docs/user-guide/getting-started.md)。发送文字、图片、语音或文件需要对应平台的本机发送能力和有效授权，详见[个人微信发送 API](./docs/agent/api.md#本地发送post-apiv1wechatsend)；浏览、搜索和生成报告不依赖发送能力。

## 隐私与安全

- 数据读取、普通搜索、本地索引、OCR、离线语音转写和文件生成在本机完成。
- 云端 AI 与扩展外部服务会按所选功能处理必要数据；扩展是可信本地代码，不是安全沙箱。

详见[数据、隐私与安全](./docs/user-guide/privacy.md)。

## 文档导航

- [用户文档](./docs/README.md) · [扩展开发](./docs/extensions/overview.md) · [工作原理](./docs/concepts/how-it-works.md) · [贡献指南](./CONTRIBUTING.md)

## 交流与反馈

<p align="center">
  <img src="./public/二维码.jpg" alt="TraceMemo 交流与反馈二维码" width="260" />
</p>

## 参与贡献

稳定版在 `main`，只在发版时更新；所有改动都先进 `develop`，随**下一个版本**一起发布。

**提 PR 请基于 `develop` 拉新分支，并把 PR 的目标分支设为 `develop`** —— 指向 `main` 的 PR 会被直接关闭。

分支流程、提交信息风格、PR 前自检，以及给 AI Agent 的规则见[参与贡献指南](./CONTRIBUTING.md)。

## 项目缘起

<details>
<summary>展开项目缘起</summary>

TraceMemo 最早叫 **WechatExplorer**。

**2025 年 12 月**，我做出了第一个版本。当时功能很简单：解析微信 3.0 的聊天记录，再用 AI 生成群聊日报。最初只是给自己用，想把散落在微信里的信息重新找出来，也方便看看群里每天聊了什么。

第一个版本完成后，项目搁置了一段时间。后来重新捡起来，我还是想继续做群聊日报，但微信已经更新到 4.x，原来的微信 3.0 数据解析方案不再适用。

为了支持微信 4.x，我开始重新研究数据访问。这部分工作最初得到了 **WeFlow** 很大的帮助。早期 TraceMemo 曾参考 WeFlow 历史版本中的实现和思路，借此解决了数据库消息、密钥获取等微信 4.x 数据访问问题。

随着项目继续发展，我逐步把这部分底层能力从原有实现中抽离，并重新实现了一套独立的数据访问兼容层。目前会继续保持与 WeFlow 历史接口和行为的兼容，以减少上层业务迁移成本。

也就是说，**WeFlow 是 TraceMemo 进入微信数据访问领域的重要起点。没有 WeFlow，就没有今天的 TraceMemo。**

在此基础上，项目陆续加入了：

- 本地知识库
- 消息来源追溯
- 群聊日报
- 语音消息也参与知识库等问答
- 微信机器人
- Local HTTP API
- Reader Skill
- Agent 接入
- 多种聊天记录导出能力
- 退群监控
- 文字转语音
- 持续监控自动化能力

群聊日报后来被一些人看到，项目也开始有了 Star、Fork、使用反馈和功能建议。说实话，我一开始没想到，这个原本只给自己用的小工具，会得到这么多人的关注。

这些关注和反馈让我决定认真把项目继续做下去。WechatExplorer 就这样一步一步变成了今天的 **TraceMemo（迹忆）**。

感谢每一位使用、关注和反馈过的人。

</details>

## 致谢

TraceMemo 的诞生离不开开源社区中许多优秀项目的工作。

### 特别感谢 WeFlow

TraceMemo 在早期适配微信 4.x 时，曾参考 **[WeFlow](https://github.com/hicccc77/WeFlow)** 历史版本中的相关实现和思路，包括数据库访问、密钥获取等底层能力。

特别感谢作者 **[hicccc77](https://github.com/hicccc77)**。项目与 WeFlow 的具体关系见[项目缘起](#项目缘起)。

### 其他参考项目

- **[WechatMessageExplorer](https://github.com/svcvit/WechatMessageExplorer)**：提供了数据解析相关思路。
- **[chatlog](https://github.com/sjzar/chatlog)**：提供了数据处理方面的参考。

感谢所有开源作者，也感谢所有帮助 TraceMemo 发现问题、提出建议和持续使用它的人。

## 最后说两句

这个项目起初只是一个一时兴起的项目，所以它大概也不会有一份特别严肃的产品路线图。

我可能会按照自己的兴趣继续折腾，也可能突然加入一些奇奇怪怪、但觉得有意思的功能

也因此，这个项目随时可能继续折腾，也可能因为其他事情暂时搁置。如果你有想要的功能，可以提Issue；如果觉得现有实现不符合你的需求，也欢迎直接 Fork 后自己改。

<p align="center">
  <b>TraceMemo（迹忆）</b>
  <br />
  把微信聊过的事，找回来、问清楚、留下来。
</p>
