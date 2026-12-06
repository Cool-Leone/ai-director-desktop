import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSubtitleClips } from '../src/editSubtitles.ts';

test('subtitles align to global frames, keep gaps and languages, and stay inside the preview', () => {
  let id = 0;
  const clips = buildSubtitleClips([
    { start: 2.12, end: 3.46, text: ' 你好，世界。 ' },
    { start: 5.1, end: 6.9, text: 'Hello, world.' },
    { start: 8.1, end: 20, text: '最后一句' },
    { start: 12, end: 13, text: '超出范围' },
    { start: NaN, end: 1, text: '无效' },
    { start: 0, end: 1, text: '' },
  ], 10, 25, 2, () => String(++id), 'faster-whisper', false);
  assert.deepEqual(clips.map(c => [c.track, c.start, c.duration, c.text]), [[2, 2.12, 1.36, '你好，世界。'], [2, 5.12, 1.8, 'Hello, world.'], [2, 8.12, 1.88, '最后一句']]);
  assert.ok(clips.every(c => c.fontSize === 6));
  assert.ok(clips.every(c => c.subtitleSource === 'faster-whisper'));
});

test('overlapping recognition never produces overlapping text and empty recognition stays empty', () => {
  const clips = buildSubtitleClips([{ start: 0, end: 2, text: '一句' }, { start: 1.5, end: 3, text: 'Second.' }], 3, 25, 0, () => 'id');
  assert.equal(clips[1].start, 2);
  assert.equal(clips[1].duration, 1);
  assert.deepEqual(buildSubtitleClips([], 3, 25, 0, () => ''), []);
});
