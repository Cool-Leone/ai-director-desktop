import assert from 'node:assert/strict';
import test from 'node:test';
import { automaticGroupRanges, validateSpeechDetection } from '../src/learningAutomaticGrouping.ts';
import { validateGroupRanges } from '../src/learningShotGrouping.ts';

const videoOf = (lengths, frameRate = 24) => {
  let end = 0;
  return { frameRate, draftShots: lengths.map((length, index) => { const start = end; end += length; return { index: index + 1, start, end }; }) };
};
const detection = (duration, speech = [], silent = false) => ({
  audioPresent: true, duration, step: .032, speech, detector: 'test',
  probabilities: Array.from({ length: Math.ceil(duration / .032) }, (_, i) => !silent && speech.some(s => i * .032 >= s.start && i * .032 < s.end) ? .98 : .01),
});

test('automatic grouping honors each duration cap for speech and silent audio', () => {
  const video = videoOf([5,5,5,5,5,5]);
  for (const limit of [10,15,30]) {
    for (const audio of [detection(30), {...detection(0), audioPresent:false}]) {
      const result = automaticGroupRanges(video,audio,limit);
      validateGroupRanges(video,result.ranges,limit);
      assert.ok(result.ranges.every(range=>range.end-range.start<=limit+.000004));
    }
  }
});

test('local grouping retains original boundary near a pause, with full coverage', () => {
  const video = videoOf([5, 5, 5, 5, 5, 4]);
  const result = automaticGroupRanges(video, detection(29, [{ start: 0, end: 14.4 }, { start: 14.8, end: 29 }]));
  validateGroupRanges(video, result.ranges);
  assert.equal(result.ranges.length, 2);
  assert.ok(result.ranges.every(r => [5,10,15,20,25,29].includes(r.end)));
  assert.ok(result.ranges.every(r => r.end - r.start >= 4));
  assert.match(result.analysis.note, /停顿不等于句末/);
});

test('pause away from original cuts never creates a new cut', () => {
  const video = videoOf([10, 10, 8]);
  const result = automaticGroupRanges(video, detection(28, [{ start: 0, end: 13.7 }, { start: 14.3, end: 28 }]));
  assert.equal(result.ranges.length, 3);
  assert.deepEqual(result.ranges.map(r => r.end), [10,20,28]);
  assert.match(result.ranges[0].reason, /连续人声/);
});

test('speech analysis favors a quiet existing boundary over a speech boundary', () => {
  const video = videoOf([5,5,5,5]);
  const result = automaticGroupRanges(video, detection(20, [{ start: 0, end: 9 }, { start: 11, end: 20 }]));
  assert.deepEqual(result.ranges.map(r => r.end), [10,20]);
  assert.match(result.ranges[0].reason, /人声停顿/);
});

test('long single shots are rejected without splitting them', () => {
  for (const fps of [24, 25, 29.97, 60]) for (const duration of [2, 15, 15.01, 17, 31, 47]) {
    const video = videoOf([duration], fps);
    if (duration > 15.000004) { assert.throws(() => automaticGroupRanges(video, detection(duration, [{ start: 0, end: duration }])), /手动拆分/); continue; }
    const result = automaticGroupRanges(video, detection(duration, [{ start: 0, end: duration }]));
    validateGroupRanges(video, result.ranges);
    assert.equal(result.ranges[0].start, 0);
    assert.equal(result.ranges.at(-1).end, duration);
    if (duration >= 4) assert.ok(result.ranges.every(r => r.end - r.start >= 4 - 1e-6));
    for (const r of result.ranges.slice(0, -1)) {
      assert.ok(Math.abs(r.end * fps - Math.round(r.end * fps)) < .00001);
      assert.match(r.reason, /连续人声/);
    }
  }
});

test('silence retains original cut priority; absent audio is explicitly reported', () => {
  const video = videoOf([5,5,5,5,5,5]);
  const result = automaticGroupRanges(video, detection(30));
  assert.deepEqual(result.ranges.map(r => [r.start, r.end]), [[0,15],[15,30]]);
  assert.match(result.analysis.note, /未检测到明显人声/);
  const noAudio = automaticGroupRanges(video, { ...detection(0), audioPresent: false });
  assert.deepEqual(noAudio.ranges.map(r => [r.start, r.end]), [[0,15],[15,30]]);
  assert.equal(noAudio.analysis.audioPresent, false);
  assert.match(noAudio.analysis.note, /未发现音轨/);
});

test('source times remain absolute, short tails are optimized and invalid detections fail', () => {
  const video = { frameRate: 24, draftShots: [{ index: 1, start: 7, end: 15 }, { index: 2, start: 15, end: 24 }] };
  const result = automaticGroupRanges(video, detection(24));
  validateGroupRanges(video, result.ranges);
  assert.equal(result.ranges[0].start, 7);
  assert.ok(result.ranges.every(r => r.end - r.start >= 4));
  for (const value of [null, { ...detection(1), probabilities: [NaN] }, { ...detection(1), speech: [{start:0,end:2}] }, { ...detection(1), audioPresent:false }, { ...detection(1), step:1 }]) {
    assert.throws(() => validateSpeechDetection(value), /无效/);
  }
});
