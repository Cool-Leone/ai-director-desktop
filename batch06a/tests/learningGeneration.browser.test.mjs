import test from 'node:test';
import assert from 'node:assert/strict';
import {learningFixture,importReference,extractClips,loadSavedDraft} from './learningClips.browser.fixture.mjs';
test('original shot table sends one full video with the storyboard template and times, previews clips and keeps edits on failure',{timeout:120000},async()=>{
  const {browser,page,errors}=await learningFixture();
  try{
    await importReference(page);await extractClips(page);
    await page.getByRole('navigation',{name:'创作阶段'}).getByRole('button',{name:'原分镜',exact:true}).click();
    const table=page.getByRole('region',{name:'当前视频分镜表格'});
    assert.equal(await table.locator('tbody tr').count(),3);
    assert.equal(await table.locator('tbody video').count(),3);
    assert.equal(await table.locator('tbody img').count(),0);
    await table.getByRole('button',{name:'生成提示词',exact:true}).click();
    await page.waitForFunction(()=>Object.values(fixtureContent.mediaLibrary.learningShotPrompts?.[fixtureContent.mediaLibrary.learningReferenceVideo.path]??{}).length===3);
    const first=table.getByRole('textbox',{name:'镜头 01 分镜提示词',exact:true});
    assert.match(await first.inputValue(),/连续动作/);
    const calls=await page.evaluate(()=>fixtureCalls);
    const uploads=calls.filter(c=>c.command==='upload_ai_file');
    const requests=calls.filter(c=>c.command==='chat_with_model');
    assert.equal(uploads.length,1);assert.equal(requests.length,1);
    assert.equal(uploads[0].args.input.path,'https://fixture.test/reference.mp4');
    const text=requests[0].args.input.messages[0].content[0].text;
    assert.equal(text.split('逐镜描述实际视频').length,2);
    assert.match(text,/镜头03；id="3:2:3"；原片 2.000000–3.000000 秒/);
    assert.equal(requests[0].args.input.messages[0].content[1].video_url.url,'https://uploaded.test/reference.mp4');
    await page.getByRole('button',{name:'返回项目',exact:true}).click();
    await page.locator('.project-card').first().dblclick();
    await page.getByRole('navigation',{name:'创作阶段'}).getByRole('button',{name:'原分镜',exact:true}).click();
    assert.match(await first.inputValue(),/连续动作/);
    await first.fill('手工编辑内容');await first.blur();
    await page.evaluate(()=>{fixtureUploadFail=true;});
    await table.getByRole('button',{name:'生成提示词',exact:true}).click();
    await page.getByRole('button',{name:'继续生成',exact:true}).click();
    await page.getByRole('alert').filter({hasText:'测试上传失败'}).waitFor();
    assert.equal(await first.inputValue(),'手工编辑内容');
    await table.getByRole('button',{name:'播放镜头 01 视频片段',exact:true}).click();
    await page.getByRole('dialog',{name:'分镜素材预览'}).locator('video').waitFor();
    assert.ok(!await page.evaluate(()=>fixtureCalls.some(c=>c.command==='capture_learning_storyboard_frames')));
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('uses pending ranges without cutting video and fills shuffled JSON by id',{timeout:120000},async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await importReference(page);await extractClips(page);
    await loadSavedDraft(page,[[0,1.25],[1.25,3]]);
    await page.evaluate(()=>{fixtureCalls=[];fixtureShotResponse=JSON.stringify({shots:[{id:'2:1.25:3',prompt:'第二镜内容'},{id:'1:0:1.25',prompt:'第一镜内容'}]});});
    await page.getByRole('navigation',{name:'创作阶段'}).getByRole('button',{name:'原分镜',exact:true}).click();
    const table=page.getByRole('region',{name:'当前视频分镜表格'});
    await table.getByRole('button',{name:'生成提示词',exact:true}).click();
    await table.getByRole('status').filter({hasText:'已生成 2 镜提示词'}).waitFor();
    assert.deepEqual(await table.locator('tbody textarea').evaluateAll(fields=>fields.map(f=>f.value)),['第一镜内容','第二镜内容']);
    const calls=await page.evaluate(()=>fixtureCalls);
    assert.equal(calls.filter(c=>/^(detect|render)_learning_video_clips$/.test(c.command)).length,0);
    assert.equal(calls.filter(c=>c.command==='chat_with_model').length,1);
    assert.deepEqual(await page.evaluate(()=>fixtureContent.mediaLibrary.learningReferenceVideo.draftShots.map(r=>[r.start,r.end])),[[0,1.25],[1.25,3]]);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('malformed, missing, duplicate and unknown shots preserve every existing prompt',{timeout:120000},async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await importReference(page);await extractClips(page);
    await page.getByRole('navigation',{name:'创作阶段'}).getByRole('button',{name:'原分镜',exact:true}).click();
    const table=page.getByRole('region',{name:'当前视频分镜表格'});
    await table.getByRole('textbox',{name:'镜头 01 分镜提示词',exact:true}).fill('保留手工内容');
    const valid=[{id:'1:0:1',prompt:'新一'},{id:'2:1:2',prompt:'新二'},{id:'3:2:3',prompt:'新三'}];
    for(const [response,reason] of [['不是JSON','有效的分镜 JSON'],[JSON.stringify({shots:valid.slice(0,2)}),'分镜不完整'],[JSON.stringify({shots:[...valid,valid[0]]}),'重复'],[JSON.stringify({shots:[...valid,{id:'wrong',prompt:'错'}]}),'未知']]) {
      await page.evaluate(response=>{fixtureShotResponse=response;},response);
      await table.getByRole('button',{name:'生成提示词',exact:true}).click();
      await page.getByRole('button',{name:'继续生成',exact:true}).click();
      await table.getByRole('alert').filter({hasText:reason}).waitFor();
      await page.waitForFunction(()=>fixtureLogs[0]?.status==='error');
      assert.equal(await page.evaluate(()=>fixtureLogs[0].response),response);
      assert.deepEqual(await table.locator('tbody textarea').evaluateAll(fields=>fields.map(f=>f.value)),['保留手工内容','','']);
    }
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('completion waits for saving, and a save failure keeps the raw reply and reports failure',{timeout:120000},async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await importReference(page);await extractClips(page);
    await page.getByRole('navigation',{name:'创作阶段'}).getByRole('button',{name:'原分镜',exact:true}).click();
    const table=page.getByRole('region',{name:'当前视频分镜表格'});
    await page.evaluate(()=>{
      const original=window.fixtureInvoke;
      window.fixtureHoldShotSave=true;
      window.fixtureInvoke=async(command,args)=>{
        if(command==='save_project_content' && window.fixtureHoldShotSave && args.content.mediaLibrary?.learningShotPrompts) {
          await new Promise((resolve,reject)=>{window.fixtureReleaseShotSave={resolve,reject};});
        }
        return original(command,args);
      };
    });
    await table.getByRole('button',{name:'生成提示词',exact:true}).click();
    await page.waitForFunction(()=>Boolean(window.fixtureReleaseShotSave));
    assert.equal(await page.evaluate(()=>fixtureLogs[0].status),'pending');
    assert.equal(await page.evaluate(()=>fixtureContent.mediaLibrary.learningShotPrompts),undefined);
    await table.getByRole('status').filter({hasText:'正在保存'}).waitFor();
    assert.match(await table.getByRole('textbox',{name:'镜头 01 分镜提示词',exact:true}).inputValue(),/连续动作/);
    await page.evaluate(()=>fixtureReleaseShotSave.reject(Error('测试磁盘写入失败')));
    await table.getByRole('alert').filter({hasText:'已回填，但保存失败'}).waitFor();
    await page.waitForFunction(()=>fixtureLogs[0]?.status==='error');
    assert.match(await page.evaluate(()=>fixtureLogs[0].error),/测试磁盘写入失败/);
    assert.equal(JSON.parse(await page.evaluate(()=>fixtureLogs[0].response)).shots.length,3);
    assert.equal(await table.getByRole('status').count(),0);
    await page.evaluate(()=>{window.fixtureHoldShotSave=false;});
    await page.getByRole('button',{name:'保存失败',exact:true}).click();
    await page.waitForFunction(()=>Object.keys(fixtureContent.mediaLibrary.learningShotPrompts??{}).length===1);
    await table.getByRole('button',{name:'生成提示词',exact:true}).click();
    await page.getByRole('button',{name:'继续生成',exact:true}).click();
    await table.getByRole('status').filter({hasText:'已生成 3 镜提示词'}).waitFor();
    assert.equal(await page.evaluate(()=>fixtureLogs[0].status),'success');
    assert.equal(JSON.parse(await page.evaluate(()=>fixtureLogs[0].response)).shots.length,3);
    const saved=await page.evaluate(()=>{
      const lib=fixtureContent.mediaLibrary,path=lib.learningReferenceVideo.path;
      return {prompts:lib.learningShotPrompts[path],table:lib.learningReferenceVideo.storyboardTable,shots:lib.storyboards[`learning-video:${path}`].shots,visual:fixtureContent.outline.find(n=>n.id===`learning-video:${path}`).visualPrompt};
    });
    assert.equal(Object.keys(saved.prompts).length,3);
    assert.equal(JSON.parse(saved.table).shots.length,3);
    assert.equal(saved.shots[0].prompt,saved.prompts['1:0:1']);
    assert.match(saved.visual,/连续动作1/);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('editing or cancelling during generation prevents a late response from overwriting prompts',{timeout:120000},async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await importReference(page);await extractClips(page);
    await page.getByRole('navigation',{name:'创作阶段'}).getByRole('button',{name:'原分镜',exact:true}).click();
    const table=page.getByRole('region',{name:'当前视频分镜表格'});
    const response=JSON.stringify({shots:[{id:'1:0:1',prompt:'AI一'},{id:'2:1:2',prompt:'AI二'},{id:'3:2:3',prompt:'AI三'}]});
    for(const action of ['edit','cancel']) {
      await page.evaluate(()=>{fixtureBlock=true;fixtureFinish=undefined;});
      await table.getByRole('button',{name:'生成提示词',exact:true}).click();
      if(action==='cancel')await page.getByRole('button',{name:'继续生成',exact:true}).click();
      await page.waitForFunction(()=>typeof fixtureFinish==='function');
      if(action==='edit')await table.getByRole('textbox',{name:'镜头 02 分镜提示词',exact:true}).fill('生成期间的修改');
      else await table.getByRole('button',{name:'停止',exact:true}).click();
      await page.evaluate(response=>{fixtureBlock=false;fixtureFinish(response);},response);
      if(action==='edit')await table.getByRole('alert').filter({hasText:'生成结果未覆盖当前内容'}).waitFor();
      else await table.getByRole('status').filter({hasText:'已停止生成'}).waitFor();
      assert.deepEqual(await table.locator('tbody textarea').evaluateAll(fields=>fields.map(f=>f.value)),['','生成期间的修改','']);
    }
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('screenshot projects show only video clips and retain saved text until clip generation', {timeout:120000}, async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await importReference(page);
    await page.getByRole('button',{name:'返回项目',exact:true}).click();
    await page.evaluate(()=>{
      const library=fixtureContent.mediaLibrary;
      const video={...library.learningReferenceVideo,frames:[{shot:1,start:0,end:3,time:1.5,path:'https://fixture.test/old.jpg',supplemental:false}]};
      library.learningReferenceVideo=video;
      library.learningReferenceVideos=[video];
      library.learningShotPrompts={[video.path]:{'1:0:3':'保留的旧分镜提示词'}};
      library.learningOriginalTexts={[video.path]:{script:'保留的复刻脚本',prompt:'保留的完整提示词'}};
    });
    await page.locator('.project-card').first().dblclick();
    await page.getByRole('navigation',{name:'创作阶段'}).getByRole('button',{name:'原分镜',exact:true}).click();
    const table=page.getByRole('region',{name:'当前视频分镜表格'});
    assert.equal(await table.locator('img').count(),0);
    assert.equal(await table.locator('tbody tr').count(),0);
    await table.getByText('当前视频还没有分镜片段',{exact:true}).waitFor();
    assert.equal(await table.getByRole('button',{name:'查看完整文本',exact:true}).count(),0);
    assert.deepEqual(await page.evaluate(()=>fixtureContent.mediaLibrary.learningOriginalTexts[fixtureContent.mediaLibrary.learningReferenceVideo.path]),{script:'保留的复刻脚本',prompt:'保留的完整提示词'});
    await table.getByRole('button',{name:'前往主题生成片段',exact:true}).click();
    await page.getByRole('region',{name:'视频学习与复刻'}).waitFor();
    await extractClips(page);
    await page.getByRole('navigation',{name:'创作阶段'}).getByRole('button',{name:'原分镜',exact:true}).click();
    assert.equal(await table.locator('tbody video').count(),3);
    assert.equal(await table.locator('img').count(),0);
    await table.getByRole('columnheader',{name:'分镜片段',exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>fixtureContent.mediaLibrary.learningShotPrompts[fixtureContent.mediaLibrary.learningReferenceVideo.path]['1:0:3']),'保留的旧分镜提示词');
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
});
