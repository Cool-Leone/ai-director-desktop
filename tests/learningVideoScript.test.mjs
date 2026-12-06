import test from 'node:test';
import assert from 'node:assert/strict';
import {generateLearningVideoScript,learningVideoScriptText} from '../src/learningVideoScript.ts';
const reference={name:'参考.mp4',path:'project/video.mp4',originalPath:'original.mp4',byteSize:1,analysis:'旧分析',clips:[{shot:1,start:0,end:1,path:'clip.mp4'}]};
const service={id:'api',baseUrl:'https://api.test/v1',apiKey:'test',model:'vision'};
const task='每个场景列出动作和对白。';

for(const upload of [{fileId:'file'},{url:'https://uploaded.test/full.mp4'}])test(`full video script uses only the script template and one ${upload.url?'url':'file'} attachment`,async()=>{
  const calls=[];
  const result=await generateLearningVideoScript({reference,service,task,signal:new AbortController().signal,progress(){},async invoke(command,args){calls.push(command);assert.equal(command,'upload_ai_file');assert.equal(args.input.path,reference.path);assert.equal(args.input.compressLearningVideo,true);return upload;},async request(source,command,input){calls.push(command);assert.match(source,/脚本/);const content=input.messages[0].content;assert.equal(content.length,2);assert.equal(content[0].text,task);if(upload.url)assert.equal(content[1].video_url.url,upload.url);else assert.equal(content[1].file.filename,reference.name);return '△保持格式\n人物：你好。';}});
  assert.equal(result,'△保持格式\n人物：你好。');assert.deepEqual(calls,['upload_ai_file','chat_with_model']);
});

test('script storage reads independent scripts first and preserves explicitly empty scripts',()=>{
  const outline=[{id:`learning-video:${reference.path}`,script:'旧脚本或分镜'}];
  assert.equal(learningVideoScriptText(reference.path,{},outline),'旧脚本或分镜');
  const archived={learningOriginalTexts:{[reference.path]:{script:'历史脚本',prompt:'旧提示词'}}};
  assert.equal(learningVideoScriptText(reference.path,archived,outline),'历史脚本');
  assert.equal(learningVideoScriptText(reference.path,{...archived,learningVideoScripts:{[reference.path]:'独立脚本'}},outline),'独立脚本');
  assert.equal(learningVideoScriptText(reference.path,{...archived,learningVideoScripts:{[reference.path]:''}},outline),'');
});

test('size, unsupported services and missing templates fail before uploading',async()=>{
  for(const variation of [{reference:{...reference,byteSize:201*1024*1024}},{service:{...service,localUnified:true}},{task:'   '}]){
    let uploads=0;
    await assert.rejects(generateLearningVideoScript({reference,service,task,...variation,signal:new AbortController().signal,progress(){},async invoke(){uploads++;return{fileId:'f'};},async request(){return '脚本';}}));
    assert.equal(uploads,0);
  }
});

test('upload failure, empty results and stopping at either stage never return scripts',async()=>{
  for(const variation of ['upload','missing','empty','cancel-upload','cancel-generation']){
    const abort=new AbortController();let requests=0;
    await assert.rejects(generateLearningVideoScript({reference,service,task,signal:abort.signal,progress(){},async invoke(){if(variation==='upload')throw Error('上传失败');if(variation==='cancel-upload')abort.abort();return variation==='missing'?{}:{fileId:'f'};},async request(){requests++;if(variation==='cancel-generation')abort.abort();return variation==='empty'?'   ':'脚本';}}));
    if(['upload','missing','cancel-upload'].includes(variation))assert.equal(requests,0);
  }
});
