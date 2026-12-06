import assert from 'node:assert/strict';
import test from 'node:test';
import { extractStoryboardText, learningStoryboardShots } from '../src/storyboardExtraction.ts';
import { learningShotRows, learningShotText } from '../src/learningShotRows.ts';

test('extracts twenty saved table rows by shot number, independent of prompt headings and object order', () => {
  const video = { draftShots: Array.from({ length: 20 }, (_, index) => ({ index: index + 1, start: index * 2, end: index * 2 + 2 })).reverse() };
  const rows = learningShotRows(video);
  const prompts = Object.fromEntries([...rows].reverse().map(row => [row.key, `场景背景：第${row.number}镜\n段落01：这是镜内描述\n镜头运动：向前推近。`]));
  const shots = learningStoryboardShots(video, prompts);
  assert.equal(shots.length, 20);
  assert.deepEqual(shots.map(shot => shot.shotNumber), rows.map(row => row.number));
  assert.deepEqual(shots.map(shot => shot.id), rows.map(row => `learning-shot:${row.key}`));
  assert.deepEqual(shots.map(shot => shot.prompt), rows.map(row => prompts[row.key]));
});

test('pending ranges override clips, empty table cells keep their numbers, stale prompt keys are ignored', () => {
  const video = { draftShots: [{ index: 5, start: 2, end: 3 }, { index: 4, start: 0, end: 2 }], clips: [{ shot: 1, start: 0, end: 3 }] };
  assert.deepEqual(learningStoryboardShots(video, { '4:0:2': '', '5:2:3': '第二镜', '1:0:3': '旧镜头', 'other-video': '其他视频' }), [
    { id: 'learning-shot:4:0:2', shotNumber: '01', prompt: '' },
    { id: 'learning-shot:5:2:3', shotNumber: '02', prompt: '第二镜' },
  ]);
  assert.equal(learningStoryboardShots(video, { '1:0:3': '旧镜头' }), undefined);
  assert.equal(learningStoryboardShots(undefined, {}), undefined);
});

test('legacy combined learning text splits at each shot heading instead of falling back to one shot', () => {
  const video = { clips: [{ shot: 1, start: 0, end: 2.88 }, { shot: 2, start: 2.88, end: 5 }] };
  const rows = learningShotRows(video);
  const text = learningShotText(rows, { '1:0:2.88': '第一镜\n场景背景：山巅', '2:2.88:5': '第二镜\n空间地图：远方' });
  const result = extractStoryboardText(text, true);
  assert.equal(result.recognized, true);
  assert.equal(result.shots.length, 2);
  assert.deepEqual(result.shots.map(shot => shot.shotNumber), ['01', '02']);
  assert.match(result.shots[0].prompt, /^镜头 01｜0.000–2.880s\n第一镜/);
  assert.doesNotMatch(result.shots[0].prompt, /第二镜/);
  assert.match(result.shots[1].prompt, /^镜头 02/);
});

test('recognizes numbered Markdown shot headings and preserves nonconsecutive numbers', () => {
  const result = extractStoryboardText('整体风格：国漫\r\n\r\n## **【镜头 ０１｜0–3s】**\r\n甲\r\n\r\n**镜号：03**\r\n乙\r\n\r\n[分镜20]\r\n丙');
  assert.equal(result.recognized, true);
  assert.deepEqual(result.shots.map(shot => shot.shotNumber), ['01', '03', '20']);
  assert.ok(result.shots.every(shot => shot.prompt.startsWith('整体风格：国漫\n\n')));
  assert.doesNotMatch(result.shots[0].prompt, /镜号：03|分镜20/);
});

test('existing paragraph extraction retains shared preface and multi-shot contents within each paragraph', () => {
  const result = extractStoryboardText('风格说明\n\n# 【段落01｜总时长8s】\n0–2s｜近景\n2–8s｜远景\n\n# 【段落02｜总时长6s】\n内容二');
  assert.equal(result.shots.length, 2);
  assert.match(result.shots[0].prompt, /^风格说明\n\n# 【段落01/);
  assert.match(result.shots[0].prompt, /2–8s｜远景/);
  assert.equal(result.shots[0].shotNumber, undefined);
  assert.match(result.shots[1].prompt, /^风格说明\n\n# 【段落02/);
  assert.deepEqual(extractStoryboardText(''), { shots: [], recognized: false });
  assert.deepEqual(extractStoryboardText('无标题正文'), { shots: [{ prompt: '无标题正文' }], recognized: false });
});

test('learning shot numbers take precedence over inner paragraphs while chapter paragraphs retain inner shots', () => {
  const learning = extractStoryboardText('镜头 01｜0–2s\n段落01：镜内说明\n内容甲\n\n镜头 02｜2–3s\n段落01：镜内说明\n内容乙', true);
  assert.equal(learning.shots.length, 2);
  assert.deepEqual(learning.shots.map(shot => shot.shotNumber), ['01', '02']);
  assert.match(learning.shots[0].prompt, /段落01：镜内说明/);
  assert.doesNotMatch(learning.shots[0].prompt, /内容乙/);
  const chapter = extractStoryboardText('# 【段落01】\n镜头01：近景\n镜头02：远景\n# 【段落02】\n镜头03：全景');
  assert.equal(chapter.shots.length, 2);
  assert.match(chapter.shots[0].prompt, /镜头01：近景\n镜头02：远景/);
});
