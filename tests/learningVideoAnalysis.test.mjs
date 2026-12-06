import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeLearningReferenceVideo, directVideoUnsupportedReason } from '../src/learningVideoAnalysis.ts';
import { defaultLearningVideoPrompt } from '../src/learningVideoPrompt.ts';
const clips = [{shot:1,start:0,end:1,path:'clip-1.mp4',byteSize:1},{shot:2,start:1,end:3,path:'clip-2.mp4',byteSize:1}];
const reference = {name:'原视频',path:'project/original.mp4',originalPath:'external/original.mp4',byteSize:1,clips,analysis:'OLD_SAVED_ANALYSIS'};
const service = {id:'gm',baseUrl:'https://api.test/v1',apiKey:'key',model:'video'};
for (const mode of [undefined,'shots','video','both']) test(`legacy mode ${mode} uploads the full video once with only the configured prompt`, async () => {
  const calls=[], requests=[];
  const result=await analyzeLearningReferenceVideo({reference:{...reference,mode,frames:[{path:'legacy.jpg'}]},service,signal:new AbortController().signal,progress(){},
    async invoke(command,args){calls.push([command,args]);assert.equal(command,'upload_ai_file');assert.equal(args.input.compressLearningVideo,true);return{fileId:args.input.path};},
    async request(source,command,input){requests.push({source,command,input});assert.ok(!JSON.stringify(input).includes('OLD_SAVED_ANALYSIS'));return '分析结果';}});
  assert.equal(result,'分析结果');
  assert.deepEqual(calls.map(([,args])=>args.input.path),['project/original.mp4']);
  assert.equal(requests.length,1);
  const content=requests[0].input.messages[0].content;
  assert.equal(content.length,2);
  assert.equal(content[1].file.file_id,reference.path);
  assert.equal(content[0].text,defaultLearningVideoPrompt);
});

test('drafts, clips and missing segments never append text to a custom prompt', async()=>{
  for(const variation of [
    {...reference,draftShots:[{index:1,start:0,end:2.5},{index:2,start:2.5,end:3}]},
    {...reference,draftShots:[]},
    {...reference,clips:undefined},
  ]) {
    const calls=[],requests=[];
    await analyzeLearningReferenceVideo({reference:variation,service,systemPrompt:'自定义分析要求',signal:new AbortController().signal,progress(){},
      async invoke(command,args){calls.push([command,args]);return{url:'https://uploaded.test/full.mp4'};},
      async request(source,command,input){requests.push(input);return '结果';}});
    assert.deepEqual(calls.map(([command,args])=>[command,args.input.path]),[['upload_ai_file',reference.path]]);
    assert.equal(requests.length,1);
    const content=requests[0].messages[0].content;
    assert.equal(content[1].video_url.url,'https://uploaded.test/full.mp4');
    assert.equal(content[0].text,'自定义分析要求');
  }
});

test('unsupported services, oversized videos, cancellation and upload failures prevent AI requests', async()=>{
  for(const variation of ['unsupported','size','cancel','upload','empty-upload']) {
    const abort=new AbortController();let sends=0,uploads=0;
    const promise=analyzeLearningReferenceVideo({reference:variation==='size'?{...reference,byteSize:201*1024*1024}:reference,service:variation==='unsupported'?{...service,agentApiFormat:'deepseek-web-chat'}:service,signal:abort.signal,progress(){},
      async invoke(){uploads++;if(variation==='cancel')abort.abort();if(variation==='upload')throw Error('上传失败');return variation==='empty-upload'?{}:{fileId:'file'};},async request(){sends++;return '结果';}});
    await assert.rejects(promise);assert.equal(sends,0);if(['unsupported','size'].includes(variation))assert.equal(uploads,0);
  }
});
test('empty replies and cancellation during generation never replace the analysis',async()=>{
  for(const variation of ['empty','cancel']) {
    const abort=new AbortController();
    await assert.rejects(analyzeLearningReferenceVideo({reference,service,signal:abort.signal,progress(){},async invoke(){return{fileId:'file'};},async request(){if(variation==='cancel')abort.abort();return variation==='empty'?'   ':'结果';}}));
  }
});

test('video capability rules explain supported services and full video size limits',()=>{
  assert.ok(directVideoUnsupportedReason(undefined));
  assert.ok(directVideoUnsupportedReason({...service,localUnified:true}));
  assert.match(directVideoUnsupportedReason(service,{...reference,byteSize:300*1024*1024}),/200MB.*重新导入/);
  assert.equal(directVideoUnsupportedReason(service),'');
});
