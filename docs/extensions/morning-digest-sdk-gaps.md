# 自定义 AI 晨报：宿主 SDK 缺口与最小方案

扩展「自定义 AI 晨报」(`examples/extensions/morning-digest`) 在不绕过扩展架构的前提下，有两处需求当前宿主接口无法完整覆盖。本文记录缺口、扩展侧的过渡做法，以及建议的最小宿主改动。扩展侧**没有**自建调度器，也没有使用内部 IPC。

## 缺口 1：定时触发器无法调用扩展动作

### 现状

- `AutomationTriggerType` 只有 `'message'`（`src/shared/automation.ts`）。
- `extensionAction` 只能挂在 `daily_report` 规则的动作链上，该规则由消息触发（`@我生成日报`）。
- `scheduled_report` 是固定形态的官方定时日报，没有动作链，不能挂 `extensionAction`。

结果：扩展可以注册 `morning-digest.run-task` 动作，并由已有的消息驱动规则触发；当前仍没有独立、通用的宿主定时机制调用任意扩展动作。晨报也可以由用户手动生成，不要把消息驱动动作等同于通用定时调度。

### 扩展侧过渡做法

- 任务保存 `schedule`（每日时间 / 每周几天 / 时间范围 / 自动发送），后台只做纯计算：`computeNextRunAt`、`slotKey`。
- `ledger.json` 记录 `taskId → slotKey`，保证同一周期幂等。
- 页面明示「宿主暂无定时触发能力，当前仅手动 / 消息规则触发」。

### 最小宿主方案

在 `AutomationTriggerType` 增加 `'schedule'`，并让 `scheduled_report` 或新规则类型支持 `actions: [{ type: 'extensionAction', extensionId, actionId, args }]`：

1. 规则里允许把「日报配置」替换为「动作链」，两者互斥。
2. 调度器到点后执行动作链，`args` 固定为 `{ taskId, slotKey }`，其中 `slotKey = '<规则 id>:<yyyy-MM-dd>:<hh:mm>'`。
3. 动作执行仍走现有 `automation.action` 权限与 15 秒超时；扩展侧已按 job 模型实现「立即返回 jobId，后台继续」，超时不影响生成。
4. 自动化动作响应中允许携带 `jobId`，便于宿主在运行记录里展示进度链接。

此方案不新增 IPC 通道，不暴露底层服务，只扩展已有的规则模型。

## 缺口 2：`capabilities.get` 不暴露当前登录账号

### 现状

- `extension-service` 内部有 `getAccountId()`（基于 `getSelfAccountInfo()`），但未进入 `capabilities.get` 的快照。
- `contacts.listGroups` 不返回「自己」。

结果：发送目标「自己」在扩展侧无法解析为 wxid。

### 扩展侧过渡做法

- `lib/send.js` 在 `caps.self && caps.self.wxid` 存在时才允许选择「自己」，否则返回 `SELF_IDENTITY_UNAVAILABLE`，页面上禁用该选项并说明原因。
- 文件传输助手走协议固定 username `filehelper`，不依赖此缺口。

### 最小宿主方案

`capabilities.get` 返回值增加：

```json
{ "self": { "wxid": "…", "nickname": "…" } }
```

该字段受 `contacts.list` 权限控制（已拥有该权限的扩展可见），不新增权限项。扩展读取方式已经是前向兼容的，宿主补上字段后无需升级扩展。

## 缺口 3（次要）：页面无保存对话框

### 现状

扩展页面运行在 `tm-extension://` + `sandbox="allow-scripts"` iframe 中，无法调用 `window.showSaveFilePicker` 或宿主的保存对话框。

### 扩展侧过渡做法

`exportDigest` 把 PNG 复制到扩展私有目录的 `exports/<digestId>/`，页面展示完整路径，用户自行取用。

### 最小宿主方案

页面桥白名单增加 `dialog.saveFile({ suggestedName, sourcePath })`，由宿主弹出原生保存对话框并把文件复制到用户选择的路径。仅允许源路径在扩展 `dataDir` 内。

## 不做的事

- 不自建调度器（`setInterval` 轮询 `computeNextRunAt`）：宿主重启、休眠、多实例下会重复或漏发，且绕过宿主的运行记录与审计。
- 不通过内部 IPC 或直接访问 `extension-service` 拿 `getAccountId()`。
- 不在扩展内缓存 wxid 以规避身份校验。
