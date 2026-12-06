import test from 'node:test';
import assert from 'node:assert/strict';
import {learningFixture,importReference,extractClips} from './learningClips.browser.fixture.mjs';
const scriptTab=page=>page.getByRole('navigation',{name:'创作阶段'}).getByRole('button',{name:'脚本',exact:true});
const scriptPanel=page=>page.getByRole('region',{name:'参考视频脚本',exact:true});
const editor=page=>page.getByRole('textbox',{name:'视频脚本编辑器',exact:true});
const reopen=async page=>{await page.getByRole('button',{name:'返回项目',exact:true}).click();await page.locator('.project-card').first().dblclick();await scriptTab(page).click();};

test('script tab sits between theme and shots and generates with one full video plus the learning script template',{timeout:120000},async()=>{
  const {browser,page,errors}=await learningFixture();
  try{
    assert.deepEqual(await page.getByRole('navigation',{name:'创作阶段'}).locator('button').allTextContents(),['主题','脚本','原分镜']);
    await scriptTab(page).click();
    assert.equal(await editor(page).isDisabled(),true);
    assert.equal(await scriptPanel(page).getByRole('button',{name:'生成脚本',exact:true}).isDisabled(),true);
    await page.getByRole('region',{name:'视频脚本',exact:true}).getByRole('button',{name:'导入视频',exact:true}).click();
    await page.getByRole('button',{name:'选择视频 reference.mp4',exact:true}).waitFor();
    await scriptPanel(page).getByRole('button',{name:'生成脚本',exact:true}).click();
    await scriptPanel(page).getByRole('status').filter({hasText:'脚本已生成并保存'}).waitFor();
    const text=await editor(page).inputValue();assert.match(text,/△少年走近河边/);
    const calls=await page.evaluate(()=>fixtureCalls);
    const uploads=calls.filter(c=>c.command==='upload_ai_file'),requests=calls.filter(c=>c.command==='chat_with_model');
    assert.equal(uploads.length,1);assert.equal(requests.length,1);
    assert.equal(uploads[0].args.input.path,'https://fixture.test/reference.mp4');
    assert.deepEqual(requests[0].args.input.messages[0].content,[{type:'text',text:'按视频生成完整脚本。只返回脚本。'},{type:'video_url',video_url:{url:'https://uploaded.test/reference.mp4'}}]);
    assert.equal(calls.filter(c=>/^(detect|render)_learning_video_clips$/.test(c.command)).length,0);
    await scriptPanel(page).getByRole('button',{name:'🔊 朗读',exact:true}).waitFor();
    await reopen(page);assert.equal(await editor(page).inputValue(),text);
    await page.screenshot({path:'tmp/learning-script-page.png',fullPage:true});
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('each video keeps its script through switching, renaming, shot generation and project reload',{timeout:120000},async()=>{
  const {browser,page,errors}=await learningFixture();
  try{
    await importReference(page);await extractClips(page);await scriptTab(page).click();
    await editor(page).fill('第一条视频脚本');await editor(page).blur();
    await page.evaluate(()=>{fixtureSelected='C:/source/second.mp4';});
    await page.getByRole('region',{name:'视频脚本',exact:true}).getByRole('button',{name:'导入视频',exact:true}).click();
    await page.getByRole('button',{name:'选择视频 second.mp4',exact:true}).waitFor();
    assert.equal(await editor(page).inputValue(),'');
    await editor(page).fill('第二条视频脚本');await editor(page).blur();
    await page.getByRole('button',{name:'重命名视频 second.mp4',exact:true}).click();
    const name=page.getByRole('textbox',{name:'视频显示名称',exact:true});await name.fill('新的名字');await name.press('Enter');
    await page.getByRole('button',{name:'选择视频 reference.mp4',exact:true}).click();
    assert.equal(await editor(page).inputValue(),'第一条视频脚本');
    await page.getByRole('navigation',{name:'创作阶段'}).getByRole('button',{name:'原分镜',exact:true}).click();
    await page.getByRole('region',{name:'当前视频分镜表格'}).getByRole('button',{name:'生成提示词',exact:true}).click();
    await page.getByRole('status').filter({hasText:'已生成 3 镜提示词'}).waitFor();
    await page.getByRole('textbox',{name:'镜头 01 分镜提示词',exact:true}).fill('单独修改分镜');
    await scriptTab(page).click();assert.equal(await editor(page).inputValue(),'第一条视频脚本');
    await page.getByRole('button',{name:'选择视频 新的名字',exact:true}).click();assert.equal(await editor(page).inputValue(),'第二条视频脚本');
    await reopen(page);assert.equal(await editor(page).inputValue(),'第二条视频脚本');
    await page.getByRole('button',{name:'删除视频 新的名字',exact:true}).click();assert.equal(await editor(page).inputValue(),'第一条视频脚本');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('regeneration requires confirmation and failures or editing during generation preserve the current script',{timeout:120000},async()=>{
  const {browser,page,errors}=await learningFixture();
  try{
    await importReference(page);await scriptTab(page).click();await editor(page).fill('已保存脚本');
    const generate=()=>scriptPanel(page).getByRole('button',{name:'生成脚本',exact:true}).click();
    await generate();await page.getByRole('dialog',{name:'重新生成脚本',exact:true}).getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(await page.evaluate(()=>fixtureCalls.filter(c=>c.command==='upload_ai_file').length),0);
    await page.evaluate(()=>{fixtureUploadFail=true;});await generate();await page.getByRole('button',{name:'继续生成',exact:true}).click();
    await scriptPanel(page).getByRole('alert').filter({hasText:'测试上传失败'}).waitFor();assert.equal(await editor(page).inputValue(),'已保存脚本');
    await page.evaluate(()=>{fixtureUploadFail=false;fixtureBlock=true;fixtureFinish=undefined;});await generate();await page.getByRole('button',{name:'继续生成',exact:true}).click();
    await page.waitForFunction(()=>typeof fixtureFinish==='function');await editor(page).fill('生成期间手动修改');
    await page.evaluate(()=>{fixtureBlock=false;fixtureFinish('AI返回脚本');});
    await scriptPanel(page).getByRole('alert').filter({hasText:'脚本已被编辑'}).waitFor();assert.equal(await editor(page).inputValue(),'生成期间手动修改');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('stopping or switching videos discards late script results and unsupported providers remain editable',{timeout:120000},async()=>{
  const {browser,page,errors}=await learningFixture();
  try{
    await importReference(page);await scriptTab(page).click();
    await page.evaluate(()=>{fixtureBlock=true;fixtureFinish=undefined;});
    await scriptPanel(page).getByRole('button',{name:'生成脚本',exact:true}).click();await page.waitForFunction(()=>typeof fixtureFinish==='function');
    await scriptPanel(page).getByRole('button',{name:'停止',exact:true}).click();await page.evaluate(()=>{fixtureFinish('已停止的结果');});
    assert.equal(await editor(page).inputValue(),'');
    await page.evaluate(()=>{fixtureFinish=undefined;});await scriptPanel(page).getByRole('button',{name:'生成脚本',exact:true}).click();await page.waitForFunction(()=>typeof fixtureFinish==='function');
    await page.evaluate(()=>{fixtureSelected='C:/source/second.mp4';});await page.getByRole('region',{name:'视频脚本',exact:true}).getByRole('button',{name:'导入视频',exact:true}).click();
    await page.getByRole('button',{name:'选择视频 second.mp4',exact:true}).waitFor();await page.evaluate(()=>{fixtureBlock=false;fixtureFinish('切换前的结果');});
    assert.equal(await editor(page).inputValue(),'');await page.getByRole('button',{name:'选择视频 reference.mp4',exact:true}).click();assert.equal(await editor(page).inputValue(),'');
    await scriptPanel(page).locator('.framework-provider-button').click();await page.locator('.framework-provider-menu button').filter({hasText:'DeepSeek'}).click();
    assert.equal(await scriptPanel(page).getByRole('button',{name:'生成脚本',exact:true}).isDisabled(),true);
    await scriptPanel(page).getByText('当前 Agent 不支持视频附件，请选择支持视频的 AgentAPI 服务。',{exact:true}).waitFor();
    await editor(page).fill('仍可手动编辑');assert.equal(await editor(page).inputValue(),'仍可手动编辑');assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
