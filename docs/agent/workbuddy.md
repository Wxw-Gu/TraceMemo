# WorkBuddy 消息任务接入

启用后，TraceMemo 可将允许会话中以指定前缀开头的消息作为任务提交给 WorkBuddy Local Assistant，并在本机记录投递状态和回复。默认关闭；空的会话白名单表示不从任何会话触发。

## 配置

在 TraceMemo 的 userData 目录创建 `workbuddy-agent.json`，只放非敏感设置：

```json
{
  "enabled": true,
  "allowedConversations": ["<conversation-md5>"],
  "commandPrefix": "/ai"
}
```

消息需要以 `/ai` 开头并跟随空白，或整条消息仅为 `/ai`。只把明确加入 `allowedConversations` 的会话纳入处理。可在 WorkBuddy 对接信息中确认会话标识；不要把群名当作 md5。

凭证只从 TraceMemo 进程环境读取，不写入配置文件或仓库：

- `TRACEMEMO_WORKBUDDY_ACCESS_TOKEN`，或
- `TRACEMEMO_WORKBUDDY_REFRESH_TOKEN`、`TRACEMEMO_WORKBUDDY_CLIENT_ID`、`TRACEMEMO_WORKBUDDY_CLIENT_SECRET`。

`baseUrl`、网络超时和轮询时长等可选设置也放入 `workbuddy-agent.json`。完整默认值与约束见[配置定义](../../src/main/services/agent-task-config.ts)；开发者文档不包含任何真实凭证。

## 数据边界

符合条件的消息正文会离开本机并提交给 WorkBuddy。是否继续调用模型、由 WorkBuddy 保存多久以及谁能访问任务结果，取决于 WorkBuddy 账户、服务和组织策略。任务状态与回复保存在本机；Local HTTP API 的 `GET /api/v1/agent-tasks` 可读取任务列表，但该接口本身不配置或启用 WorkBuddy。

Reader Skill 与这里的消息触发方向不同：Reader Skill 由外部 Agent 主动查询 TraceMemo；WorkBuddy 接入由 TraceMemo 按本机规则主动提交任务。两者都不等于 Agent Hub。
