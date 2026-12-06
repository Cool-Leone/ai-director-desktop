# 章节正文上下文

生成第 N 章时保留创作要求、主题、故事框架、全部章节大纲及当前章大纲；前文上下文固定为最近两章（第 N−2、N−1 章）的完整正文，由 `buildChapterMemory(outline, currentIndex, limit = 2)` 组装。空章节跳过，更早章节不再进入正文生成上下文；章节摘要、`generate_chapter_summaries`、累计 12 万字符、开头 8 千字符及就近正文截取规则均已删除。

正文生成请求不再发送 `includeSummary`，也不再要求 JSON。模型只输出纯文本正文；提示词明确要求不输出章节标题、摘要、写作说明、代码围栏或额外解释。后端 `parse_chapter_content_result` 只清理外围代码围栏、首个独立章节标题、末尾分隔线和独立续写问句，正文段落、对白和场景分隔保持原样；空回复报错。API 和网页通道共用同一解析器，正文字数仍由创作要求中的最小/最大字数约束，本地不再校验摘要字数。

生成结果通过 `withChapterContent` 写入章节 `content`；内容未变化时保留原对象。编辑器、字数统计、朗读和导出只读 `content`。旧项目里的 `summary`、`summaryContentHash`、`summaryPending` 字段不再读取、展示或参与生成；请求日志中的旧正文回复也按纯正文解析，不会写回摘要字段。

`chapterContentHash` 现在只用于大纲分批的上下文签名，不再用于章节摘要缓存。发送前文前通过 `clean_chapter_context` 移除独立的“写作说明 / 章节说明”等说明段落和末尾独立续写问句；项目里保存的正文不被清洗，带引号的对白与普通叙事保留。
