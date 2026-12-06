import test from 'node:test';
import assert from 'node:assert/strict';
import {learningFixture,importReference,extractClips} from './learningClips.browser.fixture.mjs';

test('selection limits generation to checked clips and protects other prompts', {timeout:120000}, async()=>{
  const {browser,page,errors}=await learningFixture(async page=>page.evaluate(()=>{
    const original=window.fixtureInvoke;
    window.fixtureInvoke=(command,args)=>command==='run_logged_ai_generation' ? original(args.command,{input:args.input}) : original(command,args);
  }));
  try {
    await importReference(page); await extractClips(page);
    await page.getByRole('navigation',{name:'项目工作流'}).getByRole('button',{name:'AI生成',exact:true}).click();
    await page.getByRole('navigation',{name:'AI 生成阶段'}).getByRole('button',{name:'资产与分镜',exact:true}).click();
    const table=page.getByRole('region',{name:'当前视频分镜表格'});
    const selectAll=table.getByRole('checkbox',{name:'全选镜头'});
    assert.equal(await selectAll.isChecked(),true);
    await selectAll.uncheck();
    assert.equal(await table.getByRole('button',{name:'生成提示词'}).isDisabled(),true);
    await table.getByRole('checkbox',{name:'选择镜头 01'}).check();
    await table.locator('tr[data-shot-number="03"] .learning-shot-number').dblclick();
    assert.equal(await table.getByRole('checkbox',{name:'选择镜头 03'}).isChecked(),true);
    assert.equal(await selectAll.evaluate(el=>el.indeterminate),true);
    const second=table.getByRole('textbox',{name:'镜头 02 分镜提示词'});
    await second.fill('保留的第二镜'); await second.blur();
    await table.getByRole('button',{name:'生成提示词'}).click();
    await table.getByRole('status').filter({hasText:'已生成 2 镜提示词'}).waitFor();
    assert.equal(await second.inputValue(),'保留的第二镜');
    assert.deepEqual(await page.evaluate(()=>fixtureCalls.filter(c=>c.command==='upload_ai_file').map(c=>c.args.input.path)),['https://fixture.test/clip-0-1.mp4','https://fixture.test/clip-2-3.mp4']);
    await table.getByRole('button',{name:'生成提示词'}).click();
    const dialog=page.getByRole('dialog',{name:'覆盖已选提示词'});
    assert.match(await dialog.innerText(),/01、03/);
    assert.doesNotMatch(await dialog.innerText(),/02/);
    await dialog.getByRole('button',{name:'取消'}).click();
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});

test('generates prompts using each individual shot clip', {timeout:120000}, async()=>{
  const {browser,page,errors}=await learningFixture(async page=>page.evaluate(()=>{
    const original=window.fixtureInvoke;
    window.fixtureInvoke=(command,args)=>command==='run_logged_ai_generation' ? original(args.command,{input:args.input}) : original(command,args);
  }));
  try {
    await importReference(page); await extractClips(page);
    await page.getByRole('navigation',{name:'项目工作流'}).getByRole('button',{name:'AI生成',exact:true}).click();
    await page.getByRole('navigation',{name:'AI 生成阶段'}).getByRole('button',{name:'资产与分镜',exact:true}).click();
    const table=page.getByRole('region',{name:'当前视频分镜表格'});
    await table.getByRole('button',{name:'生成提示词',exact:true}).click();
    await table.getByRole('status').filter({hasText:'已生成 3 镜提示词'}).waitFor();
    const calls=await page.evaluate(()=>fixtureCalls);
    const uploads=calls.filter(c=>c.command==='upload_ai_file');
    const requests=calls.filter(c=>c.command==='chat_with_model');
    assert.deepEqual(uploads.map(c=>c.args.input.path),['https://fixture.test/clip-0-1.mp4','https://fixture.test/clip-1-2.mp4','https://fixture.test/clip-2-3.mp4']);
    assert.deepEqual(requests.map(c=>c.args.input.messages[0].content[1].video_url.url),['https://uploaded.test/clip-0-1.mp4','https://uploaded.test/clip-1-2.mp4','https://uploaded.test/clip-2-3.mp4']);
    assert.equal(await table.locator('tbody textarea').count(),3);
    assert.equal(await table.getByRole('button',{name:'查看完整文本',exact:true}).count(),0);
    for (const number of ['01','02','03']) assert.ok(await table.getByRole('textbox',{name:`镜头 ${number} 分镜提示词`}).inputValue());
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
});

test('a later malformed response retains and saves earlier completed shots', {timeout:120000}, async()=>{
  const {browser,page,errors}=await learningFixture(async page=>page.evaluate(()=>{
    const original=window.fixtureInvoke;let requests=0;
    window.fixtureInvoke=(command,args)=>{
      if(command==='run_logged_ai_generation') return window.fixtureInvoke(args.command,{input:args.input});
      if(command==='chat_with_model' && ++requests===2) return Promise.resolve('not JSON');
      return original(command,args);
    };
  }));
  try {
    await importReference(page);await extractClips(page);
    await page.getByRole('navigation',{name:'项目工作流'}).getByRole('button',{name:'AI生成',exact:true}).click();
    await page.getByRole('navigation',{name:'AI 生成阶段'}).getByRole('button',{name:'资产与分镜',exact:true}).click();
    const table=page.getByRole('region',{name:'当前视频分镜表格'});
    await table.getByRole('button',{name:'生成提示词',exact:true}).click();
    await table.getByRole('alert').filter({hasText:'有效的分镜 JSON'}).waitFor();
    const first=await table.getByRole('textbox',{name:'镜头 01 分镜提示词'}).inputValue();
    assert.ok(first);
    const saved=await page.evaluate(()=>{const lib=fixtureContent.mediaLibrary;return lib.learningShotPrompts[lib.learningReferenceVideo.path]['1:0:1'];});
    assert.equal(saved,first);
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
});
