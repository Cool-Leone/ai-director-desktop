import test from 'node:test';
import assert from 'node:assert/strict';
import {generateVideoStoryboard,parseVideoStoryboard,parseStoryboardTime,parseLearningShotPrompt} from '../src/learningVideoStoryboard.ts';
import {learningShotRows} from '../src/learningShotRows.ts';
import {buildShotGrouping} from '../src/learningShotGrouping.ts';
const reference={name:'reference.mp4',path:'original.mp4',originalPath:'external.mp4',byteSize:1,clips:[{shot:1,start:0,end:1,path:'clip-1.mp4'},{shot:2,start:1,end:2,path:'clip-2.mp4'}]};
const service={id:'gm',baseUrl:'https://api.test/v1',apiKey:'test',model:'video'};
const response=video=>JSON.stringify({shots:learningShotRows(video).map(row=>({id:row.key,prompt:`提示词${row.number}`})).reverse()});
const options={reference,service,task:'每个镜头只需画面与声音',signal:new AbortController().signal,progress(){},async invoke(){return{fileId:'f'};},async request(){return response(reference);}};

test('each mode requests plain text without time-derived IDs',async()=>{
  for (const grouped of [false,true]) {
    const video={...reference,clips:[{shot:1,start:0,end:1,path:'clip.mp4'}]};
    if(grouped) video.generationGrouping=buildShotGrouping(video,'duration',[{start:0,end:1}],{});
    await generateVideoStoryboard({...options,reference:video,async renderGroups(ranges){return ranges.map(row=>({start:row.start,end:row.end,path:'group.mp4'}));},async request(_source,_command,input,validate){
      const text=input.messages[0].content[0].text;
      assert.match(text,grouped ? /自动合并片段/ : /逐分镜片段/);
      assert.match(text,/直接返回提示词正文/); assert.doesNotMatch(text,/分镜 id=|group:|时间码格式/);
      await validate('画面正文'); return '画面正文';
    }});
  }
});

test('legacy table parser remains readable without driving new shot boundaries',()=>{
  assert.equal(parseStoryboardTime('01：02：12'),62.5);
  assert.equal(parseVideoStoryboard('| 镜号 | 分镜截图时间 | 分镜提示词 |\n| --- | --- | --- |\n| 01 | 00:00:23 | 内容 |')[0].time,23/24);
});

test('uploads and applies each validated response before starting the next shot',async()=>{
  const calls=[];let applied=0;
  const result=await generateVideoStoryboard({...options,async invoke(command,args){calls.push(args.input.path);return {fileId:args.input.path};},async request(source,command,input,validate){
    const row=learningShotRows(reference)[calls.length-1],content=input.messages[0].content;
    assert.equal(content[1].file.file_id,`clip-${calls.length}.mp4`);
    const raw=`提示词${row.number}`;await validate(raw);return raw;
  },async apply(result){applied++;assert.equal(calls.length,applied);assert.equal(result.rows.length,1);assert.match(result.raw,new RegExp(`提示词0${applied}`));}});
  assert.deepEqual(calls,['clip-1.mp4','clip-2.mp4']);assert.equal(applied,2);
  assert.deepEqual(result.rows,[{id:'1:0:1',prompt:'提示词01'},{id:'2:1:2',prompt:'提示词02'}]);
});

test('keeps applied shots when a later response fails or is cancelled',async()=>{
  for (const failure of ['invalid','cancel']) {
    const abort=new AbortController(), applied=[];let requests=0;
    await assert.rejects(generateVideoStoryboard({...options,signal:abort.signal,async request(_source,_command,input){
      requests++;
      if(requests===2){if(failure==='cancel') abort.abort();return '';}
      return '已完成';
    },async apply(result){applied.push(result);}}));
    assert.equal(applied.length,1);assert.equal(applied[0].rows[0].prompt,'已完成');
  }
});

test('edited ranges require newly rendered clips',async()=>{
  const edited={...reference,draftShots:[{index:1,start:0,end:1.25},{index:2,start:1.25,end:2}]};
  await assert.rejects(generateVideoStoryboard({...options,reference:edited}),/尚无独立视频片段/);
});

test('invalid responses and persistence errors are surfaced',async()=>{
  await assert.rejects(generateVideoStoryboard({...options,async request(source,command,input,validate){await validate('  ');return '  ';},async apply(){assert.fail('empty reply must not be applied');}}),/空分镜/);
  await assert.rejects(generateVideoStoryboard({...options,async request(){return '内容';},async apply(){throw Error('保存失败');}}),/保存失败/);
});

test('binds non-empty plain text to the locally selected clip',()=>{
  assert.deepEqual(parseLearningShotPrompt('  内容\n第二行  ','group:local'),[{id:'group:local',prompt:'内容\n第二行'}]);
  assert.throws(()=>parseLearningShotPrompt('  ','group:local'),/空分镜/);
});

test('empty ranges and unsupported providers stop before upload',async()=>{
  for(const variation of [{reference:{...reference,clips:undefined}},{reference:{...reference,draftShots:[]}},{service:{...service,localUnified:true}}]){
    let uploads=0;
    await assert.rejects(generateVideoStoryboard({...options,...variation,async invoke(){uploads++;return{fileId:'f'};}}));
    assert.equal(uploads,0);
  }
});

test('upload failures, missing uploads, empty results and cancellation never return partial results',async()=>{
  for(const variation of ['upload','missing','empty','cancel-upload','cancel-reply']){
    const abort=new AbortController();let requests=0;
    await assert.rejects(generateVideoStoryboard({...options,signal:abort.signal,async invoke(){if(variation==='upload')throw Error('上传失败');if(variation==='cancel-upload')abort.abort();return variation==='missing'?{}:{fileId:'f'};},async request(){requests++;if(variation==='cancel-reply')abort.abort();return variation==='empty'?'':response(reference);}}));
    if(['upload','missing','cancel-upload'].includes(variation))assert.equal(requests,0);
  }
});
