import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture, importReference } from './learningClips.browser.fixture.mjs';

const assets = page => page.getByRole('navigation',{name:'项目工作流'}).getByRole('button',{name:'AI生成',exact:true});
const table = page => page.getByRole('region',{name:'当前视频分镜表格'});
const dialog = page => page.getByRole('dialog',{name:'镜号划分预览',exact:true});
async function prepare(page) {
  await importReference(page);
  await page.getByRole('button',{name:'返回项目',exact:true}).click();
  await page.evaluate(()=>{
    const library=fixtureContent.mediaLibrary;
    const video={...library.learningReferenceVideo,duration:30,draftShots:Array.from({length:6},(_,i)=>({index:i+1,start:i*5,end:(i+1)*5}))};
    const other={...video,path:'https://fixture.test/second.mp4',name:'second.mp4'};
    const prompts=Object.fromEntries(video.draftShots.map(range=>[`${range.index}:${range.start}:${range.end}`,`场景背景：原分镜${range.index}\n台词：独立保存${range.index}`]));
    library.learningReferenceVideo=video;library.learningReferenceVideos=[video,other];library.learningActiveVideoPath=video.path;
    library.learningShotPrompts={[video.path]:prompts,[other.path]:{}};
    fixtureContent.outline=[{id:`learning-video:${video.path}`,title:video.name,visualPrompt:'原始汇总'},{id:`learning-video:${other.path}`,title:other.name}];
    fixtureCalls=[];
    const originalInvoke=fixtureInvoke;
    fixtureInvoke=async(command,args)=>{
      if(command==='detect_learning_video_speech'){
        fixtureCalls.push({command,args:structuredClone(args)});
        if(window.failAutomatic)throw Error('本地检测测试失败');
        if(window.holdAutomatic)return new Promise(resolve=>{window.finishAutomatic=resolve;});
        return {audioPresent:true,duration:30,step:.032,probabilities:Array(938).fill(.01),speech:[],detector:'Silero VAD fixture'};
      }
      return originalInvoke(command,args);
    };
  });
  await page.locator('.project-card').first().dblclick();
  await assets(page).click();
}
async function choose(page,mode) { await table(page).getByRole('combobox',{name:'镜号划分',exact:true}).selectOption(mode);await dialog(page).waitFor();if(mode==='duration')await dialog(page).getByRole('status').filter({hasText:'自动合并已完成'}).waitFor(); }
async function save(page) { await page.getByRole('button',{name:'自动保存',exact:true}).click(); }

test('manual grouping only selects existing clip boundaries', {timeout:120000}, async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await prepare(page);
    await choose(page,'duration');
    const first=dialog(page).locator('.learning-group-list article').first();
    assert.match(await first.innerText(), /时长 00:15:00/);
    assert.match(await first.innerText(), /原片 00:00:00–00:15:00/);
    const boundary=first.getByRole('combobox',{name:'镜号 01 结束分镜'});
    assert.deepEqual(await boundary.locator('option').evaluateAll(options=>options.map(option=>option.value)),['15']);
    await first.getByRole('button',{name:'拆组',exact:true}).click();
    const split=dialog(page).locator('.learning-group-list article').first();
    assert.equal(await split.getByRole('button',{name:'拆组',exact:true}).isDisabled(),true);
    await dialog(page).getByRole('button',{name:'应用划分',exact:true}).click();
    assert.equal(await table(page).locator('.learning-group-sources').count(), 0);
    assert.match(await table(page).getByRole('textbox',{name:'镜头 01 分镜提示词',exact:true}).inputValue(), /原分镜1/);
    await page.mouse.move(0, 0);
    const firstExpand = table(page).getByRole('button',{name:'展开镜头 01 分镜提示词',exact:true});
    const secondExpand = table(page).getByRole('button',{name:'展开镜头 02 分镜提示词',exact:true});
    assert.equal(await firstExpand.evaluate(element => getComputedStyle(element).opacity), '1');
    assert.equal(await secondExpand.evaluate(element => getComputedStyle(element).opacity), '0');
    assert.equal(await table(page).getByRole('textbox',{name:'镜头 01 分镜提示词',exact:true}).evaluate(element => getComputedStyle(element).paddingRight), '42px');
    await table(page).locator('tbody tr').nth(1).hover();
    assert.equal(await secondExpand.evaluate(element => getComputedStyle(element).opacity), '1');
    await page.mouse.move(0, 0);
    await secondExpand.focus();
    assert.equal(await secondExpand.evaluate(element => getComputedStyle(element).opacity), '1');
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});

test('duration mode previews before applying, preserves originals, supports edits, reaches generation and survives reload', {timeout:120000}, async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await prepare(page);
    assert.equal(await table(page).locator('tbody tr').count(),6);
    const before=await page.evaluate(()=>structuredClone(fixtureContent.mediaLibrary.learningShotPrompts));
    await choose(page,'duration');
    assert.equal(await dialog(page).locator('.learning-group-list article').count(),2);
    await page.screenshot({path:'tmp/automatic-grouping-preview.png',fullPage:true});
    await dialog(page).getByRole('button',{name:'取消',exact:true}).first().click();
    assert.equal(await table(page).locator('tbody tr').count(),6);
    await choose(page,'duration');
    await dialog(page).getByRole('button',{name:'应用划分',exact:true}).click();
    assert.equal(await table(page).locator('tbody tr').count(),2);
    assert.match(await table(page).getByRole('textbox',{name:'镜头 01 分镜提示词',exact:true}).inputValue(),/总时长15s/);
    assert.match(await table(page).getByRole('textbox',{name:'镜头 01 分镜提示词',exact:true}).inputValue(),/原分镜3/);
    assert.doesNotMatch(await table(page).getByRole('textbox',{name:'镜头 01 分镜提示词',exact:true}).inputValue(),/原分镜4/);
    await save(page);
    assert.deepEqual(await page.evaluate(()=>fixtureContent.mediaLibrary.learningShotPrompts),before);
    assert.equal(await page.evaluate(()=>fixtureCalls.filter(c=>c.command==='chat_with_model').length),0);
    assert.equal(await page.evaluate(()=>fixtureCalls.filter(c=>c.command==='upload_ai_file').length),0);
    assert.equal(await page.evaluate(()=>fixtureCalls.filter(c=>c.command==='detect_learning_video_speech').length),2);
    assert.equal(await page.evaluate(()=>fixtureContent.mediaLibrary.learningReferenceVideo.generationGrouping.analysis.method),'silero-vad');
    await table(page).getByRole('button',{name:'调整镜号分组',exact:true}).click();
    await dialog(page).locator('.learning-group-list article').first().getByRole('button',{name:'拆组',exact:true}).click();
    assert.equal(await dialog(page).locator('.learning-group-list article').count(),3);
    await dialog(page).getByRole('button',{name:'应用划分',exact:true}).click();
    assert.equal(await table(page).locator('tbody tr').count(),3);
    await table(page).getByRole('textbox',{name:'镜头 01 分镜提示词',exact:true}).fill('手动分组提示词');
    await table(page).getByRole('textbox',{name:'镜头 01 分镜提示词',exact:true}).blur();
    await page.getByRole('navigation',{name:'AI 生成阶段'}).getByRole('button',{name:'AI生成',exact:true}).click();
    assert.equal(await page.locator('.storyboard-table-body textarea').count(),3);
    assert.equal(await page.getByRole('textbox',{name:'分镜 01 提示词',exact:true}).inputValue(),'手动分组提示词');
    page.once('dialog',d=>d.accept());
    await page.getByRole('button',{name:'重新提取',exact:true}).click();
    assert.equal(await page.locator('.storyboard-table-body textarea').count(),3);
    await assets(page).click();
    await table(page).getByRole('button',{name:'生成提示词',exact:true}).click();
    await page.getByRole('button',{name:'继续生成',exact:true}).click();
    await table(page).getByRole('status').filter({hasText:'已生成 3 镜提示词'}).waitFor();
    assert.match(await table(page).getByRole('textbox',{name:'镜头 01 分镜提示词',exact:true}).inputValue(),/连续动作1/);
    assert.match(await table(page).getByRole('textbox',{name:'镜头 01 分镜提示词',exact:true}).inputValue(),/^镜头 01｜总时长/);
    await save(page);
    assert.deepEqual(await page.evaluate(()=>fixtureContent.mediaLibrary.learningShotPrompts),before);
    const call=await page.evaluate(()=>fixtureCalls.find(c=>c.command==='chat_with_model'));
    assert.match(call.args.input.messages[0].content[0].text,/id="group:24:0-120"/);
    assert.match(call.args.input.messages[0].content[0].text,/组内相对秒数/);
    await page.getByRole('button',{name:'返回项目',exact:true}).click();
    await page.locator('.project-card').first().dblclick();await assets(page).click();
    assert.equal(await table(page).locator('tbody tr').count(),3);
    await choose(page,'single');await dialog(page).getByRole('button',{name:'应用划分',exact:true}).click();
    assert.equal(await table(page).locator('tbody tr').count(),6);
    assert.equal(await table(page).getByRole('textbox',{name:'镜头 01 分镜提示词',exact:true}).inputValue(),before['https://fixture.test/reference.mp4']['1:0:5']);
    await page.getByRole('button',{name:'选择视频 second.mp4',exact:true}).click();
    assert.equal(await table(page).getByRole('combobox',{name:'镜号划分',exact:true}).inputValue(),'single');
    assert.equal(await table(page).getByRole('textbox',{name:'镜头 01 分镜提示词',exact:true}).inputValue(),'');
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
});

test('automatic duration choices recompute and protect manual changes', {timeout:120000}, async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await prepare(page); await choose(page,'duration');
    const limits=dialog(page).getByRole('group',{name:'合并时长上限'});
    const heights=await dialog(page).evaluate(el=>[el.querySelector('.learning-group-limits button'),...el.querySelectorAll('.learning-group-footer button')].map(button=>button.getBoundingClientRect().height));
    assert.deepEqual(heights,[heights[0],heights[0],heights[0]]);
    assert.equal(await limits.getByRole('button',{name:'15 秒'}).getAttribute('aria-pressed'),'true');
    await limits.getByRole('button',{name:'10 秒'}).click();
    await dialog(page).getByRole('status').filter({hasText:'自动合并已完成'}).waitFor();
    assert.equal(await dialog(page).locator('.learning-group-list article').count(),3);
    await dialog(page).locator('.learning-group-list article').first().getByRole('button',{name:'拆组'}).click();
    page.once('dialog',d=>d.dismiss()); await limits.getByRole('button',{name:'30 秒'}).click();
    assert.equal(await limits.getByRole('button',{name:'10 秒'}).getAttribute('aria-pressed'),'true');
    page.once('dialog',d=>d.accept()); await limits.getByRole('button',{name:'30 秒'}).click();
    await dialog(page).getByRole('status').filter({hasText:'自动合并已完成'}).waitFor();
    assert.equal(await dialog(page).locator('.learning-group-list article').count(),1);
    await dialog(page).getByRole('button',{name:'应用划分'}).click();
    await page.waitForFunction(()=>fixtureContent.mediaLibrary.learningReferenceVideo.generationGrouping?.maxDuration === 30);
    assert.equal(await page.evaluate(()=>fixtureContent.mediaLibrary.learningReferenceVideo.generationGrouping.maxDuration),30);
    assert.match(await table(page).getByRole('textbox',{name:'镜头 01 分镜提示词'}).inputValue(),/总时长30s/);
    await table(page).getByRole('button',{name:'调整镜号分组'}).click();
    assert.equal(await limits.getByRole('button',{name:'30 秒'}).getAttribute('aria-pressed'),'true');
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
});

test('grouping selector exposes only single and automatic modes', {timeout:120000}, async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await prepare(page);
    assert.deepEqual(await table(page).getByRole('combobox',{name:'镜号划分',exact:true}).locator('option').allTextContents(),['逐分镜','自动合并']);
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
});

test('automatic analysis failure, cancellation and late completion preserve applied groups; retry stays local', {timeout:120000}, async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await prepare(page);
    await choose(page,'duration');
    await dialog(page).getByRole('button',{name:'应用划分',exact:true}).click();
    await save(page);
    const saved=await page.evaluate(()=>structuredClone(fixtureContent.mediaLibrary.learningReferenceVideo.generationGrouping));
    await table(page).getByRole('button',{name:'调整镜号分组',exact:true}).click();
    await page.evaluate(()=>{window.failAutomatic=true;});
    await dialog(page).getByRole('button',{name:'重新本地分析',exact:true}).click();
    await dialog(page).getByRole('alert').filter({hasText:'本地检测测试失败'}).waitFor();
    assert.equal(await dialog(page).getByRole('button',{name:'应用划分',exact:true}).isDisabled(),true);
    assert.deepEqual(await page.evaluate(()=>fixtureContent.mediaLibrary.learningReferenceVideo.generationGrouping),saved);
    await page.evaluate(()=>{window.failAutomatic=false;window.holdAutomatic=true;});
    await dialog(page).getByRole('button',{name:'本地分析',exact:true}).click();
    await page.waitForFunction(()=>!!window.finishAutomatic);
    await dialog(page).getByRole('button',{name:'停止分析',exact:true}).click();
    await page.waitForFunction(()=>fixtureCalls.some(c=>c.command==='cancel_learning_video_clips'));
    await page.evaluate(()=>finishAutomatic({audioPresent:false,duration:0,step:.032,probabilities:[],speech:[],detector:'cancelled'}));
    assert.equal(await dialog(page).getByRole('button',{name:'应用划分',exact:true}).isDisabled(),true);
    await page.evaluate(()=>{window.holdAutomatic=false;});
    await dialog(page).getByRole('button',{name:'本地分析',exact:true}).click();
    await dialog(page).getByRole('status').filter({hasText:'自动合并已完成'}).waitFor();
    await dialog(page).getByRole('button',{name:'取消',exact:true}).first().click();
    await save(page);
    assert.deepEqual(await page.evaluate(()=>fixtureContent.mediaLibrary.learningReferenceVideo.generationGrouping),saved);
    assert.equal(await page.evaluate(()=>fixtureCalls.filter(c=>['upload_ai_file','chat_with_model'].includes(c.command)).length),0);
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
});

test('legacy duration groups stay readable but require local analysis when adjusted', {timeout:120000}, async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await prepare(page);
    await page.getByRole('button',{name:'返回项目',exact:true}).click();
    await page.evaluate(()=>{
      const library=fixtureContent.mediaLibrary,video=library.learningReferenceVideo;
      const grouping={mode:'duration',sourceSignature:JSON.stringify(video.draftShots.map(row=>[`${row.index}:${row.start}:${row.end}`,row.start,row.end])),ranges:[{start:0,end:15},{start:15,end:30}],prompts:{'group:24:0-360':'历史合并提示词'}};
      library.learningReferenceVideo={...video,generationGrouping:grouping};
      library.learningReferenceVideos=library.learningReferenceVideos.map(v=>v.path===video.path?{...v,generationGrouping:grouping}:v);
      window.holdAutomatic=true;
    });
    await page.locator('.project-card').first().dblclick();await assets(page).click();
    assert.equal(await table(page).locator('tbody tr').count(),2);
    assert.equal(await table(page).getByRole('combobox',{name:'镜号划分',exact:true}).locator('option:checked').textContent(),'自动合并');
    await table(page).getByRole('button',{name:'调整镜号分组',exact:true}).click();
    await page.waitForFunction(()=>!!window.finishAutomatic);
    assert.equal(await dialog(page).getByRole('button',{name:'应用划分',exact:true}).isDisabled(),true);
    await dialog(page).getByRole('button',{name:'取消',exact:true}).first().click();
    await page.evaluate(()=>finishAutomatic({audioPresent:false,duration:0,step:.032,probabilities:[],speech:[],detector:'cancelled'}));
    assert.equal(await table(page).locator('tbody tr').count(),2);
    assert.equal(await table(page).getByRole('textbox',{name:'镜头 01 分镜提示词',exact:true}).inputValue(),'历史合并提示词');
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
});
