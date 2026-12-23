---
name: wechat-music-finder
version: 1.1.0
description: 搜索可直链播放的歌曲并生成、校验微信音乐卡片 payload（title、des、url、dataurl、album_url、idempotencyKey），过滤掉 VIP 404 死链，直接配合 TraceMemo 本地 HTTP API（POST /api/v1/wechat/send，type=music）安全发送可播放音乐卡片。当用户说「找歌」「点歌」「搜一首歌」「给 XX 发一首 XX」「发音乐卡片」时使用。
---

# WeChat Music Finder（微信点歌 / 找歌助手）

专门用于把自然语言歌名（例如「客官不可以」「一生回味一面」「陈奕迅 一丝不挂」）解析成**经过真实音频流校验、可直接播放**的微信音乐卡片 JSON 载荷，防止 VIP 404 死链、人工手抄抄错歌曲 ID 或重复发送。

## 发送硬红线（必须全部遵守）

1. **严禁手抄 URL、歌曲 ID 或封面链接**：绝不允许把脚本输出用肉眼抄写进 `curl -d '{...}'`（极易抄错歌曲 ID 导致发废卡）。必须使用 `--out <json文件>` 直接落盘生成 `send_payload`，再用 `curl --data-binary @<json文件>` 原样发送。
2. **发送前必须跑一次 `--verify-payload` 自检**：只有自检返回 `verified: true`（退出码 `0`），才允许调用发送接口。自检会强制核对 `to` 非昵称、`type === "music"`、`url` 与 `dataurl` 歌曲 ID 一致、`idempotencyKey` 存在，并实时 `HEAD` 复验 `dataurl` 返回 `200 OK` + `audio/*`。
3. **一次用户确认最多发送一次，严禁擅自补发第二条**：
   - `send_payload` 会自动附带 `idempotencyKey`，超时或网络异常重试时必须复用同一个 JSON 文件（保留相同 `idempotencyKey`）。
   - 如果发出去之后才发现选错版本或参数有误，**立即停止并如实告知用户**，**绝对不要**未经用户再次明确同意就自行重发/补发第二条，避免群聊或好友窗口出现双条重复卡片。
4. **选歌优先原版 / 常规人声版**：除非用户明确指定 DJ / 3D 环绕 / 伴奏 / 演奏版，脚本会自动将变体降权，优先把常规人声版排在 `best`。若原唱受 VIP 限制被过滤，必须向用户说明本次选用的是可播替代版本并列出 `title` 与 `des`。

## 标准工作流（4 步，不可跳过）

### 第 1 步：确定精确目标会话 ID

通过 `tracememo-reader` 的 `/resolve` 或 `/chatroom` 获取精确的 `to`（wxid、`xxx@chatroom` 或 `filehelper`）。存在同名群或相近群名时必须让用户确认，不得猜测。

### 第 2 步：搜歌并直接落盘生成 payload

运行本 Skill 自带脚本（仅使用 Python 3 标准库，无需安装依赖），直接把校验通过的载荷写入临时 JSON 文件：

```bash
python3 scripts/search_music.py "一生回味一面" \
  --to "filehelper" \
  --out /tmp/tm-music-payload.json
```

如用户明确要求带底栏来源，按需加上 `--appid "wxe6f1e2780ae2a481"`（**默认不传**）。如需选第 2 个候选可传 `--pick 1`。

常用参数：

| 参数 | 说明 |
| --- | --- |
| `--to TARGET` | 接收者精确 ID（`filehelper` / `xxx@chatroom` / wxid） |
| `--appid APPID` | 可选：开放平台 AppID（**默认不传**，不显示底栏） |
| `--out FILE` | 必用：将最终 `send_payload`（含自动生成的 `idempotencyKey`）直接写入文件，禁止手抄 |
| `--pick N` | 选用 `candidates[N]`（默认 `0` 即排序后的 `best`） |
| `--limit N` | 搜索候选数量（1-20，默认 10） |
| `--all` | 同时输出被过滤的不可播候选（如 VIP 原唱），便于说明原因 |

### 第 3 步：发前强制自检

在调用发送接口前，必须执行一次发前自检并检查输出的 `summary`（核对目标 `to`、歌名 `title`、歌手 `des`、`appid` 与 `stream_check.playable === true`）：

```bash
python3 scripts/search_music.py --verify-payload /tmp/tm-music-payload.json
```

退出码非 `0` 时**立即停止发送**，按 `errors` 列表修正后重新自检。

### 第 4 步：原样发送并清理临时文件

经用户确认「发给谁 + 哪首歌（含歌手/版本）」后，**只调用一次** TraceMemo 本地发送接口，并用 `--data-binary @<file>` 直接提交校验通过的文件，绝不手工拼接 JSON：

```bash
curl --noproxy '*' -s -X POST http://127.0.0.1:6131/api/v1/wechat/send \
  -H "Authorization: Bearer $TRACEMEMO_API_TOKEN" \
  -H "Content-Type: application/json" \
  --data-binary @/tmp/tm-music-payload.json
rm -f /tmp/tm-music-payload.json
```

## 可选 `appid` 参考值（默认不传）

底层接口**默认不写 `appid`**（不显示卡片底栏）。仅当用户希望展示来源底栏时，按需传入：

| `appid` | 卡片底栏展示名称 | 说明 |
| --- | --- | --- |
| 不传 | 隐藏底栏 | 默认推荐 |
| `wxe6f1e2780ae2a481` | 仅限长比我丑的人可见 | 手机端透底黑图标，macOS 4.x 衬黑底 |
| `wx5fa4ebf320cf69f5` | 垃圾桶捡到的手机 | 手机端透底黑图标，macOS 4.x 衬黑底 |
| `wx3858261cdede9ca0` | 喵喵机 | 彩色图标，双端显示一致 |
| `wxbe109926790a6b4a` | 葫芦侠3楼 | 彩色图标，双端显示一致 |
