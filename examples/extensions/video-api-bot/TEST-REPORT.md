# 验收记录

## 环境

- TraceMemo `2.7.0`（Electron `43.1.0`，macOS arm64），构建产物来自 `electron-vite build`
- 隔离档案：`WXE_USER_DATA` 指向临时目录，只复制必要的设置、模型凭据与数据库密钥；不复制扩展、扩展数据、检索索引与连接器
- 扩展以 `source: "directory"` 注册，权限全部授予；`TRACEMEMO_READ_ONLY=1`，开启远程调试
- 微信账号：已登录，数据库可读；扩展页面的「自己」目标在学到 `accountId` 前保持禁用

## 自动化测试

```bash
node --test 'tests/*.test.mjs'
```

结果：`145` 通过，`0` 失败。`tests/package.test.mjs` 用 `node:vm` 对 `lib/**/*.js`、`background/index.js`、`ui/**/*.js` 做严格解析，并校验 manifest 的 id / 权限 / 页面 id / action id 与页面调用一一对应。

## 地址模板实测

验收时在配置页填入一个自建 HTTPS 接口的地址模板，按分类参数发起请求：

| 输入 | 状态 | content-type | 大小 | Location | 文件头 |
| --- | --- | --- | --- | --- | --- |
| 命中分类 | `HTTP/2 200` | `video/mp4` | 数百 KB 至数 MB（每次随机取一条） | 无 | `ftypisom` |
| 分类参数不存在 | `HTTP/2 503` | `text/plain;charset=UTF-8` | 72 B | 无 | 正文为接口的错误说明 |

响应为分块传输、无 `content-length`。5xx 会按上限重试 2 次（800 ms、2400 ms）后停止，并把清洗后的说明写入记录。三种返回形态（直接二进制 / 302 / JSON 包裹地址）由 `tests/video-provider.test.mjs` 用本地 fixture server 覆盖。

## 页面验收（CDP 驱动）

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 一级导航出现「趣味视频」并可打开 | 通过 | 导航项渲染、`tm-extension://com.example.video-api-bot/ui/index.html` 加载 |
| 三个 Tab 浅色 / 深色 | 通过 | `overview-light.png`、`categories-light.png`、`records-light.png`、`overview-dark.png`、`categories-dark.png`、`records-dark.png` |
| 连通性测试 | 通过 | `HTTP 200 · video/mp4`、读取 256.0 KB（截断）、0 次重定向、参数 `汉服系列` |
| 获取视频（不发送） | 通过 | 落盘 `cache/video-<时间戳>-<随机>.mp4`，体积与接口响应长度一致，`video/mp4`，`file` 识别为 ISO Media MP4，SHA-256 与接口响应一致，返回形态 `binary` |
| 模拟触发 | 通过 | `汉服` → `判定：会触发（OK）`；`想看汉服` → `不会触发（NO_MATCH）` |
| 测试发送 | 通过 | 手填接口地址模板后，测试关键词「汉服」→ 真实取片 2.24 MB → 发送到文件传输助手，记录状态 `sent` |
| 运行记录写入 / 筛选 / 清空 | 通过 | 清空前「已获取」筛选剩 2 条；清空后显示「暂无记录」与「记录已清空」；重新生成 1 条 `fetched` 与 2 条 `test`，分页显示「第 1/1 页 · 共 3 条」 |
| 群聊多选与芯片 | 通过 | 保存后重新加载仍显示 `fixture-room@chatroom` 芯片，可移除 |

## 零发送证明

- 存储中的 `records` 只有 `test` 与 `fetched`，没有任何 `sent` / `pending` 记录；`pending` 队列为 0。
- `rate.hourCount = 0`，即 Gateway 成功发送计数从未累加。
- 测试发送到文件传输助手：真实调用 `tm.wechat.send`，记录状态 `sent`（2,236,465 B，custom 模板来源）。
- 进程以 `TRACEMEMO_READ_ONLY=1` 启动，主程序自身跳过自动化消息处理。

## 未覆盖项

- 真实群消息里的「@我 + 触发关键词」链路：隔离环境内收到的群消息 `mentions = 0`，没有构造出真实 @ 事件；该判定由 `tests/trigger.test.mjs` 覆盖。
- 未审核分类进入待确认、二次确认后才发送：由 `tests/delivery.test.mjs` 与后台 `confirmPending` 覆盖，页面侧只验证了空队列与手动测试发送，未产生真实待确认项。
- Gateway 的成功发送回执：验收全程未发送，`sent` 分支仅在单元测试中模拟。
- 多页分页：页面最多验证了 3 条记录（1 页），页码与截断逻辑由 `tests/records.test.mjs` 覆盖。
- 扩展在真实群聊里持续运行的表现（长时间冷却、队列拥塞）未做压力测试。

## 已知限制

- `capabilities` 不含当前登录账号身份，「发送给自己」在收到第一条真实消息前不可用；页面如实显示「暂不可用：还没识别到账号」。
- 群聊名称来自 `contacts.listGroups`，未在通讯录中的会话只显示 `xxx@chatroom` 原始 id。
- 宿主发送通道只接受 `.mp4` / `.mov` / `.m4v`，WebM 会在下载前拒绝。
