import assert from 'node:assert/strict';
import test from 'node:test';
import { chapterTimelineName, syncChapterTimelines } from '../src/chapterTimelines.ts';

const create = (chapter, name) => ({ id: `chapter:${chapter.id}`, chapterId: chapter.id, name, assetIds: [] });

test('chapter titles follow current order without duplicated prefixes', () => {
  assert.equal(chapterTimelineName({ title: '第 １２１ 章 — 雪路上睁眼' }, 0), '第 1 章 · 雪路上睁眼');
  assert.equal(chapterTimelineName({ title: '第二章：血引开卷' }, 1), '第 2 章 · 血引开卷');
  assert.equal(chapterTimelineName({ title: '无编号标题' }, 2), '第 3 章 · 无编号标题');
});

test('chapter sync preserves independent edits and uses chapter IDs for rename, reorder and additions', () => {
  const chapters = [{ id: 'a', title: '雪路' }, { id: 'b', title: '开卷' }];
  const legacy = { id: 'legacy', name: '时间线 01', assetIds: ['clip'], audioAssetIds: ['audio'], clipSourceAssetIds: { clip: 'video' }, clipTransforms: { clip: { scaleX: 2 } }, textClips: [{ id: 'title', text: '片名' }] };
  const first = syncChapterTimelines([legacy], chapters, create);
  assert.equal(first.length, 3);
  assert.equal(first[2], legacy);
  const edited = { ...first[0], assetIds: ['shot'], videoClipPlacements: { shot: { start: 2, duration: 4 } } };
  const next = syncChapterTimelines([edited, first[1], legacy], [{ id: 'b', title: '新标题' }, chapters[0], { id: 'c', title: '第三章' }], create);
  assert.deepEqual(next.map(t => [t.chapterId, t.name]), [['b', '第 1 章 · 新标题'], ['a', '第 2 章 · 雪路'], ['c', '第 3 章'], [undefined, '时间线 01']]);
  assert.equal(next[1].id, edited.id);
  assert.equal(next[1].assetIds, edited.assetIds);
  assert.equal(next[1].videoClipPlacements, edited.videoClipPlacements);
  assert.equal(next[3], legacy);
  assert.equal(syncChapterTimelines(next, [{ id: 'b', title: '新标题' }, chapters[0], { id: 'c', title: '第三章' }], create), next);
});

test('removed chapters become independent, retain all edits, and cannot collide with reintroduced chapter IDs', () => {
  const chapter = { id: 'a', title: '原章节' };
  const timeline = { ...create(chapter, '第 1 章 · 原章节'), assetIds: ['clip'] };
  const detached = syncChapterTimelines([timeline], [], create);
  assert.equal(detached[0].chapterId, undefined);
  assert.deepEqual(detached[0].assetIds, ['clip']);
  assert.equal(detached[0].name, timeline.name);
  const restored = syncChapterTimelines(detached, [chapter], create);
  assert.equal(new Set(restored.map(t => t.id)).size, 2);
  assert.equal(restored[1], detached[0]);
  assert.deepEqual(restored[0].assetIds, []);
});
