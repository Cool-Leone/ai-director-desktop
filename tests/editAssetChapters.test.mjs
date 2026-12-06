import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAssetChapterIndex, matchesAssetChapter, validAssetChapterFilter } from '../src/editAssetChapters.ts';

const chapters = [{ id: 'c1' }, { id: 'c2' }];
const asset = (id, extra = {}) => ({ id, url: id, ...extra });
test('chapter scope uses stored storyboard, visual, capture and web result relationships', () => {
  const assets = [asset('video'), asset('ref', { originUrl: 'legacy' }), asset('visual'), asset('capture', { screenshotSource: { timelineId: 't' } }), asset('web'), asset('第1章-仅文件名')];
  const index = buildAssetChapterIndex(assets, chapters, {
    visualAssets: [{ id: 'v', category: 'character', imageAssetId: 'visual', chapterIds: ['c2'] }],
    storyboards: { c1: { shots: [{ id: 's', prompt: '', videoAssetIds: ['video'], referenceAssetIds: ['image-legacy'] }] }, c2: { shots: [{ id: 's2', prompt: '', referenceAssetIds: ['ref'] }] } },
    editTimelines: [{ id: 't', chapterId: 'c1' }], webVideoTasks: [{ chapterId: 'c2', resultAssetId: 'web' }],
  });
  assert.deepEqual(index.get('video').chapterIds, ['c1']);
  assert.deepEqual(index.get('ref').chapterIds, ['c1', 'c2']);
  assert.deepEqual(index.get('visual').chapterIds, ['c2']);
  assert.deepEqual(index.get('capture').chapterIds, ['c1']);
  assert.deepEqual(index.get('web').chapterIds, ['c2']);
  assert.deepEqual(index.get('第1章-仅文件名'), { chapterIds: [], isPublic: false });
});

test('manual assignments override inferred scope; edited results inherit source scope without cycles', () => {
  const assets = [asset('root', { chapterIds: ['c1'] }), asset('copy', { sourceAssetId: 'root' }), asset('copy2', { sourceAssetId: 'copy' }), asset('visual'), asset('removed', { chapterIds: ['deleted'] }), asset('loop', { sourceAssetId: 'loop' })];
  const index = buildAssetChapterIndex(assets, chapters, {
    visualAssets: [{ id: 'v', category: 'character', imageAssetId: 'visual' }],
    assetChapterAssignments: { root: { chapterIds: ['c2', 'c2', 'deleted'], isPublic: true }, copy2: { chapterIds: [], isPublic: false } },
  });
  assert.deepEqual(index.get('root'), { chapterIds: ['c2'], isPublic: true });
  assert.deepEqual(index.get('copy'), index.get('root'));
  assert.deepEqual(index.get('copy2'), { chapterIds: [], isPublic: false });
  assert.deepEqual(index.get('visual'), { chapterIds: [], isPublic: false });
  assert.equal(matchesAssetChapter(index.get('removed'), 'unassigned', false), true);
  assert.deepEqual(index.get('loop'), { chapterIds: [], isPublic: false });
});

test('chapter filters include public assets only when requested and invalid saved chapters fall back to all', () => {
  const common = { chapterIds: [], isPublic: true };
  assert.equal(matchesAssetChapter(common, 'chapter:c1', true), true);
  assert.equal(matchesAssetChapter(common, 'chapter:c1', false), false);
  assert.equal(matchesAssetChapter(common, 'unassigned', true), false);
  assert.equal(matchesAssetChapter(common, 'public', false), true);
  assert.equal(validAssetChapterFilter('chapter:deleted', chapters), 'all');
  assert.equal(validAssetChapterFilter('chapter:c2', chapters), 'chapter:c2');
});

test('all visual versions inherit chapter usage and remain non-public even when reused across chapters', () => {
  const assets = [asset('v3', { sourceAssetId: 'v2' }), asset('v2'), asset('v1'), asset('copy', { sourceAssetId: 'v3' })];
  const library = {
    visualAssets: [{ id: 'road', category: 'scene', imageAssetId: 'v3', imageVersionIds: ['v1', 'v2'] }],
    storyboards: {
      c1: { shots: [{ id: 's1', prompt: '', referenceAssetIds: ['v1'] }] },
      c2: { shots: [{ id: 's2', prompt: '', referenceAssetIds: ['v2'] }] },
    },
  };
  for (const list of [assets, [...assets].reverse()]) {
    const index = buildAssetChapterIndex(list, chapters, library);
    for (const image of assets) {
      assert.deepEqual([...index.get(image.id).chapterIds].sort(), ['c1', 'c2']);
      assert.equal(index.get(image.id).isPublic, false);
      assert.equal(matchesAssetChapter(index.get(image.id), 'public', true), false);
    }
  }
});

test('versions with no chapter evidence are unassigned and owner chapter metadata applies to every version', () => {
  const assets = [asset('current'), asset('old'), asset('audio-speaker')];
  const visual = { id: 'speaker', category: 'character', imageAssetId: 'current', imageVersionIds: ['old'] };
  const unassigned = buildAssetChapterIndex(assets, chapters, { visualAssets: [visual, { id: 'speaker', category: 'audio' }] });
  for (const entry of unassigned.values()) assert.deepEqual(entry, { chapterIds: [], isPublic: false });
  const assigned = buildAssetChapterIndex(assets, chapters, { visualAssets: [{ ...visual, chapterIds: ['c2'] }] });
  assert.deepEqual(assigned.get('old'), { chapterIds: ['c2'], isPublic: false });
  assert.deepEqual(assigned.get('current'), assigned.get('old'));
});

test('explicit assignments override version defaults; edited versions inherit their source and cycles stabilize', () => {
  const assets = [asset('v1', { sourceAssetId: 'v2' }), asset('v2', { sourceAssetId: 'root' }), asset('v3'), asset('override'),
    asset('root', { chapterIds: ['c1'] }), asset('loop1', { sourceAssetId: 'loop2' }), asset('loop2', { sourceAssetId: 'loop1', chapterIds: ['c2'] })];
  const visualAssets = [{ id: 'visual', category: 'scene', imageAssetId: 'v1', imageVersionIds: ['v2', 'v3', 'override'] }];
  const index = buildAssetChapterIndex(assets, chapters, {
    visualAssets, assetChapterAssignments: { override: { chapterIds: [], isPublic: false }, root: { chapterIds: ['c1'], isPublic: true } },
  });
  for (const id of ['v1', 'v2', 'v3']) assert.deepEqual(index.get(id).chapterIds, ['c1']);
  assert.equal(index.get('v2').isPublic, true);
  assert.equal(index.get('v3').isPublic, false);
  assert.deepEqual(index.get('override'), { chapterIds: [], isPublic: false });
  assert.deepEqual(index.get('loop1'), { chapterIds: ['c2'], isPublic: false });
  const owner = buildAssetChapterIndex(assets, chapters, {
    visualAssets, assetChapterAssignments: { visual: { chapterIds: ['c2'], isPublic: true }, override: { chapterIds: [], isPublic: false } },
  });
  for (const id of ['v1', 'v2', 'v3']) assert.deepEqual(owner.get(id), { chapterIds: ['c2'], isPublic: true });
  assert.deepEqual(owner.get('override'), { chapterIds: [], isPublic: false });
});

test('shared image URLs do not overwrite asset IDs or leak chapter scope to unrelated assets', () => {
  const assets = [asset('a', { url: 'same', localPath: 'C:/a.png' }), asset('b', { url: 'same' }), asset('c', { url: 'a' })];
  const index = buildAssetChapterIndex(assets, chapters, {
    visualAssets: [{ id: 'visual', category: 'scene', imageAssetId: 'a', imageVersionIds: ['C:/a.png'] }],
    storyboards: { c1: { shots: [{ id: 's', prompt: '', referenceAssetIds: ['a', 'same'] }] } },
  });
  assert.deepEqual(index.get('a'), { chapterIds: ['c1'], isPublic: false });
  for (const id of ['b', 'c']) assert.deepEqual(index.get(id), { chapterIds: [], isPublic: false });
});
