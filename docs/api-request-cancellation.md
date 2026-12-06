# API 文字生成的停止与删除

普通 API 对话、故事框架、完整章节大纲、单章大纲重写、正文和脚本生成使用日志编号登记当前请求。请求日志中的“终止任务”取消本地 HTTP 请求和响应读取，保留提示词与日志；“停止并删除”先等待本地执行退出，再删除日志。第三方服务端可能仍在生成，不将本地取消视为服务端已取消。

停止意图与请求注册使用同一日志锁：先停止再发送的请求不会发出。重复登记相同日志编号会被拒绝。取消会丢弃正在执行的异步请求，不自动补发，也不影响其他请求。前端在停止、单条删除和清空时同时阻止迟到结果回填；已有的停止记录和删除标记阻止迟到回调改写或恢复日志。

刷新或重启后的旧 API 请求仍显示“运行中断 · 结果未知”，允许删除本地日志；无法借助旧日志取消服务端任务。DeepSeek 网页、本地对话和媒体生成保留各自的停止机制。

验证：`cargo test --lib ai_request_cancel --manifest-path src-tauri/Cargo.toml`、`cargo test --lib request_logs --manifest-path src-tauri/Cargo.toml`、`node --test tests/webGeneration.browser.test.mjs tests/requestLogInterrupted.browser.test.mjs tests/requestLogRecovery.browser.test.mjs`、`npm run build`。HTTP 测试使用本地模拟服务器，不调用真实供应商。
