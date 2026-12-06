import test from 'node:test';
import assert from 'node:assert/strict';
import {learningFixture,importReference,seekLearningTime, prepareDraft } from './learningClips.browser.fixture.mjs';

test('frame controls and arrow keys pause, cross shots and respect editing focus and source frame rate', {timeout:90000}, async()=>{
  const {browser,page,errors}=await learningFixture();
  const slider=page.getByRole('slider',{name:'整视频播放位置'});
  const expectTime=async time=>{
    await page.waitForFunction(target=>Math.abs(Number(document.querySelector('[aria-label="整视频播放位置"]').getAttribute('aria-valuenow'))-target)<.0001,time);
    await page.waitForFunction(target=>{const video=document.querySelector('.learning-current-shot video');return video?.paused && Math.abs(video.currentTime-target)<.003;},time);
    assert.equal(await page.getByLabel('参考视频播放器').evaluate(video=>video.paused),true);
  };
  try {
    await importReference(page);
    await prepareDraft(page);
    await seekLearningTime(page,23/24);
    await page.getByRole('button',{name:'下一帧',exact:true}).click();
    await expectTime(1);
    assert.equal(await page.locator('.learning-timeline-segment.selected').getAttribute('data-shot-number'),'2');
    await page.keyboard.press('ArrowLeft');
    await expectTime(23/24);
    await page.getByRole('button',{name:'播放镜头1片段',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('.learning-current-shot video').paused);
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(()=>document.querySelector('.learning-current-shot video').paused);
    await slider.focus();
    await slider.press('Home');
    await expectTime(0);
    assert.equal(await page.getByRole('button',{name:'上一帧',exact:true}).isDisabled(),true);
    await page.keyboard.press('ArrowRight');
    await expectTime(1/24);
    const field=page.locator('#learning-video-analysis');
    await field.fill('测试输入'); await field.press('ArrowLeft'); await field.press('ArrowRight');
    await expectTime(1/24);
    await slider.focus(); await slider.press('End'); await slider.press('ArrowLeft');
    await expectTime(71/24);
    assert.equal(await page.getByRole('button',{name:'下一帧',exact:true}).isDisabled(),true);
    await page.evaluate(()=>{fixtureFrameRate=30;fixtureSelected='C:/source/30fps.mp4';});
    await page.getByRole('button',{name:'导入视频',exact:true}).click();
    await page.waitForFunction(()=>fixtureContent.mediaLibrary.learningReferenceVideo.frameRate===30);
    await page.getByRole('button',{name:'下一帧',exact:true}).click();
    await page.waitForFunction(()=>Math.abs(Number(document.querySelector('[aria-label="整视频播放位置"]').getAttribute('aria-valuenow'))-1/30)<.0001);
    await page.keyboard.press('ArrowRight');
    assert.ok(Math.abs(Number(await slider.getAttribute('aria-valuenow'))-2/30)<.0001);
    assert.equal(await slider.getAttribute('aria-valuetext'),'00:00:02');
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
});
