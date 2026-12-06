import assert from 'node:assert/strict';
import test from 'node:test';
import { activeShotGrouping, buildShotGrouping, durationGroupRanges, generationPromptMap, groupedSourcePrompt, groupRangeKey, learningGenerationRows, shotSourceSignature, validateGroupRanges } from '../src/learningShotGrouping.ts';
import { learningShotRows } from '../src/learningShotRows.ts';
import { learningStoryboardShots } from '../src/storyboardExtraction.ts';
import { generateVideoStoryboard } from '../src/learningVideoStoryboard.ts';

const videoOf = (lengths, frameRate = 24) => {
  let end = 0;
  return { path: 'reference.mp4', name: 'reference.mp4', originalPath: 'original.mp4', byteSize: 1, frameRate, draftShots: lengths.map((length, index) => { const start = end; end += length; return { index: index + 1, start, end }; }) };
};
const promptsOf = video => Object.fromEntries(learningShotRows(video).map(row => [row.key, `原始内容${row.number}`]));
const service = { id: 'test', baseUrl: 'https://fixture.test/v1', apiKey: 'fixture', model: 'video' };

test('group ids use frame rate and frame numbers, while headings use timecode', () => {
  assert.equal(groupRangeKey(0,10.36,25),'group:25:0-259');
  assert.equal(groupRangeKey(0,10.359999999999999,25),'group:25:0-259');
  assert.equal(groupRangeKey(0,10.36,24),'group:24:0-248');
  assert.equal(groupRangeKey(0,1,29.97),'group:29.97:0-29');
  const video=videoOf([10.36],25), grouping=buildShotGrouping(video,'duration',[{start:0,end:10.36}],promptsOf(video));
  assert.match(grouping.prompts['group:25:0-259'],/原片 00:00:00–00:10:09/);
  assert.throws(()=>validateGroupRanges(video,[{start:0,end:.001},{start:.001,end:10.36}]),/同一帧/);
});

test('duration grouping combines consecutive clips, caps at fifteen seconds and avoids short tails', () => {
  for (const [lengths, expected] of [ [[5,5,5,5,5,5], [15,15]], [[5,5,5,2], [10,7]], [[6,6,6], [12,6]], [[3,3,3,3,3,3], [12,6]], [[1,1], [2]] ]) {
    const video = videoOf(lengths), before = JSON.stringify(video);
    const ranges = durationGroupRanges(video);
    assert.deepEqual(ranges.map(r => r.end-r.start), expected);
    validateGroupRanges(video, ranges);
    assert.equal(JSON.stringify(video), before);
  }
});

test('duration caps are configurable, persisted and enforced in group prompts', () => {
  const video=videoOf([5,5,5,5,5,5]), originals=promptsOf(video);
  for (const [limit,count] of [[10,3],[15,2],[30,1]]) {
    const ranges=durationGroupRanges(video,limit);
    assert.equal(ranges.length,count);
    assert.ok(ranges.every(range=>range.end-range.start<=limit+.000004));
    validateGroupRanges(video,ranges,limit);
    const grouping=buildShotGrouping(video,'duration',ranges,originals,limit);
    assert.equal(grouping.maxDuration,limit);
    assert.equal(activeShotGrouping({...video,generationGrouping:grouping})?.maxDuration,limit);
    assert.match(grouping.prompts[groupRangeKey(0,ranges[0].end,video.frameRate)],new RegExp(`总时长${Math.max(4,Math.ceil(ranges[0].end))}s`));
  }
  assert.throws(()=>validateGroupRanges(video,[{start:0,end:15},{start:15,end:30}],10),/不超过 10 秒/);
});

test('long single shots require manual splitting or a higher limit', () => {
  for (const fps of [24,25,29.97,60]) for (const seconds of [15,15.01,30,31,47,100]) {
    const video = videoOf([seconds],fps);
    if (seconds > 15.000004) { assert.throws(() => durationGroupRanges(video), /手动拆分/); continue; }
    const ranges = durationGroupRanges(video);
    validateGroupRanges(video,ranges);
    assert.equal(ranges[0].start,0);
    assert.equal(ranges.at(-1).end,seconds);
    assert.ok(ranges.every(range => range.end-range.start<=15.000004));
    for (const range of ranges.slice(0,-1)) assert.ok(Math.abs(range.end*fps-Math.round(range.end*fps))<0.00001);
  }
});

test('group prompts retain original timed contents and stable identities through save and mode switches', () => {
  const video = videoOf([3,4,5,6]), originals = promptsOf(video), originalCopy = structuredClone(originals);
  const grouping = buildShotGrouping(video,'duration',durationGroupRanges(video),originals);
  const groupedVideo = { ...video, generationGrouping: grouping };
  const rows = learningGenerationRows(groupedVideo);
  assert.equal(rows.length,2);
  assert.equal(rows[0].sources.length,3);
  assert.match(grouping.prompts[rows[0].key], /0–3s｜原分镜 01\n原始内容01/);
  assert.match(grouping.prompts[rows[0].key], /3–7s｜原分镜 02\n原始内容02/);
  assert.match(grouping.prompts[rows[0].key], /7–12s｜原分镜 03\n原始内容03/);
  assert.doesNotMatch(grouping.prompts[rows[0].key], /原始内容04/);
  const shots = learningStoryboardShots(groupedVideo,originals);
  assert.equal(shots[0].id,'learning-shot:group:24:0-288');
  assert.equal(shots[1].shotNumber,'02');
  assert.deepEqual(learningStoryboardShots(JSON.parse(JSON.stringify(groupedVideo)),originals),shots);
  grouping.prompts[rows[0].key]='手工分组编辑';
  const single = { ...groupedVideo,generationGrouping:buildShotGrouping(groupedVideo,'single',[],originals) };
  assert.equal(learningGenerationRows(single).length,4);
  assert.deepEqual(generationPromptMap(single,originals),originalCopy);
  const restored = buildShotGrouping(single,'duration',durationGroupRanges(single),originals);
  assert.equal(restored.prompts[rows[0].key],'手工分组编辑');
  assert.deepEqual(originals,originalCopy);
});

test('edited source boundaries invalidate old grouping, and rebuilding does not reuse stale grouped prompts', () => {
  const video=videoOf([5,5,5,5]), grouping=buildShotGrouping(video,'duration',durationGroupRanges(video),promptsOf(video));
  const changed={...video,generationGrouping:grouping,draftShots:[{index:1,start:0,end:10},{index:2,start:10,end:20}]};
  grouping.prompts[groupRangeKey(0,10,24)]='过期的分组提示词';
  assert.equal(activeShotGrouping(changed),undefined);
  assert.equal(learningGenerationRows(changed).length,2);
  const rebuilt=buildShotGrouping(changed,'duration',durationGroupRanges(changed),promptsOf(changed));
  assert.notEqual(rebuilt.prompts[groupRangeKey(0,10,24)],'过期的分组提示词');
  assert.notEqual(shotSourceSignature(changed),grouping.sourceSignature);
});

test('changing original prompt text rebuilds cached groups and short clips use a supported generation duration', () => {
  const video=videoOf([2]), originals=promptsOf(video);
  const grouped={...video,generationGrouping:buildShotGrouping(video,'duration',durationGroupRanges(video),originals)};
  assert.match(grouped.generationGrouping.prompts[groupRangeKey(0,2,24)],/总时长4s.*片段时长00:02:00/);
  const edited={...originals,'1:0:2':'修改后的原镜'};
  const rebuilt=buildShotGrouping(grouped,'duration',durationGroupRanges(video),edited);
  assert.match(rebuilt.prompts[groupRangeKey(0,2,24)],/修改后的原镜/);
  assert.doesNotMatch(rebuilt.prompts[groupRangeKey(0,2,24)],/原始内容01/);
});

test('partial original shots and invalid ranges are rejected atomically', () => {
  const video=videoOf([20]);
  assert.throws(()=>buildShotGrouping(video,'duration',[{start:0,end:10},{start:10,end:20}],promptsOf(video)),/原分镜边界/);
  for(const ranges of [[],[{start:0,end:16},{start:16,end:20}],[{start:1,end:10},{start:10,end:20}],[{start:0,end:10},{start:11,end:20}],[{start:0,end:12},{start:10,end:20}],[{start:0,end:10}],[{start:0,end:NaN}]]) assert.throws(()=>validateGroupRanges(video,ranges));
  const gapped={...video,draftShots:[{index:1,start:0,end:5},{index:2,start:6,end:10}]};
  assert.throws(()=>durationGroupRanges(gapped));
});

test('grouped generation sends each edited range separately with relative timing', async () => {
  const video=videoOf([5,5,5,5]), originals=promptsOf(video);
  video.generationGrouping=buildShotGrouping(video,'duration',[{start:0,end:10},{start:10,end:20}],originals);
  const rows=learningGenerationRows(video), calls=[];
  const result=await generateVideoStoryboard({reference:video,service,task:'分镜模板',signal:new AbortController().signal,progress(){},
    async renderGroups(ranges){assert.deepEqual(ranges.map(({start,end})=>[start,end]),[[0,10],[10,20]]);return ranges.map((r,i)=>({start:r.start,end:r.end,path:`group-${i}.mp4`}));},
    async invoke(command,args){calls.push(args.input.path);return {fileId:args.input.path};},
    async request(source,command,input,validate){const i=calls.length-1, content=input.messages[0].content;assert.equal(content[1].file.file_id,`group-${i}.mp4`);assert.match(content[0].text,/自动合并片段/);assert.doesNotMatch(content[0].text,/分镜 id=/);const raw=`生成组${i}`;await validate(raw);return raw;}

  });
  assert.deepEqual(result.rows.map(row=>row.id),rows.map(row=>row.key));
  assert.deepEqual(calls,['group-0.mp4','group-1.mp4']);
  assert.deepEqual(originals,promptsOf(video));
});

test('grouped generation rejects invalid cuts and retains completed results', async () => {
  const video=videoOf([5,5,5,5]);video.generationGrouping=buildShotGrouping(video,'duration',[{start:0,end:10},{start:10,end:20}],{});
  const abort=new AbortController();let applied=0,uploads=0;
  const opts={reference:video,service,task:'模板',signal:abort.signal,progress(){},async renderGroups(ranges){return ranges.map((r,i)=>({start:r.start,end:r.end,path:`group-${i}.mp4`}));},async invoke(){uploads++;return {fileId:'file'};},async request(source,command,input){if(uploads===2)throw Error('请求失败');return '内容';},async apply(){applied++;}};
  await assert.rejects(generateVideoStoryboard({...opts,async renderGroups(){return [{start:0,end:20,path:video.path}];}}),/片段无效/);
  assert.equal(uploads,0);
  await assert.rejects(generateVideoStoryboard(opts),/请求失败/);assert.equal(applied,1);
  abort.abort();await assert.rejects(generateVideoStoryboard(opts),/已停止/);assert.equal(applied,1);
});

test('selected non-adjacent groups alone are rendered and generated', async () => {
  const video=videoOf([5,5,5,5,5,5]);
  video.generationGrouping=buildShotGrouping(video,'duration',[{start:0,end:10},{start:10,end:20},{start:20,end:30}],{});
  const rows=learningGenerationRows(video), calls=[], applied=[];
  const result=await generateVideoStoryboard({reference:video,service,task:'模板',selectedIds:[rows[2].key,rows[0].key],signal:new AbortController().signal,progress(){},
    async renderGroups(ranges){assert.deepEqual(ranges.map(r=>[r.start,r.end]),[[0,10],[20,30]]);return ranges.map((r,i)=>({start:r.start,end:r.end,path:`group-${i}.mp4`}));},
    async invoke(command,args){calls.push(args.input.path);return {fileId:args.input.path};},
    async request(source,command,input){return '生成内容';},
    async apply(result){applied.push(result.rows[0].id);}
  });
  assert.deepEqual(calls,['group-0.mp4','group-1.mp4']);
  assert.deepEqual(result.rows.map(row=>row.id),[rows[0].key,rows[2].key]);
  assert.deepEqual(applied,[rows[0].key,rows[2].key]);
});
