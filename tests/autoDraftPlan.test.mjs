import assert from 'node:assert/strict';
import test from 'node:test';
import { autoDraftPlan } from '../src/autoDraftPlan.ts';

const project = (count = 221) => ({ framework: '已有框架', outline: Array.from({ length: count }, (_, i) => ({ id: `chapter-${i}`, content: i < 126 ? '已有正文' : '', script: '' })) });

test('preserve counts only missing work for the reported chapter 127 of 221 case', () => {
  const content = project();
  assert.deepEqual(autoDraftPlan(content, 221, 'preserve'), { framework: 0, outline: 0, bodies: 95, scripts: 221, total: 316 });
  assert.equal(autoDraftPlan(content, 221, 'overwrite').total, 444);
  content.outline.slice(0, 126).forEach(chapter => chapter.script = '已有脚本');
  assert.equal(autoDraftPlan(content, 221, 'preserve').total, 190);
});

test('resume counts remaining work instead of deriving completed work from chapter positions', () => {
  const content = project();
  content.outline[126].content = '刚保存的正文';
  assert.equal(autoDraftPlan(content, 221, 'preserve', { stage: 'content', chapterIndex: 127 }).total, 315);
  assert.equal(autoDraftPlan(content, 221, 'overwrite', { stage: 'script', chapterIndex: 126 }).total, 95);
  assert.equal(autoDraftPlan(content, 221, 'overwrite', { stage: 'script', chapterIndex: 221 }).total, 0);
});

test('uses actual retained chapters, counts gaps and ignores whitespace', () => {
  const content = { frameworkSections: { coreSeed: '框架' }, outline: [
    { id: 'a', content: '正文', script: '脚本' },
    { id: 'b', content: '正文', script: '脚本' },
    { id: 'c', content: '  ', script: '\n' },
    { id: 'd', content: '正文', script: '脚本' },
  ] };
  assert.deepEqual(autoDraftPlan(content, 221, 'preserve'), { framework: 0, outline: 0, bodies: 1, scripts: 1, total: 2 });
  content.outline[2] = { id: 'c', content: '正文', script: '脚本' };
  assert.equal(autoDraftPlan(content, 221, 'preserve').total, 0);
});

test('new and starter outlines use requested chapter counts until the generated outline is saved', () => {
  assert.equal(autoDraftPlan({ outline: [] }, 5, 'preserve').total, 12);
  assert.equal(autoDraftPlan({ framework: '框架', outline: [{ id: 'outline-1' }, { id: 'outline-2' }] }, 5, 'preserve').total, 11);
  assert.equal(autoDraftPlan(project(2), 5, 'overwrite', { stage: 'content', chapterIndex: 0 }).total, 4);
});
