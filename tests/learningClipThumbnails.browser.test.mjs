import test from 'node:test';
import assert from 'node:assert/strict';
import {learningFixture,importReference,seekLearningTime, recutSecondShot , prepareDraft } from './learningClips.browser.fixture.mjs';

test('fixed preview loads the selected frame before playback and updates after boundary edits', {timeout:90000}, async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await importReference(page);
    await prepareDraft(page);
    await seekLearningTime(page,1.5);
    await page.waitForFunction(()=>{const v=document.querySelector('.learning-current-shot video');return v?.paused && v.readyState>=2 && !v.seeking && Math.abs(v.currentTime-1.5)<.02;});
    await recutSecondShot(page,1.25);
    await page.waitForFunction(()=>document.querySelector('.learning-current-shot video')?.poster.endsWith('thumbnail-1.625.jpg'));
    assert.equal(await page.locator('.learning-current-shot video').evaluate(v=>v.paused),true);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('poster failures still show the paused video frame and allow playback', {timeout:90000}, async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await importReference(page);await page.evaluate(()=>{fixtureThumbnailFail=true;});
    await prepareDraft(page);
    await seekLearningTime(page,1.5);
    await page.getByRole('button',{name:'播放镜头2片段',exact:true}).click();
    await page.waitForFunction(()=>{const v=document.querySelector('.learning-current-shot video');return v && !v.paused && v.currentTime>=1 && v.currentTime<2;});
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
