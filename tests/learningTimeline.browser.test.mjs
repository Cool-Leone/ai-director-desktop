import test from 'node:test';
import assert from 'node:assert/strict';
import {learningFixture,importReference, recutSecondShot , prepareDraft, extractClips, seekLearningTime, loadSavedDraft } from './learningClips.browser.fixture.mjs';

const cuts=page=>page.locator('.learning-timeline-cut').evaluateAll(items=>items.map(item=>Number(item.dataset.time)));
const clickTime=async(page,time)=>{
  const box=await page.getByRole('slider',{name:'整视频播放位置',exact:true}).boundingBox();
  await page.mouse.click(box.x+box.width*time/3,box.y+box.height/2);
};

test('clear segments restores the whole video including removed gaps, saves it and allows new cuts without detection', {timeout:90000}, async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await importReference(page);
    const clear=page.getByRole('button',{name:'清除分段',exact:true});
    assert.equal(await clear.isEnabled(),false);
    await extractClips(page);
    const original=await page.evaluate(()=>structuredClone({video:fixtureContent.mediaLibrary.learningReferenceVideo,assets:fixtureContent.mediaLibrary.assets}));
    await loadSavedDraft(page,[[0,1],[2,3]]);
    assert.equal(await page.locator('.learning-timeline-gap').count(),1);
    await seekLearningTime(page,2.1);
    await page.getByRole('button',{name:'播放镜头2片段',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('.learning-current-shot video').paused);
    const callsBefore=await page.evaluate(()=>fixtureCalls.filter(c=>/^(detect|render)_learning_video_clips$/.test(c.command)).length);
    await clear.click();
    await page.waitForFunction(()=>fixtureContent.mediaLibrary.learningReferenceVideo.draftShots?.length===1);
    const cleared=await page.evaluate(()=>fixtureContent.mediaLibrary.learningReferenceVideo);
    assert.deepEqual(cleared.draftShots,[{index:1,start:0,end:3}]);
    assert.equal(cleared.path,original.video.path);
    assert.deepEqual(cleared.clips,original.video.clips);
    assert.deepEqual(await page.evaluate(()=>fixtureContent.mediaLibrary.assets),original.assets);
    assert.equal(await page.locator('.learning-timeline-cut, .learning-timeline-gap').count(),0);
    assert.equal(await page.locator('.learning-timeline-segment').count(),1);
    assert.equal(await clear.isEnabled(),false);
    await page.waitForFunction(()=>document.querySelector('.learning-current-shot video')?.paused);
    assert.equal(await page.locator('.learning-current-shot video').getAttribute('src'),original.video.path);
    assert.equal(await page.evaluate(()=>fixtureCalls.filter(c=>/^(detect|render)_learning_video_clips$/.test(c.command)).length),callsBefore);
    await page.getByRole('button',{name:'返回项目',exact:true}).click();
    await page.locator('.project-card').first().dblclick();
    await page.getByRole('region',{name:'视频学习与复刻'}).waitFor();
    assert.equal(await page.locator('.learning-timeline-segment').count(),1);
    await seekLearningTime(page,1.5);
    await page.getByRole('button',{name:'在当前时间补切',exact:true}).click();
    assert.deepEqual(await cuts(page),[1.5]);
    const detections=await page.evaluate(()=>fixtureCalls.filter(c=>c.command==='detect_learning_video_clips').length);
    await page.getByRole('button',{name:'生成全部片段',exact:true}).click();
    await page.waitForFunction(()=>fixtureContent.mediaLibrary.learningReferenceVideo.clips?.length===2 && !fixtureContent.mediaLibrary.learningReferenceVideo.draftShots);
    assert.deepEqual(await page.evaluate(()=>fixtureContent.mediaLibrary.learningReferenceVideo.clips.map(clip=>[clip.start,clip.end])),[[0,1.5],[1.5,3]]);
    assert.equal(await page.evaluate(()=>fixtureCalls.filter(c=>c.command==='detect_learning_video_clips').length),detections);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('clear segments is disabled during generation and restores an entirely removed draft', {timeout:90000}, async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await importReference(page);
    await prepareDraft(page);
    const clear=page.getByRole('button',{name:'清除分段',exact:true});
    await page.evaluate(()=>{fixtureRenderBlock=true;fixtureRenderReject=undefined;});
    await page.getByRole('button',{name:'生成全部片段',exact:true}).click();
    await page.waitForFunction(()=>!!window.fixtureRenderReject);
    assert.equal(await clear.isEnabled(),false);
    await page.getByRole('button',{name:'停止',exact:true}).click();
    await page.getByRole('button',{name:'停止',exact:true}).waitFor({state:'detached'});
    await loadSavedDraft(page,[]);
    assert.equal(await page.locator('.learning-timeline-segment').count(),0);
    await clear.click();
    await page.waitForFunction(()=>fixtureContent.mediaLibrary.learningReferenceVideo.draftShots?.[0]?.end===3);
    assert.equal(await page.locator('.learning-timeline-segment').count(),1);
    assert.equal(await page.locator('.learning-timeline-gap').count(),0);
    assert.equal(await clear.isEnabled(),false);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('whole video timeline follows playback, seeks and synchronizes draft boundaries and removed ranges', {timeout:90000}, async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await importReference(page);
    const timeline=page.getByRole('region',{name:'整视频分镜时间条'});
    const slider=timeline.getByRole('slider',{name:'整视频播放位置'});
    await timeline.waitFor();
    await page.waitForFunction(()=>document.querySelectorAll('.learning-timeline-filmstrip img').length>1);
    assert.deepEqual(await cuts(page),[]);
    assert.equal(await timeline.locator('audio,canvas,svg').count(),0);
    const original=page.getByLabel('参考视频播放器');
    await clickTime(page,1.5);
    assert.ok(Math.abs(await original.evaluate(video=>video.currentTime)-1.5)<0.02);
    await prepareDraft(page);
    await page.waitForFunction(()=>document.querySelectorAll('.learning-timeline-segment').length===3);
    assert.deepEqual(await cuts(page),[1,2]);
    assert.equal(await timeline.locator('.learning-timeline-segment.selected').getAttribute('data-shot-number'),'2');
    await slider.focus();await slider.press('Home');
    await original.evaluate(video=>video.play());
    await page.waitForFunction(()=>Number(document.querySelector('[aria-label="整视频播放位置"]').getAttribute('aria-valuenow'))>0.2);
    await original.evaluate(video=>video.pause());
    await clickTime(page,2.1);
    await page.getByRole('button',{name:'播放镜头3片段',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.learning-timeline-segment.selected')?.dataset.shotNumber==='3');
    assert.ok(Number(await slider.getAttribute('aria-valuenow'))>=2);
    await clickTime(page,0.5);
    await page.waitForFunction(()=>document.querySelector('.learning-current-shot video')?.paused);
    assert.equal(await page.locator('.learning-clip-card').count(),0);
    await page.getByRole('button',{name:'在当前时间补切',exact:true}).click();
    await page.waitForFunction(()=>document.querySelectorAll('.learning-timeline-segment').length===4);
    assert.ok((await cuts(page)).some(time=>Math.abs(time-0.5)<0.02));
    await clickTime(page,0.75);
    await page.getByRole('button',{name:'合并镜头2与上一镜',exact:true}).click();
    assert.deepEqual(await cuts(page),[1,2]);
    await clickTime(page,1.5);
    await recutSecondShot(page,1.25);
    assert.deepEqual(await cuts(page),[1.25,2]);
    await loadSavedDraft(page,[[0,1.25],[2,3]]);
    const gap=timeline.locator('.learning-timeline-gap');
    assert.equal(await gap.count(),1);
    assert.match(await gap.getAttribute('title'),/未保留片段/);
    await clickTime(page,1.5);
    assert.equal(await timeline.locator('.learning-timeline-segment.selected').count(),0);
    assert.ok(Math.abs(await original.evaluate(video=>video.currentTime)-1.5)<0.02);
    await page.getByRole('button',{name:'生成全部片段',exact:true}).click();
    await page.waitForFunction(()=>fixtureContent.mediaLibrary.learningReferenceVideo.clips?.length===2 && !fixtureContent.mediaLibrary.learningReferenceVideo.draftShots);
    assert.equal(await gap.count(),1);
    assert.deepEqual(await cuts(page),[1.25,2]);
    await page.evaluate(()=>{fixtureSelected='C:/source/second.mp4';});
    await page.getByRole('button',{name:'导入视频',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.learning-video-timeline header strong')?.textContent==='second.mp4');
    assert.deepEqual(await cuts(page),[]);
    assert.equal(await gap.count(),0);
    assert.equal(await page.locator('.learning-clip-card').count(),0);
    await page.getByRole('button',{name:'选择视频 reference.mp4',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.learning-video-timeline header strong')?.textContent==='reference.mp4');
    assert.deepEqual(await cuts(page),[1.25,2]);
    assert.equal(await gap.count(),1);
    await slider.focus();await slider.press('End');
    assert.equal(Number(await slider.getAttribute('aria-valuenow')),3);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
