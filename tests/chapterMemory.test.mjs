import assert from 'node:assert/strict';
import test from 'node:test';
import { buildChapterMemory, withChapterContent, chapterContentHash } from '../src/chapterMemory.ts';
import { buildChapterDocument } from '../src/chapterDocument.ts';

const chapter = index => ({ id: `c${index}`, title: `章${index}`, content: `正文${index}` });

test('chapter export includes only the body', () => {
  const outline = [chapter(1), chapter(2)];
  const document = buildChapterDocument(outline, 'content');
  assert.match(document.documentXml, /正文1/);
  assert.match(document.documentXml, /正文2/);
});

test('chapter memory sends the last two full bodies and nothing earlier', () => {
  const outline = Array.from({ length: 26 }, (_, index) => chapter(index + 1));
  const memory = buildChapterMemory(outline, 24);
  assert.match(memory.previousChapterContents, /正文23\n\n/);
  assert.match(memory.previousChapterContents, /正文24$/);
  assert.doesNotMatch(memory.previousChapterContents, /正文22|正文25|正文26/);
  assert.deepEqual(buildChapterMemory(outline, 0), { previousChapterContents: '' });
  assert.deepEqual(buildChapterMemory(outline, 2).previousChapterContents, '第 1 章《章1》\n正文1\n\n第 2 章《章2》\n正文2');
});

test('withChapterContent only changes chapters whose body differs', () => {
  const original = chapter(1);
  assert.equal(withChapterContent(original, original.content), original);
  const changed = withChapterContent(original, '修改后的正文');
  assert.equal(changed.content, '修改后的正文');
  assert.equal(original.content, '正文1');
});

test('chapterContentHash is stable for the same body and changes with edits', () => {
  assert.equal(chapterContentHash('正文'), chapterContentHash('正文'));
  assert.notEqual(chapterContentHash('正文'), chapterContentHash('正文修改'));
});
