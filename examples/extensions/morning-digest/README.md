# AI 晨报 (`com.example.morning-digest`)

TraceMemo 官方示例模板，完整演示扩展系统第二阶段全链路能力：

1. **分页消息查询**：使用 `tm.messages.query({ order: 'asc', cursor, limit })` 稳定翻页读取多群历史记录。
2. **按需媒体解析**：使用 `tm.media.batch` 按需触发图片本地 OCR、可选 AI 视觉理解与语音转写，自动复用主程序缓存。
3. **AI 总结**：经 `tm.ai.chat` 提炼今日重点、待办事项与各群速览。
4. **通用 HTML 长图渲染**：经 `tm.render.htmlToImage` 在隔离离线窗口中输出 PNG 长图至扩展私有目录。
5. **扩展通知中心 & 一级导航固定**：声明 `contributions.navigation` 支持固定到左侧一级导航；生成完成后通过 `tm.notifications.create` 写入去重通知。
6. **可选微信发送**：默认关闭自动发送，用户确认生成效果后可手动选择测试群聊发送长图，全链路仍经 TraceMemo Gateway 与授权校验。
