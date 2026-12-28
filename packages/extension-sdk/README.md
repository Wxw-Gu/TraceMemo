# @tracememo/extension-sdk

TraceMemo 扩展 SDK v1 的**类型定义**。运行期不需要安装或打包这个包：宿主在扩展后台进程里注入全局 `tm`。

## 用法

把 `index.d.ts` 复制进扩展仓库（或作为 devDependency），然后：

```ts
import type { TraceMemoApi } from './extension-sdk'

module.exports = function activate(tm: TraceMemoApi): void {
  tm.events.on('message.received', async (event) => {
    if (event.isSelf || event.type !== 'text') return
    if (!event.text?.includes('你好')) return
    await tm.wechat.send({ to: event.conversationId, text: '你好呀！', dedupeKey: event.eventId })
  })
}
```

## 约定

- 所有能力都要在 `manifest.json` 里声明权限；未声明的调用返回 `PERMISSION_DENIED`。
- 后台是**独立 Node 子进程**，不是强沙箱：安装即表示信任该扩展代码。
- 页面运行在 `sandbox="allow-scripts"` 的 iframe 里，只能通过 postMessage 调用
  `storage.*` / `capabilities.get` / `extension.info`，不能发送微信消息。
- 发送永远经过宿主 Gateway：权限、授权校验、限流、审计与幂等都在宿主侧执行。

## 只读群记忆

[独立后台示例](examples/memory-reader) 为同一扩展的页面注册了五个同名请求。它不订阅消息，也不发送消息。在 manifest 的 permissions 中按需声明权限，启用扩展后，还需在目标群的「群记忆 → 设置 → 扩展读取」中逐项打开，默认全部关闭。撤销后下一次调用即受限。

| 后台方法 | 所需权限 | 参数与结果 |
| --- | --- | --- |
| tm.memory.getGroupProfile | memory.group.read | conversationId → TraceMemoMemoryProfile |
| tm.memory.getMemberProfile | memory.member.read | conversationId、senderId → TraceMemoMemoryProfile |
| tm.memory.getGroupMemories | memory.group.read | conversationId → 最多 30 条 TraceMemoMemoryFact |
| tm.memory.getMemberMemories | memory.member.read | conversationId、senderId → 最多 30 条 TraceMemoMemoryFact |
| tm.memory.getRelevantContext | memory.context.read 及对应数据权限 | conversationId、text、可选 senderId → 最多 3 条 facts、2 条 preferences |

```js
const profile = await tm.memory.getMemberProfile({ conversationId, senderId })
const context = await tm.memory.getRelevantContext({ conversationId, senderId, text })
```

使用当前账号的群 ID（以 @chatroom 结尾）和稳定成员 ID。主进程校验账号、群范围和权限。请处理拒绝访问和空结果。档案只从已确认且有效的提炼记录重新计算，排除私人备注、手写印象、命中敏感规则的信息和未确认候选。结果可能少于本机界面。上下文按话题匹配，未开放的数据类型不会返回内容。完整类型见 [index.d.ts](index.d.ts)。
