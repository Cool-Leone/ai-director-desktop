import assert from 'node:assert/strict';
import test from 'node:test';
import { applyOptimizedProjectImage, applyProjectImageReplacements } from '../src/projectImageOptimization.ts';

const job = { source: 'old.png', references: ['old.png', 'asset://old.png'] };
const result = { path: 'optimized.jpg', byteSize: 1200 };

test('checkpoint preserves concurrent edits, names, ids, deletions and all shared references', () => {
  const current = { theme: '正在编辑的新主题', mediaLibrary: {
    assets: [{ id: 'stable-id', name: '刚重命名', originalPath: 'old.png', url: 'asset://old.png', byteSize: 21_000_000 }],
    deletedAssetIds: ['deleted-id'], storyboards: { shot: { imageAssetIds: ['stable-id'] } },
  }, aiChat: { messages: [{ text: '新消息', generatedImages: ['old.png'] }] } };
  const next = applyOptimizedProjectImage(current, job, result);
  assert.equal(next.theme, current.theme);
  assert.deepEqual(next.mediaLibrary.deletedAssetIds, current.mediaLibrary.deletedAssetIds);
  assert.deepEqual(next.mediaLibrary.storyboards, current.mediaLibrary.storyboards);
  assert.deepEqual(next.mediaLibrary.assets[0], { id: 'stable-id', name: '刚重命名', originalPath: result.path, url: result.path, byteSize: result.byteSize });
  assert.deepEqual(next.aiChat.messages, [{ text: '新消息', generatedImages: [result.path] }]);
  assert.equal(current.mediaLibrary.assets[0].originalPath, 'old.png');
  assert.deepEqual(applyOptimizedProjectImage(next, job, result), next);
});

test('deleted assets are not recreated when their background job completes', () => {
  const current = { mediaLibrary: { assets: [], deletedAssetIds: ['removed'] } };
  assert.deepEqual(applyOptimizedProjectImage(current, job, result), current);
});

test('late saves cannot bring old image paths or sizes back into the project', () => {
  const mappings = new Map(job.references.map(path => [path, result]));
  const stale = { attachments: [{ kind: 'image', path: 'old.png', size: 21_000_000 }], asset: { referencePath: 'old.png', referenceByteSize: 5_000_000 } };
  const next = applyProjectImageReplacements(stale, mappings);
  assert.equal(next.attachments[0].path, result.path);
  assert.equal(next.attachments[0].size, result.byteSize);
  assert.equal(next.asset.referenceByteSize, result.byteSize);
});
