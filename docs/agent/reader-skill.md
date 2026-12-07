# Reader Skill：让外部 Agent 读取微信

## 先理解它能做什么

Reader Skill 是一份给 Agent 的操作说明。安装后，Codex、Claude Code、OpenClaw 或其他本地 Agent 可以按需调用 TraceMemo，读取联系人、群聊、最近会话、指定时间的聊天和群成员信息。

它使用的是 TraceMemo Local HTTP API，不是 MCP Server。

Reader Skill 主要指导“外部 Agent 主动查询历史微信数据”。Local HTTP API 另有 SSE 实时消息接口，但当前 Reader Skill 没有提供完整的长连接消费、游标恢复和缺口核对工作流；不能仅因 API 支持 SSE，就认为安装 Reader Skill 后会自动监听消息。想自行接入事件流请阅读[Local HTTP API](./api.md#实时消息订阅sse)，想让机器人收到微信消息后处理并回复请阅读[Agent Hub](./agent-hub.md)。

正式 Reader Skill 名称和目录是 `tracememo-reader`，新安装使用 `TRACEMEMO_API_TOKEN`。已安装的旧 `wechatexplorer-reader` 仍可继续使用旧变量 `WECHATEXPLORER_API_TOKEN`（当前没有设定移除时间），但新安装请使用新名称与新变量名。

## 推荐安装流程

1. 启动 TraceMemo 并完成数据库连接。
2. 打开“API Center”，确认 API 服务和数据库状态正常。
3. 在 Reader Skill 区域选择目标 Agent，点击“复制安装指令”。
4. 把指令粘贴到对应 Agent 的 Skill/配置目录；应用会根据本机路径生成适合 Codex、Claude Code、OpenClaw 或通用 Agent 的说明。
5. 在 API Center 复制 Token，在 Agent 自己的本地环境设置：

   ```bash
   export TRACEMEMO_API_TOKEN="<YOUR_API_TOKEN>"
   ```

6. 先执行 health 检查，再读取数据端点。

TraceMemo 不会自动把 Token 写进 Agent 配置。重新生成 Token 后，必须同步更新 Agent 环境。

## 更新已安装的 Skill

Reader Skill 在 Agent 那边是独立副本，**不会随 TraceMemo 升级自动更新**。判断是否需要更新：

1. 在 API Center 的「Skill 详情」里看到的是 TraceMemo 内置的版本；
2. Agent 调用 `/api/v1/health` 拿到 `skill.version`；
3. 再和 Agent 手里 SKILL.md frontmatter 的 `version` 比对——不一致就是过期了。

更新有两种方式，任选其一：

- **让 Agent 自己更新**：直接告诉 Agent「你的 Reader Skill 过期了，请从本机 TraceMemo 拉最新版覆盖」。它会调用 `/api/v1/skill/tracememo-reader` 取回最新全文并落盘，不需要你重新复制安装指令。
- **手工重新安装**：回到 API Center → 快速接入，重新点一次「复制安装指令」交给 Agent 覆盖安装。

新版 Skill 里带有「版本自检」条款，要求 Agent 每次会话开始时比对一次版本。**如果它从来没提醒过你版本不一致，很可能你手里那份还是旧版**——旧版没有这条自检。

## Agent 的读取顺序

当用户使用“今天”“昨天”“本周”等相对时间时：

1. 调用 `/api/v1/current_time` 获取本机时区和日期；
2. 将相对时间换算为 `chatlog` 支持的 `time` 或时间戳；
3. 调用 `/api/v1/resolve`、`contact` 或 `chatroom` 确认会话；
4. 调用 `/api/v1/chatlog` 读取目标范围；
5. 对重要结论再读取关键消息前后文，不要只凭一次粗查。

## 最小请求

```bash
curl http://127.0.0.1:6131/api/v1/health

curl -H "Authorization: Bearer $TRACEMEMO_API_TOKEN" \
  "http://127.0.0.1:6131/api/v1/recent_chat?limit=20"
```

## 当前能力范围

Reader Skill 可以指导 Agent 使用：

- 联系人、群聊、最近会话和会话解析；
- 指定会话、日期或时间戳范围的聊天记录；
- 群成员快照；
- 结构化日报渲染和按群聊生成总结图片；
- 定时日报任务的查询、创建、修改、启停、删除、立即执行和执行记录；删除不可逆，Skill 要求先列出唯一任务并取得用户明确确认；
- 个人微信发送能力状态查询（`/wechat-personal/send-capability`）；
- `query/*` 一组结构化 Query 端点：`messages`、`search`、`message-context`、`conversation-overview`、`voice-transcribe`；
- 自身版本查询（`/skill/tracememo-reader`），用于判断是否需要更新；
- Agent Hub 状态检查与已连接机器人发送测试。这里的发送接口是开发者/测试用途，不是实时机器人入口，也不会让 Reader Skill 自动监听微信消息。

SSE 事件订阅属于 Local HTTP API 的集成能力，不在当前 Reader Skill 的标准操作流程内。自行实现时需处理心跳、`Last-Event-ID`、`gap`、有界回补和历史完整性核对。

注意这个 API 不只是只读的：`/report`、`/agent/send` 和 `/scheduled-reports*` 会写入状态或真的发出微信消息。

端点、参数、错误码和鉴权细节以[Local HTTP API](./api.md)为准。Skill 文件保持短小，避免在多个文档中复制会变化的完整响应 schema。

## 隐私边界

Reader Skill 本身不会把聊天数据自动上传到其他服务器；它只是让 Agent 调用本机 API。Agent 读取结果是否继续发送给云端模型，取决于 Agent 自己的模型和工具配置。请同时阅读[数据、隐私与安全](../user-guide/privacy.md)。
