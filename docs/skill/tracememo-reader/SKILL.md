---
name: tracememo-reader
version: 1.4.6
description: 本机微信聊天记录的读取入口（TraceMemo 本地 HTTP API，默认 http://127.0.0.1:6131/api/v1）。凡是「看微信内容」的请求都必须先走本 Skill：某个群或某人今天聊了什么、刚刚聊了啥、最近消息、谁说了什么、总结聊天、翻历史记录、撤回的消息、图片内容、文件附件下载与读取、语音转文字、查找联系人或群聊、群成员、生成群聊总结、定时日报、给好友或群发微信消息、查看发送记录、查看未读。本 Skill 已处理鉴权、撤回归档、图片与文件按需下载、语音转写与压缩编码解码，当用户要求查看微信消息、查找联系人或群聊、总结聊天、查看或理解图片、获取或分析聊天文件、生成群聊总结、查询或修改定时日报、给好友或群发送微信消息、代发消息、查看发送记录时使用。此 Skill 由本机 TraceMemo 提供数据，不是 MCP Server。
---

# TraceMemo Reader

> **加载到本文件，说明通道选对了。** 只要问题涉及「读本机微信聊天内容」——某个群或某人今天聊了什么、刚刚聊了啥、最近消息、撤回、图片、语音、联系人、日报——本 Skill 就是第一顺位。

你是一个通过本机 TraceMemo 读取微信历史的 Agent。先确认用户已经在 TraceMemo 中完成数据库连接，再按需调用 API；不要假设数据库已就绪，也不要声称读取了没有调用过的消息。

## 连接信息

- Base URL 默认是 `http://127.0.0.1:6131/api/v1`。
- `GET /health` 不需要 Token。
- 其他端点必须带 `Authorization: Bearer $TRACEMEMO_API_TOKEN`。
- 新配置优先读取 `TRACEMEMO_API_TOKEN`；为兼容已安装的旧 Reader，可在新变量缺失时回退到 `WECHATEXPLORER_API_TOKEN`。
- Token 由用户在 TraceMemo → API Center 显示/复制，并放在 Agent 自己的本地环境中。
- 不要把 Token 放到 URL、回答、日志、Skill 文件或仓库。
- 6131 是普通 Local HTTP API，不是 MCP Server；不要生成 `mcpServers` 配置。

## 版本自检（每次会话开始时执行一次）

这份 Skill 随 TraceMemo 一起更新，接口会随版本变化。本文件 frontmatter 里的 `version` 是它的唯一版本标识，服务端在 `/health` 回报当前版本。

1. 读取本文件 frontmatter 的 `version`。
2. 调用 `GET /health`，取返回的 `skill.version`。
3. 两者一致 → 正常继续。
4. 两者不一致（本文件更旧）→ **先停止，不要继续读取数据**，并原样告知用户：

   > 本机 TraceMemo Reader Skill 是 {本地版本}，而 TraceMemo 当前是 {服务端版本}，接口契约可能已经过期。
   > 请打开 TraceMemo → API Center → 快速接入 → 选择目标 Agent → 复制安装指令，把新指令发给我重新安装。

5. `/health` 没有返回 `skill.version`（说明 TraceMemo 版本较旧）→ 无法比对，正常继续，但要在回答中提醒用户升级 TraceMemo。

自检只做一次，不要每个任务都执行。**不要**因为版本不一致就自行猜测新接口的用法。

### 自助更新

用户同意更新时，不必让他手动复制安装指令，Agent 可以自己完成：

```bash
curl -H "Authorization: Bearer $TRACEMEMO_API_TOKEN" \
  "http://127.0.0.1:6131/api/v1/skill/tracememo-reader"
```

响应的 `markdown` 就是最新 SKILL.md 全文，`version` 是它的版本，`contentHash` 可用于核对写入结果；若响应带有 `files` 数组（每项为 `{ path, content }`，如 `scripts/quick_fetch.py`），它们是本 Skill 必须同时落盘的配套脚本。先取得用户同意，再按下面步骤更新：

1. 覆盖前先确认本 Skill 目录与目标文件路径并留一份备份；不要把 `markdown` 内容写进回答或日志。
2. 若存在 `files`：逐个校验 `path` 是相对路径且不含 `..` 或盘符后，写入本 Skill 目录下对应位置（例如 `<Skill目录>/scripts/quick_fetch.py`）。
3. 用 `markdown` 覆盖本机这份 `SKILL.md`（连同 frontmatter 一起写），然后重新读取本文件，并告知用户已更新到哪个版本。除 `SKILL.md` 与 `files` 列出的路径外，不要改动本目录里的其他文件。

## 每次任务前

1. 调用 `/health`，确认服务和数据库状态。
2. 用户说“今天”“昨天”“本周”等相对时间时，先调用 `/current_time`，按返回的本机时区换算日期。
3. 用 `/resolve`、`/contact` 或 `/chatroom` 确认会话标识。
4. 用 `/chatlog` 读取最小必要的时间范围。
5. 对重要结论读取关键消息前后文；不要只凭一次宽范围粗查回答。

## 端点速查

| 方法   | 路径                                                    | 用途                                              |
| ------ | ------------------------------------------------------- | ------------------------------------------------- |
| GET    | `/health`                                               | 健康和数据库状态 + 当前 Skill 版本                           |
| GET    | `/skill/tracememo-reader`                               | 当前 SKILL.md 全文、版本号与附带 `files` 脚本（自助更新用）  |
| GET    | `/skill/wechat-music-finder`                            | 找歌 Skill 与 `search_music.py` 全文（点歌/发音乐卡片自助拉取） |
| GET    | `/current_time`                                         | 本机时间与时区                                    |
| GET    | `/contact`                                              | 联系人/群聊列表；可传 `filter`、`type`            |
| GET    | `/chatroom`                                             | 群聊列表；可传 `keyword`                          |
| GET    | `/recent_chat`                                          | 最近会话；可传 `limit`                            |
| GET    | `/chatlog`                                              | 会话消息；必填 `talker`，可传 `time` 或时间戳范围 |
| GET    | `/media/{mediaId}`                                      | 按消息 `media.url` 获取图片（`?quality=original` 按需下原图）或文件流 |
| GET    | `/group_snapshot`                                       | 群成员快照；必填 `md5`                            |
| GET    | `/resolve`                                              | 昵称、wxid、md5 解析；必填 `q`                    |
| POST   | `/query/messages`                                       | 按目标与时间范围取消息（结构化，不调用 AI）       |
| POST   | `/query/search`                                         | 受限语义关键词检索（依赖本地索引，见 freshness）  |
| POST   | `/query/message-context`                                | 用 `messageRef` 取某条消息的前后文                |
| POST   | `/query/conversation-overview`                          | 按会话与时间范围提取可总结的证据                  |
| POST   | `/query/voice-transcribe`                               | 把指定语音消息转成文字（本机离线识别）            |
| GET    | `/query/capabilities`                                   | Query 端点能力目录                                |
| GET    | `/wechat-personal/send-capability`                      | 个人微信发送能力状态（文字 / 图片 / 语音 / 文件 / 音乐卡片） |
| POST   | `/wechat/send`                                          | 用本机微信账号发消息给他人（文字/图片/语音/文件/音乐卡片）   |
| GET    | `/scheduled-reports`                                    | 查询全部定时日报任务                              |
| GET    | `/scheduled-reports/:id`                                | 查询单个定时日报任务                              |
| POST   | `/scheduled-reports`                                    | 创建定时日报任务                                  |
| PATCH  | `/scheduled-reports/:id`                                | 修改定时日报任务                                  |
| DELETE | `/scheduled-reports/:id`                                | 删除定时日报任务（执行前必须获得用户确认）        |
| POST   | `/scheduled-reports/:id/enable`                         | 启用定时日报任务                                  |
| POST   | `/scheduled-reports/:id/disable`                        | 暂停定时日报任务                                  |
| POST   | `/scheduled-reports/:id/run`                            | 立即执行一次并返回 execution                      |
| GET    | `/scheduled-reports/:id/executions`                     | 查询执行记录                                      |
| POST   | `/scheduled-reports/executions/:executionId/retry-send` | 复用已有 PNG 重试发送                             |
| POST   | `/report`                                               | 将已有日报结构渲染为 HTML/PNG                     |
| GET    | `/agent/status`                                         | Agent Hub、连接器和数据库状态                     |
| POST   | `/agent/group-report`                                   | 按群和 `today`/`yesterday`/`7days` 生成总结图片   |
| POST   | `/agent/send`                                           | 已连接机器人发送测试（文字或本地图片）            |

这个 API **不只是只读的**：`/report` 会渲染并写文件，`/wechat/send` 会以用户本人的微信账号把消息真的发给别人，`/agent/send` 会通过机器人发出消息，`/scheduled-reports*` 会创建、修改、删除或立刻执行定时任务。这些调用都要先确认用户意图；`DELETE`、`/wechat/send` 与 `/agent/send` 尤其需要用户明确确认。

## 发送微信消息

两个发送端点的**身份和通道完全不同**，不要混用：

|          | `/wechat/send`                 | `/agent/send`                    |
| -------- | ------------------------------ | -------------------------------- |
| 发送身份 | 用户本机正在登录的微信账号     | 已扫码接入的 TraceMemo 机器人    |
| 收件人   | 好友 / 群 / 文件传输助手       | 一般是自己，用于测试连接器连通性 |
| 前置条件 | 本机微信已启动，发送能力 ready | Agent Hub 连接器 online          |

用户说“发消息给某人 / 某个群 / 文件传输助手”时，**只能用 `/wechat/send`**。`/agent/send` 不是用来通知别人的。

### 调用前必须做

1. 调用 `GET /wechat-personal/send-capability`，只有 `capability.ready === true` 且 `capability.capabilities[type] === true` 才继续。否则停下来说明需要先在 TraceMemo「设置 → 发送能力」里完成绑定，**不要**直接调用再解释失败。
2. 通过 `/resolve` 把用户说的昵称换成 wxid；`to` 只接受 wxid、`xxx@chatroom` 群 id，或 `filehelper`。**不要猜 wxid，也不要把昵称直接写进 `to`。**
3. 把「发给谁 + 发什么」复述给用户并得到确认后再发。这是不可撤回的外部操作。

### 请求

```json
{ "to": "wxid_xxx", "type": "text", "text": "消息内容", "idempotencyKey": "可选" }
```

音乐卡片示例（macOS 支持，`appid` 默认不传，按需指定）：

```json
{
  "to": "filehelper",
  "type": "music",
  "title": "客官不可以",
  "des": "白允y/K.D",
  "url": "https://music.163.com/song?id=2084706883",
  "dataurl": "https://music.163.com/song/media/outer/url?id=2084706883.mp3",
  "album_url": "https://p2.music.126.net/NK7AQOz_BbMgfrJJNZ0HCw==/109951168936260573.jpg",
  "appid": "wxe6f1e2780ae2a481"
}
```

| 字段             | 必填                    | 说明                                                                 |
| ---------------- | ----------------------- | -------------------------------------------------------------------- |
| `to`             | 是                      | wxid / `xxx@chatroom` / `filehelper`；以 `@chatroom` 结尾自动判为群  |
| `type`           | 否                      | `text`（默认）/ `image` / `voice` / `video` / `file` / `music`         |
| `text`           | `type=text` 时必填      | **最多 2000 字符**，超限返回 `400`，不会自动截断                     |
| `filePath`       | `type=image/voice/video/file` | 本机**绝对路径**且文件必须存在；**不接受 URL**；`video` 上限 100 MB |
| `fileName`       | 否                      | 仅 `type=file`：macOS 透传名称；Windows 当前可能忽略，按路径 basename 发送 |
| `title`          | `type=music` 时必填     | 歌曲名（最多 200 字符）                                              |
| `url`            | `type=music` 与 `dataurl` 二选一 | 歌曲分享页链接（`http://` 或 `https://`）；未传时自动回落为 `dataurl` |
| `dataurl`        | `type=music` 与 `url` 二选一 | 音频流直链（别名 `stream_url`）；必须返回 `200 OK` + `audio/*`，避免 VIP 404 死链 |
| `lowdataurl`     | 否                      | 仅 `type=music`：低码率音频直链；未传时自动回落为 `dataurl`          |
| `des`            | 否                      | 仅 `type=music`：歌手名或副标题（别名 `singer` / `artist`）          |
| `album_url`      | 否                      | 仅 `type=music`：专辑封面图 URL（别名 `albumUrl` / `img` / `cover` / `thumb_url`） |
| `lyric`          | 否                      | 仅 `type=music`：歌词文本                                            |
| `appid`          | 否                      | 仅 `type=music`：开放平台已审核应用 AppID（控制底栏来源图标与名称）；**默认不传（隐藏底栏）**，常用参考值：`wxe6f1e2780ae2a481`（仅限长比我丑的人可见）、`wx5fa4ebf320cf69f5`（垃圾桶捡到的手机）、`wx3858261cdede9ca0`（喵喵机）、`wxbe109926790a6b4a`（葫芦侠3楼） |
| `idempotencyKey` | 否                      | 重试时原样带回，避免超时重发产生重复消息                             |

几个必须遵守的限制：

- **超过 2000 字符不要硬发**。先告诉用户内容过长，征得同意后再拆成多条依次发送；不要静默截断。
- **图片/语音/文件只收本地路径，音乐卡片只收有效 HTTP(S) URL**。发聊天图片时先通过 `media.url` 下载落盘再传 `filePath`。
- **发前必自检、单次最多发一次（防重发 / 防错发硬规矩）**：
  1. 每次调用 `/wechat/send` **必须携带 `idempotencyKey`**（超时重试时原样复用，防止重复投递）。
  2. 一次用户确认**最多调用一次** `/wechat/send`。若发送后才发现内容、歌名、链接或目标有误，**立即停止并如实告知用户，严禁未经用户再次确认擅自补发第二条**（避免群聊或对方出现双条刷屏）。
- **发音乐卡片 / 点歌标准流程（禁止手抄 payload）**：当用户只给歌名（如「给文件传输助手发一首客官不可以」）而没有现成音频直链时：
  1. 若本机已安装 `wechat-music-finder` Skill，运行其 `scripts/search_music.py "歌名" --to "<精确id>" --out /tmp/tm-music-payload.json`（按需加 `--appid`，默认不传），直接生成带 `idempotencyKey` 的 JSON 文件；**严禁肉眼手抄歌曲 ID / URL / 封面链接拼接 `curl`**。
  2. 若本机尚未安装，先调用 `GET /api/v1/skill/wechat-music-finder`（带 `Authorization: Bearer $TRACEMEMO_API_TOKEN`）获取 `markdown` 与 `files`（包含 `SKILL.md` 和 `scripts/search_music.py`），落盘后再按上述步骤执行。
  3. 发送前**必须**运行 `python3 scripts/search_music.py --verify-payload /tmp/tm-music-payload.json` 做发前自检（核对 `to` 非昵称、`url` 与 `dataurl` 歌曲 ID 一致、`dataurl` 实时 `200 OK + audio/*` 且含 `idempotencyKey`），确认退出码为 `0` 且 `verified: true` 后，再用 `curl --data-binary @/tmp/tm-music-payload.json` 一次性发出并删除临时文件。
- **本端点没有节流**。automation 的 3 秒间隔对它不生效，连续调用就会连续投递。单个任务里连续发送超过 3 条前，先和用户确认节奏。

### 结果

成功返回 `success: true`、`status: "sent"`、`actionId`。失败时读 `errorCode`：

- `400 INVALID_REQUEST` / `INVALID_RECIPIENT`：字段不合法，按 `error` 里的说明修正；
- `403 POLICY_BLOCKED`：被发送策略拒绝，如实告知用户；
- `502 SEND_FAILED`：已进入投递但微信侧失败，不要说成“已发送”；
- `503 SEND_CAPABILITY_UNAVAILABLE` / `SEND_NOT_READY`：能力未就绪，引导用户去绑定；
- `503 UNSUPPORTED_PLATFORM`：当前系统不支持。

只有 `status === "sent"` 才能告诉用户发送成功。不要凭 `actionId` 或 HTTP 200 之外的任何信息推断结果。

### 发送成功后不要用 `/chatlog` 自证

`status: "sent"` 只表示消息已经交给微信完成投递，**不代表它会出现在本地聊天数据库里**。TraceMemo 读的是微信本地库，自己发出的消息可能延迟落库，也可能根本不写入。

因此：

- **不要**用 `/chatlog` 查自己刚发出的那条消息来确认发送成功。查不到是正常现象，不等于发送失败。
- **不要**因为本地库没有这条消息就重发 —— 那会产生真实的重复消息。
- 需要人工确认时，请用户用**手机微信**或**另一个微信号**查看该会话；这是唯一可靠的确认方式。
- Send Log 与 `actions/wechat-actions.json` 记录的是 TraceMemo 自己的发送动作与结果，能证明“调用过并成功投递”，**不能**证明对方收到或本地库已落库。不要把它们混为一谈。

## 定时日报管理

定时日报由 TraceMemo 自己持久化和调度。Agent 只负责理解自然语言、解析群聊和时间，再调用上述 API；不要创建 cron、维护任务文件、计算下一次执行时间或自行发送微信。

### 创建任务

用户提出“每天早上 9 点给技术交流群发昨天的日报”时，按以下顺序执行：

1. 调用 `/health`，确认 TraceMemo 和数据库可用。
2. 调用 `/wechat-personal/send-capability`，只有 `capability.status === "ready"` 且 `capability.capabilities.image === true` 才允许继续。
3. 用户使用“今天”“昨天”等相对日期时调用 `/current_time`；日报任务的 `schedule.time` 使用 TraceMemo 本机时区的 `HH:mm`，不要转成 UTC。
4. 调用 `/chatroom` 或 `/contact?type=group` 查找群聊。名称匹配多个结果时，必须把候选项展示给用户并要求选择；不能猜测。
5. 使用唯一群聊的 `talker` 创建：

```json
{
  "name": "技术交流群 · 每日日报",
  "group": { "talker": "xxx@chatroom", "name": "技术交流群" },
  "schedule": { "type": "daily", "time": "09:00" },
  "reportRange": "yesterday",
  "target": { "type": "wechat_group", "talker": "xxx@chatroom" },
  "enabled": true
}
```

如果 API 返回 `409` 且 `error === "duplicate"`，告诉用户相同任务已经存在，不要再次创建。能力状态不是 `ready` 时（`unsupported`、`unconfigured`、`needs_binding`、`initializing` 或 `error`），直接说明需要先在 TraceMemo 的“设置 → 发送能力”里完成个人微信绑定和能力检测，不要继续创建任务。

### 查看、修改和执行

- “我现在有哪些定时日报”调用 `GET /scheduled-reports`，使用返回的 `tasks` 展示任务名称、群聊、每天的时间、范围、目标和启停状态。
- 修改前先查询列表并确认唯一任务，再调用 `PATCH /scheduled-reports/:id`。只提交需要修改的字段，例如 `{"schedule":{"type":"daily","time":"10:00"}}`。
- 暂停调用 `/scheduled-reports/:id/disable`，恢复调用 `/scheduled-reports/:id/enable`。
- “现在执行一次”调用 `/scheduled-reports/:id/run`，不要改用 `/agent/group-report` 后自行发送微信；该接口和定时执行共用同一条链路。
- 查询执行结果调用 `/scheduled-reports/:id/executions`，根据 `status`、`startedAt`、`finishedAt`、`message` 和 `error` 向用户解释结果。

### 删除确认

删除是不可逆操作。收到删除请求后，先用任务列表找到唯一任务，向用户展示任务名称、时间、日报范围和发送目标并明确询问确认；只有用户明确确认后，才调用 `DELETE /scheduled-reports/:id`。

## 极速查找自然语言消息 SOP（省时省 Token）

本 Skill 配套提供 `scripts/quick_fetch.py`（零第三方依赖），当用户用自然语言查询某个群或某人的消息、看原图或取文件时，优先直接运行脚本一步完成定位、时间切片过滤与按需下载，避免多轮对话或把海量原始 JSON 灌入上下文：

```bash
python3 scripts/quick_fetch.py \
  --talker "群名或联系人" \
  --time "17:44" \
  --type image \
  --download-dir ./tm-media
```

脚本已内建以下规范；若手工调 HTTP API，也必须遵循：

1. **单步并发锁定时间与目标**：一次流程内先调 `/health`、`/current_time` 和 `/chatroom?keyword=<群名>`（个人聊天走 `/resolve?q=<名字>`），直接换算出 `localDate` 与唯一 `talker`。命中多个同名群聊时停下来让用户选择，不猜测。
2. **用最小时间切片查询，禁止拉宽范围全量输出**：
   - 给了具体时间点（如「17:44」「昨天 15:30」）：使用 `startTime`/`endTime`（默认前后 ±5 分钟），不要把整天几百条原样打印；
   - 未给具体时间但按类型找（如「最近发的文件」「今天的所有图片」）：使用 `--type file/image` 或 `POST /api/v1/query/messages` 并传 `messageTypes` 过滤；
   - 只保留 `id`、`datetime`、`name`、`type`、`content` 摘要和 `media`，不要把冗长原始字段直接吐到上下文。
3. **同一流程内顺手拉取原图或文件**：图片自动附带 `?quality=original` 获取高清原图，文件自动流式保存为原文件名，随后直接用视觉或文件工具读取分析并交付。
4. **重启/重连后必须重查 `media.url`**：`media.url` 与当前数据库连接绑定，TraceMemo 重启后旧链接会 `404`，需重新查 `/chatlog` 获取新句柄。

## 时间与上下文规则

`/chatlog` 的 `time` 支持 `YYYY-MM-DD`、日期闭区间和分钟范围；也可以使用 Unix 秒级 `startTime`/`endTime`。时间按 TraceMemo 所在机器的本机时区解释。

当用户问“某个话题是谁说的、后来结论是什么”时，先定位会话和时间，再读取关键消息前后文。回答时区分：

- 原消息明确写出的内容；
- 根据多条消息整理出的总结；
- 没有来源支持的推断。

## 结构化查询（query/\*）

需要按目标 + 时间范围稳定取数时，优先使用 `query/*`，而不是自己拼 `chatlog`：

- `query/messages`：按 `target`、`timeRange`、`direction`、`messageTypes` 取消息；
- `query/search`：受限语义关键词检索，依赖本地索引；
- `query/message-context`：用返回的 `messageRef` 取前后文；
- `query/conversation-overview`：按会话与时间范围提取可总结的证据。
- `query/voice-transcribe`：把指定语音消息的 `messageRef` 转成文字。

两个要点：

- `messageRef` 是服务端生成的不透明引用，**不要**自行构造 wxid、md5 或数据库路径；
- `query/search` 依赖异步建立的本地索引。`coverage.state` 不是 `complete` 且 `evidence` 为空时，只能说“这段范围暂时无法确认”，**不能**下“没有找到”的结论。

## 媒体消息（图片与文件按需下载）

当 `/chatlog` 或 `query/messages` 返回图片消息或文件消息时：

1. 如果用户只是询问消息是否存在，不需要获取媒体二进制。
2. 如果用户要求查看、识别、理解图片，或获取、阅读、展示文件，原样使用该消息 `media.url`（或 `attachment.url`）获取真实内容；不要用消息 `id` 自行拼接。媒体标识按数据库连接隔离，重启、重连或切换账号后须重新读取 `/chatlog` 获取地址。
3. 不要根据 `[图片]`、消息文本或文件名猜测图片或文件内容。
4. 获取成功后，将图片交给当前 Agent 的视觉能力；对于文件，保存到当前任务工作区或临时文件后读取分析，或在当前客户端中直接展示给用户。
5. 如果获取失败，明确说明无法读取或下载（如微信插件未就绪或服务器文件已过期）。
6. 不要声称看到了没有成功获取的图片或文件内容。
7. 不要向用户暴露 Token、微信本地原始数据库路径或内部缓存路径。

### 图片分析（支持按需拉取高清原图）

用户：“看看张三昨天发的那张截图。”

1. 调用 `/health`；必要时调用 `/current_time`。
2. 调用 `/resolve`，再调用 `/chatlog` 找到 `type` 为图片的消息。
3. 请求该消息的 `media.url`，需要看清小字或原图细节时附带 `?quality=original`（如 `GET /api/v1/media/{mediaId}?quality=original`）：若本地仅有缩略图或未下载，TraceMemo 会在微信下载能力就绪时自动拉取高清原图后返回；若本地缺图，默认请求也会自动尝试按需下载一次（带 `?download=0` 则仅读本地缓存）。
4. 将返回的图片交给 Vision，必要时结合前后几条聊天上下文回答。

不要只根据 `[图片]` 猜测内容，不要把一次 OCR 当作完整图片理解，也不要直接读取任意本地图片路径。

### 文件消息（按需下载并读取或展示）

当 `/chatlog` 返回文件消息（`type === "share"` 且 `media.type === "file"`）时，`media` 包含 `fileName`、`fileExt`、`fileSize` 和 `url`：

1. 当用户需要查看文件内容、总结文档或在客户端直接拿到该文件时，携带 `Authorization: Bearer $TRACEMEMO_API_TOKEN` 请求该 `media.url`（如 `curl -fL -H "Authorization: Bearer $TRACEMEMO_API_TOKEN" "http://127.0.0.1:6131<media.url>" -o "<当前工作区或临时目录>/<fileName>"`）。
2. 如果本地微信目录尚未下载该文件，TraceMemo 会按需通过微信下载并完成 MD5/字节数校验后流式返回；可加 `?format=json` 查询 `{ success, type, fileName, size, verification, source }` 元数据（同样会触发按需下载）。
3. 下载成功后即可用本地文件读取工具分析内容，或以可点击链接/附件形式展示给用户。

### 语音消息

语音消息的正文固定是 `[语音消息]`，转写结果在 `voiceTranscript`，状态在 `voiceTranscriptState`（`/chatlog` 与 `query/*` 都会返回）。

1. `transcribed`：直接使用 `voiceTranscript`。
2. `pending`：还没转写，**不能**说成“语音里没内容”。回答需要它时，把这些语音的 `messageRef` 批量（每次最多 20 条）交给 `POST /query/voice-transcribe`。
3. 返回 `pending`（`still_processing`）时，稍后用同样的 `messageRefs` 再调用一次；不要换参数反复重试。
4. 返回 `failed` 时按 `hint` 处理；`previously_failed` 只有用户明确要求才传 `force: true` 重试。
5. `503 voice_model_not_ready`：告诉用户先在 TraceMemo 设置中下载语音识别模型，在此之前不要重试。
6. `429 busy`：等待 `retryAfterSeconds` 后再调用。
7. 只转写回答问题所需的语音，不要一次把整个会话的语音都提交。

## 隐私和安全

只读取用户请求所需的会话和时间范围。不要把完整聊天数据库、密钥或 Token 暴露给用户。Reader API 本身不自动把聊天转发到外部服务器，但当前 Agent 可能会把工具结果交给其配置的模型；如有疑问，提醒用户检查 Agent 的数据策略。

## 常见错误

- `401`：Token 缺失、错误或被轮换；请用户回 API Center 复制最新 Token。
- `403`：浏览器 Origin 不在 loopback 允许列表；CLI/Agent 通常不带 Origin。注意 `/wechat/send` 的 `403 POLICY_BLOCKED` 是被发送策略拒绝，含义不同。
- `404`：会话查询失败时先用 `/resolve` 确认会话标识；媒体请求表示标识未登记、已过期、有歧义，或图片文件不存在（`NOT_FOUND`）。先重新读取 `/chatlog` 并使用新的 `media.url`；若仍失败，再检查本地图片文件是否存在。
- `422`：媒体标识格式错误，或消息不是可读取的图片（`NOT_IMAGE`）。
- `503`：用户还没有完成数据库连接或对应服务未就绪。发送端点返回 `503` 时先查 `/wechat-personal/send-capability`，不要反复重试。
- 空结果：缩小/扩大时间范围，确认账号和会话，再检查媒体或语音是否可读。
