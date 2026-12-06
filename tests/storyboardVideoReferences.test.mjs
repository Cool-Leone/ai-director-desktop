import assert from 'node:assert/strict';
import test from 'node:test';
import { migrateStoryboardPoseReferences, moveStoryboardPoseReference, storyboardVideoReferences, storyboardVideoRequestReferences } from '../src/storyboardVideoReferences.ts';
import { videoReferencePrompt } from '../src/videoReferencePrompt.ts';

const image = id => ({ id, kind: 'image', url: `data:image/png;base64,${id}` });

test('moving selected board images and captures persists the order used in requests without moving materials', () => {
  const shot = { id: 'shot', prompt: '', referenceAssetIds: ['character'], imageAssetIds: ['board'], positionReferenceAssetIds: ['frame-a', 'frame-b'], poseReferenceAssetIds: ['frame-a', 'board', 'frame-b'] };
  const moved = moveStoryboardPoseReference(shot, 'frame-b', 'frame-a');
  assert.deepEqual(moved.poseReferenceAssetIds, ['frame-b', 'frame-a', 'board']);
  assert.deepEqual(shot.poseReferenceAssetIds, ['frame-a', 'board', 'frame-b']);
  const restored = JSON.parse(JSON.stringify(moved));
  assert.deepEqual(storyboardVideoReferences(restored, ['character', 'board', 'frame-a', 'frame-b'].map(image)).references.map(asset => asset.id), ['character', 'frame-b', 'frame-a', 'board']);
  assert.deepEqual(moveStoryboardPoseReference(moved, 'frame-b', 'board').poseReferenceAssetIds, ['frame-a', 'board', 'frame-b']);
  assert.equal(moveStoryboardPoseReference(shot, 'missing', 'board'), shot);
});

test('captured positioning frames are sent once as poses after character references, and removal or trash excludes them', () => {
  const shot = { id: 'shot', referenceAssetIds: ['frame-b', 'character', 'frame-a'], positionReferenceAssetIds: ['frame-a', 'frame-b'], imageAssetIds: ['board'], poseReferenceAssetIds: ['board'] };
  const assets = ['character', 'frame-a', 'frame-b', 'board'].map(image);
  const refs = storyboardVideoReferences(shot, assets);
  assert.deepEqual(refs.materials.map(asset => asset.id), ['character']);
  assert.deepEqual(refs.poses.map(asset => asset.id), ['board', 'frame-b', 'frame-a']);
  assert.equal(refs.references.length, 4);
  const removed = storyboardVideoReferences({ ...shot, referenceAssetIds: ['character', 'frame-a'] }, assets, ['frame-a']);
  assert.deepEqual(removed.references.map(asset => asset.id), ['character', 'board']);
  assert.equal(removed.missingMaterialCount, 0);
});

test('legacy capture selections migrate once without losing order or reselecting cancelled frames', () => {
  const old = { id: 'shot', prompt: '', referenceAssetIds: ['frame-b', 'character', 'frame-a'], positionReferenceAssetIds: ['frame-a', 'frame-b', 'unused'], poseReferenceAssetIds: ['board', 'frame-b'], imageAssetIds: ['board'] };
  const migrated = migrateStoryboardPoseReferences(old);
  assert.deepEqual(migrated.referenceAssetIds, ['character']);
  assert.deepEqual(migrated.poseReferenceAssetIds, ['board', 'frame-b', 'frame-a']);
  assert.equal(migrateStoryboardPoseReferences(migrated), migrated);
  assert.deepEqual(old.referenceAssetIds, ['frame-b', 'character', 'frame-a']);
  const cancelled = { ...migrated, poseReferenceAssetIds: ['frame-a', 'board'] };
  assert.equal(migrateStoryboardPoseReferences(cancelled), cancelled);
  assert.deepEqual(storyboardVideoReferences(cancelled, ['frame-a', 'frame-b', 'unused', 'board', 'character'].map(image)).references.map(asset => asset.id), ['character', 'frame-a', 'board']);
});

test('board images and captures share selection order independently of their display order or source video', () => {
  const shot = { id: 'shot', prompt: '', referenceAssetIds: ['character'], positionReferenceAssetIds: ['first', 'second'], imageAssetIds: ['board'], poseReferenceAssetIds: ['second', 'board', 'first', 'second'], positionVideoAssetIds: [] };
  const assets = ['first', 'second', 'board', 'character'].map(image);
  assert.deepEqual(storyboardVideoReferences(shot, assets, ['source-video']).references.map(asset => asset.id), ['character', 'second', 'board', 'first']);
  assert.deepEqual(storyboardVideoReferences({ ...shot, positionReferenceAssetIds: ['second'] }, assets).poses.map(asset => asset.id), ['second', 'board']);
});

test('materials precede selected poses; numbering skips unavailable images and follows selection order', () => {
  const shot = { id: 'shot', prompt: '角色挥手', referenceAssetIds: ['missing', 'character', 'deleted', 'unreadable'], imageAssetIds: ['new', 'pose-a', 'pose-b'], poseReferenceAssetIds: ['pose-b', 'pose-a', 'removed'] };
  const assets = [image('character'), image('deleted'), image('new'), image('pose-a'), image('pose-b'), image('removed'), { id: 'unreadable', kind: 'image', url: '' }];
  const restored = JSON.parse(JSON.stringify(shot));
  const refs = storyboardVideoReferences(restored, assets, ['deleted']);
  assert.deepEqual(refs.references.map(asset => asset.id), ['character', 'pose-b', 'pose-a']);
  assert.equal(refs.missingMaterialCount, 3);
  const prompt = videoReferencePrompt(shot.prompt, ['角色', '姿势B', '姿势A'], refs.poses.length);
  assert.match(prompt, /^图片1是角色\n图片2是按剧情发展的人物站位和姿势参考图/);
  assert.match(prompt, /\n图片3是按剧情发展的人物站位和姿势参考图/);
  assert.ok(prompt.endsWith('角色@图片1挥手'));
  assert.equal(videoReferencePrompt(prompt, ['角色', '姿势B', '姿势A'], 2), prompt);
});

test('position video requests use only selected material references, while regular video keeps selected poses', () => {
  const shot = { id: 'shot', prompt: '', referenceAssetIds: ['scene', 'character'], imageAssetIds: ['preview-pose'], poseReferenceAssetIds: ['preview-pose'] };
  const references = storyboardVideoReferences(shot, ['scene', 'character', 'preview-pose'].map(image));
  assert.deepEqual(storyboardVideoRequestReferences(references, 'position-video').map(asset => asset.id), ['scene', 'character']);
  assert.deepEqual(storyboardVideoRequestReferences(references, 'video').map(asset => asset.id), ['scene', 'character', 'preview-pose']);
});

test('old projects select no generated images and lone pose references still receive a mapping', () => {
  assert.deepEqual(storyboardVideoReferences({ id: 'shot', prompt: '', imageAssetId: 'pose' }, [image('pose')]).references, []);
  const prompt = videoReferencePrompt('按剧情移动', ['pose'], 1);
  assert.match(prompt, /^图片1是按剧情发展的人物站位和姿势参考图/);
  assert.equal(videoReferencePrompt(prompt, []), '按剧情移动');
});

test('deleted selected images disappear from numbering without changing the remaining selection order', () => {
  const shot = { id: 'shot', prompt: '', imageAssetIds: ['a', 'b', 'c'], poseReferenceAssetIds: ['c', 'a', 'b'] };
  assert.deepEqual(storyboardVideoReferences(shot, [image('a'), image('b'), image('c')], ['a']).poses.map(asset => asset.id), ['c', 'b']);
});
