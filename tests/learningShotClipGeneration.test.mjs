import test from 'node:test';
import assert from 'node:assert/strict';
import { generateVideoStoryboard } from '../src/learningVideoStoryboard.ts';

const service = {id:'api',baseUrl:'https://example.test',apiKey:'key',model:'vision'};
const makeVideo = count => ({name:'source.mp4',path:'source.mp4',byteSize:300 * 1024 * 1024,clips:Array.from({length:count},(_,i)=>({shot:i+1,start:i,end:i+1,path:`clip-${i+1}.mp4`}))});
const options = reference => {
  const uploads = [], requests = [], progress = [], applied = [];
  return {uploads,requests,progress,applied,options:{reference,service,task:'测试模板',signal:new AbortController().signal,progress:message=>progress.push(message),
    invoke:async (_command,{input})=>{uploads.push(input.path);return {url:`https://uploaded.test/${input.path}`};},
    request:async (_source,_command,input,validate)=>{requests.push(input);const raw=`提示词 ${requests.length}`;await validate(raw);return raw;},
    apply:async result=>applied.push(result)}};
};
test('each shot uploads and sends only its clip, with batches of at most 20',async()=>{
  const fixture=options(makeVideo(21));
  const result=await generateVideoStoryboard(fixture.options);
  assert.equal(result.rows.length,21);
  assert.deepEqual(fixture.uploads,Array.from({length:21},(_,i)=>`clip-${i+1}.mp4`));
  assert.equal(fixture.requests.length,21);
  for (const [i,request] of fixture.requests.entries()) assert.equal(request.messages[0].content[1].video_url.url,`https://uploaded.test/clip-${i+1}.mp4`);
  assert.ok(fixture.progress.some(message=>message.includes('第 2/2 批')));
  assert.equal(fixture.applied.length,21);
});
test('missing clips and invalid model results never apply',async()=>{
  const missing=options({...makeVideo(1),clips:[],draftShots:[{index:1,start:0,end:1}]});
  await assert.rejects(generateVideoStoryboard(missing.options),/尚无独立视频片段/);
  assert.equal(missing.uploads.length,0);
  const invalid=options(makeVideo(1));
  invalid.options.request=async()=>'';
  await assert.rejects(generateVideoStoryboard(invalid.options),/空分镜/);
  assert.equal(invalid.applied.length,0);
});
