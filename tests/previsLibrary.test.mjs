import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPrevisIndex, matchesPrevisFilter, previsSourceKey, retainPrevisSources } from '../src/previsLibrary.ts';

const outline = [{ id: 'a', title: '山门' }, { id: 'b', title: '河边' }];
const assets = ['image-old', 'image-new', 'frame', 'position', 'formal', 'shared', 'unrelated'].map(id => ({ id, kind: ['position', 'formal'].includes(id) ? 'video' : 'image' }));
const chapters = {
  a: { shots: [{ id: 'one', prompt: '', imageAssetId: 'image-new', imageAssetIds: ['image-old', 'image-new'], positionReferenceAssetIds: ['frame'], positionVideoAssetId: 'position', videoAssetId: 'formal', poseReferenceAssetIds: ['image-new'], referenceAssetIds: ['shared', 'missing'] }] },
  b: { shots: [{ id: 'two', shotNumber: '02a', parentShotId: 'root', prompt: '', referenceAssetIds: ['shared'] }] },
};

test('indexes all generated versions and shared references once, excluding formal output and missing assets', () => {
  const index = buildPrevisIndex(assets, chapters, outline);
  assert.deepEqual([...index.keys()].sort(), ['frame', 'image-new', 'image-old', 'position', 'shared']);
  assert.equal(index.get('shared').usages.length, 2);
  assert.equal(index.get('image-new').selected, true);
  assert.equal(index.get('image-old').selected, false);
  assert.equal(index.get('shared').usages[1].shotNumber, '02a');
  assert.equal(new Set(index.keys()).size, index.size);
});

test('keeps generated history after unlinking and re-extraction while reference selection stays live', () => {
  const saved = retainPrevisSources(assets, chapters, outline);
  assert.equal(saved.find(a => a.id === 'shared').previsSources, undefined);
  assert.equal(saved.find(a => a.id === 'image-old').previsSources[0].shotNumber, '01');
  assert.equal(retainPrevisSources(saved, chapters, outline), saved);
  const index = buildPrevisIndex(JSON.parse(JSON.stringify(saved)), {}, outline);
  assert.ok(index.has('image-old') && index.has('frame') && index.has('position'));
  assert.equal(index.has('shared'), false);
  assert.equal(index.get('image-new').selected, false);
  assert.equal(index.get('image-new').usages[0].available, false);
  assert.equal(assets[0].previsSources, undefined);
});

test('reference filter respects the selected chapter and shot, and type filters share original assets', () => {
  const updated = { ...chapters, b: { shots: [{ id: 'two', prompt: '', imageAssetIds: ['image-new'] }] } };
  const index = buildPrevisIndex(assets, updated, outline);
  const image = assets.find(a => a.id === 'image-new');
  assert.equal(matchesPrevisFilter(image, index.get(image.id), 'reference', 'a'), true);
  assert.equal(matchesPrevisFilter(image, index.get(image.id), 'reference', 'b'), false);
  assert.equal(matchesPrevisFilter(image, index.get(image.id), 'image', 'b'), true);
  assert.equal(matchesPrevisFilter(image, index.get(image.id), 'video'), false);
  assert.equal(matchesPrevisFilter(image, index.get(image.id), 'all', '', previsSourceKey({ chapterId: 'a', shotId: 'one' })), true);
  assert.equal(matchesPrevisFilter(image, index.get(image.id), 'all', 'missing'), false);
});

test('legacy unlinked captures remain discoverable, including previous 3D names', () => {
  const legacy = ['2D 预演截图', '3D 布景截图', '3D 预演截图', '站位视频截图', 'AI 站位视频生成'].map((source, i) => ({ id: String(i), kind: 'image', source }));
  legacy.push({ id: 'formal', kind: 'video', source: 'AI 分镜生成' });
  const index = buildPrevisIndex(legacy, {}, []);
  assert.equal(index.size, 5);
  assert.equal(index.has('formal'), false);
});

test('late web results and removed shots retain their known original shot number', () => {
  const source = { chapterId: 'a', chapterTitle: '山门', shotId: 'one', shotNumber: '01a' };
  const asset = { id: 'late', kind: 'video', previsSources: [source] };
  const task = { chapterId: 'a', shotId: 'one', storyboardKind: 'position-video', resultAssetId: 'late' };
  const saved = retainPrevisSources([asset], {}, outline, [task]);
  assert.deepEqual(saved[0].previsSources, [source]);
  assert.equal(buildPrevisIndex(saved, {}, [], [task]).get('late').usages[0].shotNumber, '01a');
  assert.equal(buildPrevisIndex(saved, {}, [], [task]).get('late').usages[0].available, false);
});

test('learning reference videos and clips enter previs while formal generation stays separate', () => {
  const items = [
    { id: 'original', kind: 'video', source: '参考视频导入' },
    { id: 'clip', kind: 'video', source: 'TransNetV2 分镜片段' },
    { id: 'formal', kind: 'video', source: 'AI 分镜生成' },
  ];
  const index = buildPrevisIndex(items, {}, []);
  for (const item of items.slice(0, 2)) {
    assert.equal(index.get(item.id).referenceVideo, true);
    assert.equal(matchesPrevisFilter(item, index.get(item.id), 'video'), true);
    assert.equal(matchesPrevisFilter(item, index.get(item.id), 'reference'), true);
  }
  assert.equal(index.has('formal'), false);
});
