import test from 'node:test';
import assert from 'node:assert/strict';
import {learningFixture,importReference,seekLearningTime, prepareDraft, loadSavedDraft } from './learningClips.browser.fixture.mjs';

test('fixed shot preview seeks paused, bounds playback, switches clips and leaves the analysis below the timeline', {timeout:90000}, async()=>{
  const {browser,page,errors}=await learningFixture();
  const video=()=>page.locator('.learning-current-shot video');
  const controlsGeometry=()=>page.evaluate(()=>{
    const rect=selector=>{const r=document.querySelector(selector).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
    return {screen:rect('.learning-current-shot-screen'),actions:rect('.learning-current-shot-actions'),play:rect('.learning-current-shot-playback button'),merge:rect('.learning-timeline-edit-controls button:first-child'),split:rect('.learning-timeline-edit-controls button:last-child'),previousFrame:rect('.learning-timeline-frame-controls button:first-child')};
  });
  try {
    await importReference(page);
    await prepareDraft(page);
    await seekLearningTime(page,1.4);
    await page.waitForFunction(()=>{const v=document.querySelector('.learning-current-shot video');return v?.paused && !v.seeking && Math.abs(v.currentTime-1.4)<.02;});
    assert.equal(await page.locator('.learning-clip-card').count(),0);
    assert.equal(await video().count(),1);
    const bounds=await page.locator('.learning-current-shot').boundingBox();
    const controls=await controlsGeometry();
    assert.ok(Math.abs(controls.play.x+controls.play.width/2-controls.actions.x-controls.actions.width/2)<1,'playback is centered in the action row');
    assert.ok(controls.merge.x+controls.merge.width<=controls.split.x && controls.split.x+controls.split.width<controls.previousFrame.x,'merge and split precede frame controls');
    assert.equal(controls.merge.y,controls.previousFrame.y,'editing and frame controls share one row');
    assert.equal(await page.locator('.learning-current-shot-actions button').count(),1,'preview footer only has playback');
    await page.getByRole('button',{name:'播放镜头2片段',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('.learning-current-shot video')?.paused);
    assert.deepEqual(await controlsGeometry(),controls,'preview and controls keep their size and position during playback');
    assert.equal(await page.getByLabel('参考视频播放器').evaluate(v=>v.paused),true);
    await page.waitForFunction(()=>{const v=document.querySelector('.learning-current-shot video');return v?.paused && v.currentTime>1.95 && v.currentTime<2;});
    assert.equal(await page.getByRole('button',{name:'播放镜头2片段',exact:true}).count(),1);
    const after=await page.locator('.learning-current-shot').boundingBox();
    assert.equal(after.height,bounds.height);
    assert.deepEqual(await controlsGeometry(),controls,'preview and controls keep their size and position after playback');
    await page.getByRole('button',{name:'播放镜头2片段',exact:true}).click();
    await page.waitForFunction(()=>{const v=document.querySelector('.learning-current-shot video');return v && !v.paused && v.currentTime<1.7;});
    await seekLearningTime(page,2.4);
    await page.waitForFunction(()=>{const v=document.querySelector('.learning-current-shot video');return v?.paused && Math.abs(v.currentTime-2.4)<.02;});
    await page.getByRole('button',{name:'生成全部片段',exact:true}).click();
    await page.waitForFunction(()=>fixtureContent.mediaLibrary.learningReferenceVideo.clips?.length===3);
    await seekLearningTime(page,1.4);
    await page.waitForFunction(()=>{const v=document.querySelector('.learning-current-shot video');return v?.src.endsWith('clip-1-2.mp4') && v.paused && Math.abs(v.currentTime-.4)<.02;});
    await page.getByRole('button',{name:'播放镜头2片段',exact:true}).click();
    await page.waitForFunction(()=>{const v=document.querySelector('.learning-current-shot video');return v?.paused && v.currentTime>.95 && v.currentTime<1;});
    assert.ok(Number(await page.getByRole('slider',{name:'整视频播放位置'}).getAttribute('aria-valuenow'))>1.95);
    await loadSavedDraft(page,[[0,1],[2,3]]);
    await seekLearningTime(page,1.5);
    await page.getByText('该区间未保留分镜',{exact:true}).waitFor();
    assert.equal(await video().count(),0);
    const geometry=await page.evaluate(()=>{
      const rect=s=>{const r=document.querySelector(s).getBoundingClientRect();return {x:r.x,y:r.y,bottom:r.bottom,width:r.width};};
      return {main:rect('.learning-video-preview-wrap'),shot:rect('.learning-current-shot'),timeline:rect('.learning-video-timeline-section'),analysis:rect('.learning-video-analysis-panel')};
    });
    assert.ok(geometry.timeline.y>=Math.max(geometry.main.bottom,geometry.shot.bottom));
    assert.ok(geometry.analysis.y>=geometry.timeline.bottom);
    assert.equal(geometry.analysis.width,geometry.timeline.width);
    assert.equal(await page.getByRole('dialog').count(),0);
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
});
