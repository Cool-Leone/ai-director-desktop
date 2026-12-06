import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChapterDocument, chapterDocumentName } from '../src/chapterDocument.ts';

test('exports only the requested content in displayed order and counts empty chapters', () => {
  const chapters = [
    { title: '第九章 & 尾声', content: '先输出\n换行\n\n第二段', script: '脚本九' },
    { title: '空章节', content: ' \n', script: '脚本空' },
    { title: '第二章', content: '最后输出', script: '' },
  ];
  const result = buildChapterDocument(chapters, 'content');
  assert.equal(result.count, 2); assert.equal(result.skipped, 1);
  assert.ok(result.documentXml.indexOf('第九章 &amp; 尾声') < result.documentXml.indexOf('第二章'));
  assert.equal(result.documentXml.match(/<w:pageBreakBefore\/>/g).length, 1);
  assert.match(result.documentXml, /先输出.*<w:br\/>.*换行/);
  assert.ok(!result.documentXml.includes('脚本九'));
  const scripts = buildChapterDocument(chapters, 'script');
  assert.equal(scripts.count, 2); assert.equal(scripts.skipped, 1);
  assert.ok(!scripts.documentXml.includes('先输出'));
  assert.equal(buildChapterDocument([], 'content').count, 0);
});

test('converts script Markdown into headings, emphasis, numbered lists and tables without losing text', () => {
  const result = buildChapterDocument([{ title: '第一章', script: '# 场景\n\n**人物**说：*你好*。~~旧稿~~\n\n3. 动作三\n4. 动作四\n   - 子动作\n\n| 人物 | 台词 |\n| --- | --- |\n| 小林 | 你好 & 再见 |\n\n[参考][ref]\n\n[ref]: https://example.com\n\n```text\n原样 <文本>\n第二行\n```' }], 'script');
  for (const expected of ['Heading2', '<w:b/>', '<w:i/>', '<w:strike/>', '<w:numPr>', '<w:tbl>', '人物', '台词', '你好 &amp; 再见', '原样 &lt;文本&gt;', 'https://example.com', 'w:left="960"']) assert.ok(result.documentXml.includes(expected), expected);
  assert.match(result.numberingXml, /<w:start w:val="3"\/>/);
  assert.ok(!result.documentXml.includes('**人物**'));
  assert.ok(!result.documentXml.includes('| --- |'));
});

test('escapes XML and produces a safe default file name', () => {
  const result = buildChapterDocument([{ title: '<章节>', content: '正文\u0000 & <内容>' }], 'content');
  assert.ok(result.documentXml.includes('&lt;章节&gt;'));
  assert.ok(!result.documentXml.includes('\u0000'));
  assert.equal(chapterDocumentName('少年/五行:测试', 'content'), '少年_五行_测试_正文.docx');
  assert.equal(chapterDocumentName('', 'script'), '未命名作品_脚本.docx');
});
