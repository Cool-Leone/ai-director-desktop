import test from 'node:test';
import assert from 'node:assert/strict';
import {learningFixture,importReference,extractClips,loadSavedDraft} from './learningClips.browser.fixture.mjs';
import {defaultLearningVideoPrompt} from '../src/learningVideoPrompt.ts';
test('analyzes the full video once without generating clips and blocks unsupported providers',{timeout:120000},async()=>{
  const {browser,page,errors}=await learningFixture();
  try{
    await importReference(page);
    assert.equal(await page.getByRole('group',{name:'分析发送方式'}).count(),0);
    assert.equal(await page.locator('.learning-video-send-panel').count(),0);
    await page.getByRole('button',{name:'分析视频',exact:true}).click();
    await page.waitForFunction(()=>fixtureContent.storyTheme.guide.includes('连续动作'));
    const requests=await page.evaluate(()=>fixtureCalls.filter(c=>c.command==='chat_with_model'));
    assert.equal(requests.length,1);
    assert.equal(requests[0].args.input.messages[0].content.filter(p=>p.type==='video_url').length,1);
    assert.equal(requests[0].args.input.messages[0].content[1].video_url.url,'https://uploaded.test/reference.mp4');
    assert.equal(await page.evaluate(()=>fixtureCalls.filter(c=>c.command==='upload_ai_file').length),1);
    assert.equal(await page.evaluate(()=>fixtureCalls.filter(c=>/^(detect|render)_learning_video_clips$/.test(c.command)).length),0);
    await page.getByRole('button',{name:'返回项目',exact:true}).click();await page.locator('.project-card').first().dblclick();
    assert.match(await page.getByLabel('视频分析与创意',{exact:true}).inputValue(),/连续动作/);
    await page.locator('.learning-video-analysis-actions .framework-provider-button').click();
    await page.locator('.framework-provider-menu button').filter({hasText:'DeepSeek'}).click();
    assert.equal(await page.getByRole('button',{name:'分析视频',exact:true}).isDisabled(),true);
    assert.equal(await page.getByRole('button',{name:'生成全部片段',exact:true}).isEnabled(),true);
    await page.getByText('当前 Agent 不支持视频附件，请选择支持视频的 AgentAPI 服务。',{exact:true}).waitFor();
    assert.ok(!await page.evaluate(()=>fixtureCalls.some(c=>c.command==='read_image_attachment')));
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('legacy mode and unrendered cuts do not append instructions to the full video request',{timeout:120000},async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await importReference(page);await extractClips(page);
    await page.getByRole('button',{name:'返回项目',exact:true}).click();
    await page.evaluate(()=>{
      fixtureContent.mediaLibrary.learningAnalysisMode='both';
      fixtureContent.mediaLibrary.learningReferenceVideo.mode='both';
      fixtureContent.mediaLibrary.learningReferenceVideos[0].mode='both';
    });
    await page.locator('.project-card').first().dblclick();
    await loadSavedDraft(page,[[0,1.25],[1.25,3]]);
    const rendersBefore=await page.evaluate(()=>fixtureCalls.filter(c=>/^(detect|render)_learning_video_clips$/.test(c.command)).length);
    await page.getByRole('button',{name:'分析视频',exact:true}).click();
    await page.waitForFunction(()=>fixtureContent.storyTheme.guide.includes('连续动作'));
    const calls=await page.evaluate(()=>fixtureCalls);
    const requests=calls.filter(c=>c.command==='chat_with_model');
    const uploads=calls.filter(c=>c.command==='upload_ai_file');
    assert.equal(requests.length,1);
    assert.deepEqual(uploads.map(c=>c.args.input.path),['https://fixture.test/reference.mp4']);
    assert.equal(requests[0].args.input.messages[0].content[0].text,defaultLearningVideoPrompt);
    assert.equal(calls.filter(c=>/^(detect|render)_learning_video_clips$/.test(c.command)).length,rendersBefore);
    assert.deepEqual(await page.evaluate(()=>fixtureContent.mediaLibrary.learningReferenceVideo.draftShots.map(s=>[s.start,s.end])),[[0,1.25],[1.25,3]]);
    await page.screenshot({path:'tmp/learning-full-video-analysis.png',fullPage:true});
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('upload failures keep existing notes and do not generate or fall back to clips',{timeout:120000},async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await importReference(page);
    await page.getByLabel('视频分析与创意',{exact:true}).fill('原学习笔记');
    await page.evaluate(()=>{fixtureUploadFail=true;});
    await page.getByRole('button',{name:'分析视频',exact:true}).click();
    await page.getByRole('alert').filter({hasText:'测试上传失败'}).waitFor();
    assert.equal(await page.getByLabel('视频分析与创意',{exact:true}).inputValue(),'原学习笔记');
    assert.equal(await page.evaluate(()=>fixtureCalls.filter(c=>c.command==='chat_with_model'||/^(detect|render)_learning_video_clips$/.test(c.command)).length),0);
    assert.equal(await page.getByRole('button',{name:'分析视频',exact:true}).isEnabled(),true);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
