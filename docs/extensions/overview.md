# 扩展中心

扩展中心让用户在不改 TraceMemo 主程序的情况下安装独立功能。扩展从本地目录、ZIP 包或本地项目链接安装；扩展可以包含配置页面、后台逻辑和自己的数据目录。

## SDK 能力

Extension SDK 按 manifest 声明的权限提供消息订阅与查询、媒体读取、AI 调用、HTML 长图渲染、应用内通知和受控微信发送等能力。主进程会再次校验这些受控接口的权限和发送条件。扩展可固定入口到一级导航；适配新协议的扩展可使用独占认领、观察者和兜底路由并调整优先级，未适配的旧扩展仍按传统广播接收消息。

扩展后台运行在独立 Node 子进程中，页面运行在受限 iframe 中。这些进程和页面边界不是操作系统级安全沙箱；后台代码仍属于受信任的本机代码。安装前应审阅扩展来源、权限和会访问的外部服务，详见[扩展安全模型](./security.md)。

## 官方模板

TraceMemo 提供六套官方示例。安装后扩展不会一律自动启用；按扩展说明配置群聊范围、AI Provider 和权限。

| 模板 | 用途 | 说明 |
| --- | --- | --- |
| [自定义 AI 晨报](../../examples/extensions/morning-digest/README.md) | 多任务、多群总结，生成可预览和导出的长图。 | 已支持消息驱动的扩展动作；尚无独立、通用的扩展定时调度，不要与内置「自动化 → 定时日报」混为一谈。 |
| [重要消息监控](../../examples/extensions/smart-monitor/README.md) | 按关键词、AI 或混合规则处理消息与媒体，生成只读收件箱和应用内通知。 | 需要明确选择监控群聊；监听与媒体读取有运行条件，不能保证不遗漏。 |
| [趣味视频机器人](../../examples/extensions/video-api-bot/README.md) | 按群消息指令调用用户配置的视频 API 并返回结果。 | 用户需自行提供接口地址模板及服务。 |
| [抖音视频搬运](../../examples/extensions/douyin-sender/README.md) | 解析抖音分享链接并下载、回传视频。 | 需要 Python 3.10+、Chrome 和解析脚本；首次运行会安装额外 Python 依赖。 |
| [关键词回复机器人](../../examples/extensions/keyword-bot/README.md) | 按用户配置的关键词回复消息。 | 安装后需自行启用并配置规则。 |
| [群聊机器人](../../examples/extensions/group-chat-bot/README.md) | 展示 AI 人设、群聊记忆以及图片、语音处理和回复流程。 | 仓库中的公开模板目录不含完整运行核心；单独安装该模板不会执行自动回复。完整运行组件需单独获取。 |

从[扩展开发入门](./getting-started.md)开始，或阅读[克隆 TraceMemo 后开发自己的扩展](./clone-and-customize.md)。可选权限及接口定义见[扩展 API 参考](./api-reference.md)。
