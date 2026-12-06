import assert from 'node:assert/strict';
import test from 'node:test';
import { pendingStoryboardVideoResults } from '../src/storyboardVideoResults.ts';

const entry = (id, overrides = {}) => ({ id, projectId: 'project', command: 'generate_test_video', status: 'success', chapterId: 'chapter', shotId: 'shot',
  finishedAtIso: '2026-11-01T13:15:34.015Z', response: JSON.stringify([{ localPath: 'D:/project/assets/videos/result.mp4' }]), request: { input: { prompt: '原始提示词' } }, ...overrides });

test('restores only completed video receipts for the original project and shot, once', () => {
  const entries = [entry('completed'), entry('pending', { status: 'pending' }), entry('failed', { status: 'error' }), entry('other', { projectId: 'other' }),
    entry('test', { shotId: undefined }), entry('chat', { chapterId: undefined }), entry('image', { command: 'generate_test_image' }), entry('applied'),
    entry('invalid', { response: '{bad' }), entry('empty', { response: '[]' }), entry('missing-path', { response: '[{"sourceUrl":"https://example.com/video"}]' })];
  const results = pendingStoryboardVideoResults(entries, 'project', ['applied']);
  assert.deepEqual(results.map(result => result.entry.id), ['completed']);
  assert.equal(results[0].prompt, '原始提示词');
  assert.equal(results[0].videos[0].localPath, 'D:/project/assets/videos/result.mp4');
  assert.deepEqual(pendingStoryboardVideoResults(entries, 'project', ['completed', 'applied']), []);
});

test('replays completed results in completion order, including position videos', () => {
  const results = pendingStoryboardVideoResults([entry('newer'), entry('older', { finishedAtIso: '2026-11-01T12:00:00Z', storyboardKind: 'position-video' })], 'project');
  assert.deepEqual(results.map(result => result.entry.id), ['older', 'newer']);
  assert.equal(results[0].entry.storyboardKind, 'position-video');
});
