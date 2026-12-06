import test from 'node:test';
import assert from 'node:assert/strict';
import {learningFixture,importReference,seekLearningTime, prepareDraft } from './learningClips.browser.fixture.mjs';

test('original table automatically reads pending ranges without rendering or filling prompts', {timeout:90000}, async()=>{
  const {browser,page,errors}=await learningFixture();
  try {
    await importReference(page);
    await prepareDraft(page);
    await page.evaluate(()=>{fixtureCalls=[];});
    await page.waitForFunction(()=>fixtureContent.mediaLibrary.learningReferenceVideo.draftShots?.length===3);
    const workflow=page.getByRole('navigation',{name:'创作阶段'});
    await workflow.getByRole('button',{name:'原分镜',exact:true}).click();
    const table=page.getByRole('region',{name:'当前视频分镜表格'});
    assert.equal(await table.locator('tbody tr').count(),3);
    assert.equal(await table.getByText('待生成 · 原视频片段预览',{exact:true}).count(),3);
    assert.deepEqual(await table.locator('tbody textarea').evaluateAll(fields=>fields.map(field=>field.value)),['','','']);
    await table.getByRole('button',{name:'播放镜头 02 视频片段',exact:true}).click();
    const preview=page.getByRole('dialog',{name:'分镜素材预览'});
    const video=preview.locator('video');
    await page.waitForFunction(()=>{
      const video=document.querySelector('[aria-label="分镜素材预览"] video');
      return video && !video.paused && video.currentTime>=1 && video.currentTime<2;
    });
    assert.equal(await video.getAttribute('src'),'https://fixture.test/reference.mp4');
    await page.waitForFunction(()=>{
      const video=document.querySelector('[aria-label="分镜素材预览"] video');
      return video?.paused && video.currentTime>=1.95 && video.currentTime<2;
    });
    await preview.getByRole('button',{name:'关闭预览',exact:true}).click();
    await workflow.getByRole('button',{name:'主题',exact:true}).click();
    await seekLearningTime(page,2.5);
    await page.getByRole('button',{name:'合并镜头3与上一镜',exact:true}).click();
    await page.waitForFunction(()=>fixtureContent.mediaLibrary.learningReferenceVideo.draftShots.length===2);
    await workflow.getByRole('button',{name:'原分镜',exact:true}).click();
    assert.equal(await table.locator('tbody tr').count(),2);
    await page.getByRole('button',{name:'返回项目',exact:true}).click();
    await page.locator('.project-card').first().dblclick();
    await workflow.getByRole('button',{name:'原分镜',exact:true}).click();
    assert.equal(await table.locator('tbody tr').count(),2);
    assert.deepEqual(await table.locator('tbody textarea').evaluateAll(fields=>fields.map(field=>field.value)),['','']);
    assert.equal(await page.evaluate(()=>fixtureCalls.some(call=>['render_learning_video_clips','upload_ai_file','chat_with_model'].includes(call.command))),false);
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
});
