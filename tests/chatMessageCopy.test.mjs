import assert from 'node:assert/strict';
import test from 'node:test';
import { chatMessageCopyText } from '../src/chatMessageCopy.ts';

test('plain copy retains paragraphs, line breaks, nested lists and literal asterisks', () => {
  const text = '# 镜头 1\n\n**画面分析**\n第二行，2 * 3 = 6\n\n* 景别\n  * 特写\n* 光影\n\n3. 起点\n4. 终点';
  assert.equal(chatMessageCopyText(text, false), '镜头 1\n\n画面分析\n第二行，2 * 3 = 6\n\n• 景别\n  • 特写\n• 光影\n\n3. 起点\n4. 终点');
});

test('plain copy keeps quotes, code, tables and task list text without media or raw HTML', () => {
  const text = '> **说明**\n\n```js\nconst x = 2 * 3;\n```\n\n| 时间 | 内容 |\n| --- | --- |\n| 00:00 | 雨景 |\n\n- [x] 完成\n- [ ] 待办\n\n![图片](https://example.com/image.png)\n\n[参考](https://example.com)\n\n<script>alert(1)</script>';
  assert.equal(chatMessageCopyText(text, false), '说明\n\nconst x = 2 * 3;\n\n时间\t内容\n00:00\t雨景\n\n• ☑ 完成\n• ☐ 待办\n\n参考');
});

test('Markdown and user copy preserve the exact original text including paths and whitespace', () => {
  const text = '  **literal**\nC:\\new\\test.mp4\n\n';
  assert.equal(chatMessageCopyText(text, false, true), text);
  assert.equal(chatMessageCopyText(text, true), text);
});
