import test from 'node:test';
import assert from 'node:assert/strict';
import {learningFixture,importReference,extractClips,seekLearningTime, recutSecondShot , prepareDraft } from './learningClips.browser.fixture.mjs';

test('keeps the shot preview paused on a stable frame while the reference video plays',{timeout:90000},async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await importReference(page);
    await extractClips(page);
    await seekLearningTime(page,0.2);
    await page.waitForFunction(()=>{
      const video=document.querySelector('.learning-current-shot video');
      return video?.readyState>=2&&!video.seeking&&Math.abs(video.currentTime-0.2)<0.02;
    });
    await page.evaluate(()=>{
      const shot=document.querySelector('.learning-current-shot video');
      window.shotPreviewProbe={initialTime:shot.currentTime,time:shot.currentTime,seeks:0};
      shot.addEventListener('seeking',()=>window.shotPreviewProbe.seeks++);
      shot.addEventListener('timeupdate',()=>window.shotPreviewProbe.time=shot.currentTime);
      const main=document.querySelector('[aria-label="参考视频播放器"]');
      main.muted=true;
      window.mainPlaybackPromise=main.play();
    });
    await page.waitForFunction(()=>document.querySelector('[aria-label="参考视频播放器"]')?.currentTime>1.2);
    const preview=await page.evaluate(()=>({paused:document.querySelector('.learning-current-shot video').paused,time:document.querySelector('.learning-current-shot video').currentTime,...window.shotPreviewProbe}));
    assert.equal(preview.paused,true);
    assert.equal(preview.seeks,0);
    assert.ok(Math.abs(preview.time-preview.initialTime)<0.01);
    await page.getByLabel('参考视频播放器').evaluate(video=>video.pause());
    await page.waitForFunction(()=>{
      const main=document.querySelector('[aria-label="参考视频播放器"]');
      const shot=document.querySelector('.learning-current-shot video');
      return Math.abs(shot.currentTime-(main.currentTime-1))<0.1;
    });
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});

test('one generation action detects once and preserves edited cuts when regenerated',{timeout:90000},async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await importReference(page);
    const generate=page.getByRole('button',{name:'生成全部片段',exact:true});
    assert.equal(await page.getByRole('button',{name:'提取分镜片段',exact:true}).count(),0);
    await page.evaluate(()=>{fixtureDetectFail=true;});
    await generate.click();
    await page.getByRole('alert').filter({hasText:'测试检测失败'}).waitFor();
    await page.evaluate(()=>{fixtureDetectFail=false;fixtureDetectBlock=true;});
    await generate.click();
    await page.waitForFunction(()=>!!window.fixtureDetectReject);
    await page.getByRole('button',{name:'停止',exact:true}).click();
    await page.getByRole('button',{name:'停止',exact:true}).waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>fixtureContent.mediaLibrary.learningReferenceVideo.clips),undefined);
    await page.evaluate(()=>{fixtureDetectBlock=false;});
    await extractClips(page);
    assert.equal(await page.getByRole('button',{name:'重新提取',exact:true}).count(),0);
    const detections=await page.evaluate(()=>fixtureCalls.filter(c=>c.command==='detect_learning_video_clips').length);
    await recutSecondShot(page,1.25);
    await seekLearningTime(page,1.5);
    assert.equal(await page.locator('.learning-current-shot-range').innerText(),'00:01:06–00:02:00 · 00:00:18');
    await generate.click();
    await page.waitForFunction(()=>fixtureContent.mediaLibrary.learningReferenceVideo.clips?.[0]?.end===1.25 && !fixtureContent.mediaLibrary.learningReferenceVideo.draftShots);
    await generate.click();
    await page.waitForFunction(()=>fixtureCalls.filter(c=>c.command==='render_learning_video_clips').length===3);
    await page.waitForFunction(()=>!document.querySelector('.learning-timeline-toolbar .primary-button').disabled);
    assert.deepEqual(await page.evaluate(()=>fixtureContent.mediaLibrary.learningReferenceVideo.clips.map(c=>[c.start,c.end])),[[0,1.25],[1.25,2],[2,3]]);
    assert.equal(await page.evaluate(()=>fixtureCalls.filter(c=>c.command==='detect_learning_video_clips').length),detections);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
test('detects, edits and renders clips without screenshot actions, preserving files and state on cancellation or failure',{timeout:120000},async()=>{
  const {browser,page,errors}=await learningFixture();
  try{
    await importReference(page);
    await prepareDraft(page);
    assert.equal(await page.getByRole('button',{name:'补截当前画面',exact:true}).count(),0);
    assert.equal(await page.getByRole('button',{name:'生成文档',exact:true}).count(),0);
    await page.getByRole('button',{name:'生成全部片段',exact:true}).waitFor();
    assert.equal(await page.locator('.learning-timeline-segment').count(),3);
    await seekLearningTime(page,1.5);
    await recutSecondShot(page,1.25);
    await seekLearningTime(page,2.5);
    await page.getByRole('button',{name:'合并镜头3与上一镜',exact:true}).click();
    assert.equal(await page.locator('.learning-timeline-segment').count(),2);
    await seekLearningTime(page,2);
    await page.getByRole('button',{name:'在当前时间补切',exact:true}).click();
    assert.equal(await page.locator('.learning-timeline-segment').count(),3);
    await page.getByRole('button',{name:'生成全部片段',exact:true}).click();
    await page.waitForFunction(()=>fixtureContent.mediaLibrary?.learningReferenceVideo?.clips?.length===3);
    const video=await page.evaluate(()=>fixtureContent.mediaLibrary.learningReferenceVideo);
    assert.deepEqual(video.clips.map(c=>[c.start,c.end]),[[0,1.25],[1.25,2],[2,3]]);
    assert.deepEqual(video.frames,[]);
    assert.equal(await page.locator('.learning-current-shot img').count(),0);
    assert.equal(await page.locator('.learning-current-shot video').count(),1);
    assert.equal(await page.evaluate(()=>fixtureContent.mediaLibrary.assets.filter(a=>a.source==='TransNetV2 分镜片段').length),3);
    await seekLearningTime(page,0);
    await page.getByRole('button',{name:'播放镜头1片段',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('.learning-current-shot video')?.paused);
    assert.equal(await page.getByRole('dialog',{name:'分镜片段预览'}).count(),0);
    await page.getByRole('button',{name:'暂停镜头1片段',exact:true}).click();
    await page.getByRole('button',{name:'返回项目',exact:true}).click();await page.locator('.project-card').first().dblclick();
    assert.equal(await page.locator('.learning-timeline-segment').count(),3);
    assert.equal(await page.getByRole('button',{name:'重新提取',exact:true}).count(),0);
    await seekLearningTime(page,1.5);
    await recutSecondShot(page,1);
    await page.evaluate(()=>{window.fixtureRenderBlock=true;});
    await page.getByRole('button',{name:'生成全部片段',exact:true}).click();
    await page.waitForFunction(()=>!!window.fixtureRenderReject);
    await page.getByRole('button',{name:'停止',exact:true}).click();
    await page.getByRole('button',{name:'停止',exact:true}).waitFor({state:'detached'});
    assert.deepEqual(await page.evaluate(()=>fixtureContent.mediaLibrary.learningReferenceVideo.clips.map(c=>[c.start,c.end])),[[0,1.25],[1.25,2],[2,3]]);
    await page.evaluate(()=>{window.fixtureRenderBlock=false;window.fixtureRenderFail=true;});
    await page.getByRole('button',{name:'生成全部片段',exact:true}).click();
    await page.getByRole('alert').filter({hasText:'测试切割失败'}).waitFor();
    assert.equal(await page.evaluate(()=>fixtureContent.mediaLibrary.learningReferenceVideo.clips.length),3);
    await page.evaluate(()=>{window.fixtureRenderFail=false;});
    await page.getByRole('button',{name:'生成全部片段',exact:true}).click();
    await page.waitForFunction(()=>fixtureContent.mediaLibrary.learningReferenceVideo.clips[0].end===1);
    await page.screenshot({path:'tmp/learning-clips-preview.png',fullPage:true});
    assert.ok(!await page.evaluate(()=>fixtureCalls.some(c=>/capture_learning|extract_learning_video_shots|read_image_attachment/.test(c.command))));
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
