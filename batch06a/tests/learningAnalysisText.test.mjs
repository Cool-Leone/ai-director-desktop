import assert from "node:assert/strict";
import test from "node:test";
import { learningAnalysisPlainText } from "../src/learningAnalysisText.ts";

test("headings, bold, lists and separators become readable plain paragraphs", () => {
  assert.equal(learningAnalysisPlainText("### 1. 主题与创意\n\n- **核心主题**：田园生活\n- **创意亮点**：人物对比\n\n---\n\n### 学习重点\n\n保留画面。"),
    "1. 主题与创意\n\n核心主题：田园生活\n创意亮点：人物对比\n\n学习重点\n\n保留画面。");
});

test("orphan list markers and excess empty lines are removed", () => {
  assert.equal(learningAnalysisPlainText("标题\n\n-\n\n**内容**\n\n\n\n-\n\n下一段"), "标题\n\n内容\n\n下一段");
});

test("negative values, time ranges, hashtags and literal math remain intact", () => {
  const text = "时间 0:01.313-0:02.625，曝光 -1.5，比例 16:9，C#，#主题，2 * 3，x ** 2，文件 a-b.jpg。";
  assert.equal(learningAnalysisPlainText(text), text);
  assert.equal(learningAnalysisPlainText("-1.5 EV\n\n`### - **`"), "-1.5 EV\n\n### - **");
});

test("numbered steps, table values, links and code content are retained", () => {
  const text = learningAnalysisPlainText("1. **拍摄**\n2. 剪辑\n\n| 镜头 | 时间 |\n| --- | --- |\n| 01 | 0-2秒 |\n\n[参考](https://example.com/a-b)\n\n```text\n参数 -1\n``` ");
  assert.ok(text.includes("1. 拍摄\n2. 剪辑"));
  assert.ok(text.includes("镜头 | 时间\n01 | 0-2秒"));
  assert.ok(text.includes("参考（https://example.com/a-b）"));
  assert.ok(text.includes("参数 -1"));
});

test("formatting without content becomes empty and conversion is idempotent for ordinary analysis", () => {
  assert.equal(learningAnalysisPlainText("---\n\n-"), "");
  const plain = learningAnalysisPlainText("### 标题\n\n- **描述**：画面。\n- 时间 -1 到 2。");
  assert.equal(learningAnalysisPlainText(plain), plain);
});
