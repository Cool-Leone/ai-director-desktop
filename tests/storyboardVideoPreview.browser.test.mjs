import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture, importReference } from './learningClips.browser.fixture.mjs';

test('generated preview matches source geometry and supports playback, history and safe unlinking', {timeout:90000}, async()=>{
  const {browser,page,errors}=await learningFixture(async page=>page.evaluate(()=>{
    const original=window.fixtureInvoke;
    window.fixtureInvoke=async(command,args)=>{
      if(command==='generate_test_video')return [{localPath:'https://fixture.test/new-result.mp4',sourceUrl:'https://fixture.test/new-result.mp4'}];
      return original(command,args);
    };
  }));
  try {
    await importReference(page);
    await page.getByRole('button',{name:'返回项目',exact:true}).click();
    await page.evaluate(()=>{
      const lib=fixtureContent.mediaLibrary;
      lib.storyboardVideoDuration='5';
      const reference={...lib.learningReferenceVideo,draftShots:[{index:1,start:0,end:1.4},{index:2,start:1.4,end:3}]};
      lib.learningReferenceVideo=reference;lib.learningReferenceVideos=[reference];lib.learningActiveVideoPath=reference.path;
      fixtureContent.outline=[{id:`learning-video:${reference.path}`,title:reference.name,visualPrompt:'分镜提示词'}];
      const asset=id=>({id,name:id,kind:'video',url:`https://fixture.test/${id}.mp4`,source:'AI 分镜生成',prompt:'生成结果'});
      const history=Array.from({length:8},(_,i)=>`history-${i}`);
      lib.assets=[asset('latest'),...history.map(asset),asset('old'),asset('second')];
      lib.storyboards={[`learning-video:${reference.path}`]:{sourcePrompt:'分镜提示词',shots:[
        {id:'learning-shot:1:0:1.4',prompt:'镜头01',videoAssetIds:['latest',...history,'old']},
        {id:'learning-shot:2:1.4:3',prompt:'镜头02',videoAssetIds:['second']},
      ]}};
    });
    await page.locator('.project-card').first().dblclick();
    await page.getByRole('navigation',{name:'项目工作流'}).getByRole('button',{name:'AI生成',exact:true}).click();
    await page.getByRole('navigation',{name:'AI 生成阶段'}).getByRole('button',{name:'AI生成',exact:true}).click();
    await page.getByRole('group',{name:'预演内容'}).getByRole('button',{name:'原片段',exact:true}).click();
    const generated=page.getByRole('region',{name:'分镜 01 生成视频',exact:true});
    const source=page.getByRole('region',{name:'分镜 01 原片段',exact:true});
    const second=page.getByRole('region',{name:'分镜 02 生成视频',exact:true});
    await page.waitForFunction(()=>document.querySelector('.storyboard-generated-clip video')?.readyState>=1);
    assert.equal(await generated.locator('video').evaluate(v=>v.paused&&!v.muted),true);
    assert.equal(await generated.getByRole('button',{name:'播放版本 V10（最新）',exact:true}).getAttribute('aria-pressed'),'true');
    assert.equal(await generated.getByRole('group',{name:'分镜 01 视频版本'}).getByRole('button').count(),10);
    assert.equal(await second.getByRole('button',{name:'播放版本 V1（最新）',exact:true}).count(),1);
    assert.equal(await generated.locator('.storyboard-video-versions').evaluate(strip=>strip.scrollWidth>strip.clientWidth),true);
    await generated.locator('.storyboard-video-version img').first().waitFor();
    assert.equal(await generated.locator('.storyboard-video-version').first().evaluate(button=>button.getBoundingClientRect().height),25);
    assert.equal(await generated.locator('.storyboard-video-version').first().innerText(),'');
    assert.equal(await generated.locator('.storyboard-video-version-latest').count(),1);
    const geometry=async()=>page.locator('.storyboard-table-row').first().evaluate(row=>{
      const rect=selector=>{const b=row.querySelector(selector).getBoundingClientRect();return {width:b.width,height:b.height,y:b.y};};
      return ['.storyboard-source-screen','.storyboard-source-range','.storyboard-source-progress','.storyboard-source-actions'].map(selector=>[rect(`.storyboard-source-clip ${selector}`),rect(`.storyboard-generated-clip ${selector}`)]);
    });
    for(const width of [2048,1600,1200]) {
      await page.setViewportSize({width,height:1100});
      for(const [a,b] of await geometry())for(const key of ['width','height','y'])assert.ok(Math.abs(a[key]-b[key])<1,`${width}px: ${key} aligns`);
      const heading=await page.locator('.storyboard-preview-heading').evaluate(node=>{
        const bounds=node.getBoundingClientRect();
        return {width:bounds.width,overflow:node.scrollWidth>node.clientWidth+1,buttons:[...node.querySelectorAll('button')].map(button=>{const rect=button.getBoundingClientRect();return {y:rect.y+rect.height/2,height:rect.height};})};
      });
      assert.equal(heading.overflow,false,`${width}px: preview heading fits its column`);
      for(const button of heading.buttons) {
        assert.ok(Math.abs(button.y-heading.buttons[0].y)<1,`${width}px: heading buttons stay on one line`);
        assert.ok(button.height<=24,`${width}px: heading stays compact`);
      }
    }
    await page.setViewportSize({width:1600,height:1000});
    await generated.getByRole('button',{name:'播放分镜 01 生成视频',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('.storyboard-generated-clip video').paused);
    await generated.getByRole('button',{name:'暂停分镜 01 生成视频',exact:true}).click();
    await generated.getByRole('slider').fill('2.8');
    assert.ok(Math.abs(await generated.locator('video').evaluate(v=>v.currentTime)-2.8)<.01);
    await generated.getByRole('button',{name:'播放分镜 01 生成视频',exact:true}).click();
    await page.waitForFunction(()=>{const v=document.querySelector('.storyboard-generated-clip video');return v.paused&&v.currentTime>2.95;});
    await generated.getByRole('button',{name:'重播分镜 01 生成视频',exact:true}).click();
    await page.waitForFunction(()=>{const v=document.querySelector('.storyboard-generated-clip video');return !v.paused&&v.currentTime<1;});
    await generated.getByRole('button',{name:'静音分镜 01 生成视频声音',exact:true}).click();
    assert.equal(await generated.locator('video').evaluate(v=>v.muted),true);
    await generated.getByRole('button',{name:'播放版本 V1',exact:true}).click();
    await page.waitForFunction(()=>{const v=document.querySelector('.storyboard-generated-clip video');return v.src.endsWith('old.mp4')&&!v.paused&&v.currentTime<1&&v.muted;});
    assert.equal(await generated.getByRole('button',{name:'播放版本 V1',exact:true}).getAttribute('aria-pressed'),'true');
    assert.equal(await generated.locator('.storyboard-video-versions').evaluate(strip=>strip.scrollLeft>0),true);
    await generated.getByRole('slider').fill('2');
    await generated.getByRole('button',{name:'播放版本 V1',exact:true}).click();
    await page.waitForFunction(()=>{const v=document.querySelector('.storyboard-generated-clip video');return !v.paused&&v.currentTime<1;});
    await second.getByRole('button',{name:'播放分镜 02 生成视频',exact:true}).click();
    await page.waitForFunction(()=>{const v=document.querySelectorAll('.storyboard-generated-clip video');return v[0].paused&&!v[1].paused;});
    await source.getByRole('button',{name:'播放分镜 01 原片段',exact:true}).click();
    await page.waitForFunction(()=>document.querySelectorAll('.storyboard-generated-clip video')[1].paused);
    await source.getByRole('button',{name:'暂停分镜 01 原片段',exact:true}).click();
    await generated.getByRole('button',{name:'放大分镜 01 生成视频',exact:true}).click();
    await page.waitForFunction(()=>Boolean(document.fullscreenElement));
    await generated.getByRole('button',{name:'退出放大分镜 01 生成视频',exact:true}).click();
    await page.waitForFunction(()=>!document.fullscreenElement);
    await generated.getByRole('button',{name:'放大分镜 01 生成视频',exact:true}).waitFor();
    await generated.getByRole('button',{name:'从本镜移除视频 old',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.storyboard-generated-clip video')?.src.endsWith('latest.mp4'));
    assert.equal(await generated.getByRole('button',{name:'播放版本 V9（最新）',exact:true}).getAttribute('aria-pressed'),'true');
    assert.equal(await page.getByRole('button',{name:'生成人物站位视频',exact:true}).count(),2);
    const saveCount = await page.evaluate(()=>fixtureCalls.filter(call=>call.command==='save_project_content').length);
    await page.waitForFunction(count=>fixtureCalls.filter(call=>call.command==='save_project_content').length>count,saveCount);
    assert.equal(await page.evaluate(()=>fixtureContent.mediaLibrary.assets.some(a=>a.id==='old')),true);
    assert.deepEqual(await page.evaluate(()=>Object.values(fixtureContent.mediaLibrary.storyboards)[0].shots[0].videoAssetIds),['latest',...Array.from({length:8},(_,i)=>`history-${i}`)]);
    await generated.getByRole('button',{name:'播放版本 V1',exact:true}).click();
    await page.locator('.storyboard-table-row').first().getByRole('button',{name:'重新生成视频',exact:true}).click();
    await page.waitForFunction(()=>{const v=document.querySelector('.storyboard-generated-clip video');return v.src.endsWith('new-result.mp4')&&v.readyState>=1&&v.paused&&v.currentTime===0;});
    assert.equal(await generated.locator('video').evaluate(v=>v.muted),true);
    assert.equal(await generated.getByRole('button',{name:'播放版本 V10（最新）',exact:true}).getAttribute('aria-pressed'),'true');
    await page.screenshot({path:'tmp/storyboard-video-comparison.png',fullPage:true});
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
});
