# 章节正文回复与恢复

正文生成只返回纯文本，API 与网页通道共用 `parse_chapter_content_result`：移除可选外围代码围栏、首个独立章节标题、末尾分隔线和单独的“要不要我继续写……”问句；正文段落、对白和场景分隔保持原样。旧版“正文 + 摘要 JSON”协议、自动格式修复、单独补摘要和 `summaryPending` 均已删除，完整初稿不再因待补摘要而暂停。

## 网页回复读取

完整原回复先写入原请求日志，再做本地解析。网页回复读取失败时，针对同一个原请求最多重试两次，间隔 1 秒和 2 秒，使用 `readReplyWithRecovery`；不会重新发送章节生成请求。停止、项目关闭、请求归属不符和需要重新登录等情况不重试，等待期间每隔 100ms 检查停止信号。

## 手动查看与应用

在请求日志选中失败的 `generate_chapter_content` 请求，点击“查看原回复”。已保存的回复直接从本地打开；旧记录未保存回复时才继续读取原网页。回复窗口只读展示原文，并给出检查结果：

- 解析成功且目标章节未变：可点击“应用回复”，只替换对应章节的 `content`。
- 解析失败：保留原回复和日志，不覆盖项目正文；可在外部整理后重新生成，不从该窗口补摘要或调用格式修复模型。
- 生成期间章节被删除、项目不匹配或正文快照已变化：阻止应用，回复仍可查看。

原日志始终保留原回复。停止原请求或完整初稿任务会停止后续读取和应用；普通对话回复不会显示为章节正文任务。

大纲分批摘要（`generate_outline_summary`）是长篇大纲生成的独立流程，仍保留 JSON 协议、独立日志和校验，与本章节正文恢复无关。

## 验证

- `npm run build`
- `node --experimental-strip-types --test tests/automaticReplyRecovery.test.mjs tests/chapterMemory.test.mjs tests/autoDraftPlan.test.mjs tests/builtInPromptDefaults.test.mjs tests/outlineBatches.test.mjs`
- `node --test tests/chapterSearch.browser.test.mjs tests/builtInPromptDefaults.browser.test.mjs`
- `cargo test --lib chapter_memory`、`cargo test --lib web_generation` 和 `cargo test --lib generation_output`（在 `src-tauri` 中）
