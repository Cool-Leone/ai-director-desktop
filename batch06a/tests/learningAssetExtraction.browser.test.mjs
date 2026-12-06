import test from 'node:test';
import assert from 'node:assert/strict';
import {learningFixture,importReference} from './learningClips.browser.fixture.mjs';

async function fixture() {
  return learningFixture(async page=>page.evaluate(()=>{
    const settings=JSON.parse(localStorage.getItem('ai-director-settings'));
    settings.promptTemplates=[{id:'novel-assets',scopeId:'visual-assets',name:'小说提取',content:'不该发送的小说模板',enabled:true}];
    settings.activePromptTemplateIds={'visual-assets':'novel-assets'};
    const bank=settings.categoryPromptSettings['仿古创新'];
    bank.promptTemplates.push({id:'learning-assets',scopeId:'visual-assets',name:'复刻资产',content:'学习与复刻自定义视觉资产规则：提取{{资产类型}}，保留服装和颜色。返回 JSON 数组。',enabled:true,builtIn:false});
    bank.activePromptTemplateIds['visual-assets']='learning-assets';
    localStorage.setItem('ai-director-settings',JSON.stringify(settings));
    window.fixtureAlerts=[];window.alert=text=>fixtureAlerts.push(text);
    const original=window.fixtureInvoke;
    window.fixtureInvoke=async(command,args)=>{
      if(command==='run_logged_ai_generation' && args.command==='chat_with_model') return window.fixtureInvoke('chat_with_model',{input:args.input});
      if(command==='chat_with_model' && args.input.messages[0].role==='system') {
        fixtureCalls.push({command,args:structuredClone(args)});
        if(window.fixtureExtractionBlocked) return new Promise(resolve=>{window.fixtureFinishExtraction=resolve;});
        if(window.fixtureExtractionReply!==undefined) return window.fixtureExtractionReply;
        if(args.input.messages[0].content.includes('本次只整理一类资产：台词')) {
          const ids=(/name 只允许原样填写下列编号之一：([^。]+)/.exec(args.input.messages[0].content)?.[1]??'台词').split('、');
          return JSON.stringify(ids.map(name=>({name,description:'苏木晴（柔声女声）：青铭哥，别理他们。'})));
        }
        if(args.input.messages[0].content.includes('【本次全正文提取与返回格式')) return JSON.stringify({characters:[{name:'新增角色',description:'完整角色提示词',variants:[],chapterIds:['chapter']}],scenes:[{name:'新增场景',description:'完整场景提示词',variants:[],chapterIds:['chapter']}],props:[{name:'新增道具',description:'完整道具提示词',variants:[],chapterIds:['chapter']}]});
        if(args.input.messages[0].content.includes('【本次联合提取与返回格式')) return JSON.stringify({characters:[{name:'新增角色',description:'测试提取内容'}],scenes:[{name:'新增场景',description:'测试提取内容'}],props:[{name:'新增道具',description:'测试提取内容'}]});
        const name=/本次仅提取([^，]+)/.exec(args.input.messages[0].content)?.[1]??'角色';
        return JSON.stringify([{name:`新增${name}`,description:'测试提取内容'}]);
      }
      if(command==='load_project_content'){
        const content=await original(command,args);
        content.outline.forEach(node=>{ if(!node.content?.trim()) node.content='沈青梧在雨夜佩戴祖传玉坠。'; });
        return content;
      }
      return original(command,args);
    };
  }));
}
const enterAssets=async page=>{
  await page.getByRole('navigation',{name:'项目工作流'}).getByRole('button',{name:'AI生成',exact:true}).click();
  await page.locator('.visual-asset-extraction-trigger').waitFor();
};
const requests=page=>page.evaluate(()=>fixtureCalls.filter(c=>c.command==='chat_with_model').map(c=>c.args.input));

test('asset extraction uses the learning template and the same independent script shown in the script editor',{timeout:120000},async()=>{
  const {browser,page,errors}=await fixture();
  try {
    await importReference(page);
    await page.getByRole('button',{name:'返回项目',exact:true}).click();
    await page.evaluate(()=>{
      const lib=fixtureContent.mediaLibrary,path=lib.learningReferenceVideo.path;
      lib.learningVideoScripts={[path]:'当前视频独立脚本：韩立拿起青铜鼎。韩立（低沉成年男声）：小心！【BGM：舒缓古风配乐，节奏平稳】'};
      lib.learningOriginalTexts={[path]:{script:'旧归档不该发送',prompt:'旧提示词不该发送'}};
      fixtureContent.outline.find(n=>n.id===`learning-video:${path}`).script='章节副本不该发送';
      fixtureContent.outline.find(n=>n.id===`learning-video:${path}`).visualPrompt='【段落01｜0–2s｜总时长2s｜旧城区·夜】沈默（低沉男声）：别碰她。';
      fixtureContent.outline.push({id:'other',title:'别章',script:'其他章节不该发送'});
    });
    await page.locator('.project-card').first().dblclick();
    await page.getByRole('navigation',{name:'创作阶段'}).getByRole('button',{name:'脚本',exact:true}).click();
    assert.match(await page.getByRole('textbox',{name:'视频脚本编辑器'}).inputValue(),/当前视频独立脚本/);
    await enterAssets(page);
    assert.equal(await page.getByRole('button',{name:'✦ AI 提取',exact:true}).count(),0);
    assert.equal(await page.getByRole('button',{name:'提取资产',exact:true}).count(),1);
    assert.match(await page.locator('.visual-asset-empty').innerText(),/点击「提取资产」从当前视频提取/);
    await page.getByRole('button',{name:'提取资产',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'提取资产',exact:true});
    for(const label of ['角色','场景','道具']) assert.equal(await dialog.getByRole('button',{name:label,exact:true}).getAttribute('aria-pressed'),'true');
    assert.equal(await dialog.getByRole('group',{name:'提取资产类型'}).getByRole('button',{name:'台词',exact:true}).count(),0);
    await dialog.getByRole('button',{name:'开始',exact:true}).click();
    await page.locator('.visual-asset-batch-status').filter({hasText:'已完成'}).waitFor();
    await page.locator('.asset-candidate-dialog').waitFor();
    await page.locator('.asset-candidate-dialog .primary-button').click();
    // 台词切到分类时直接从当前分镜读取，不消耗 AI 调用。
    await page.locator('.visual-asset-tabs button').filter({hasText:'台词'}).click();
    await page.waitForFunction(()=>fixtureContent.mediaLibrary.visualAssets?.some(asset=>asset.category==='audio'));
    const sent=await requests(page);
    assert.equal(sent.length,1,await page.locator('.visual-asset-batch-status').innerText());
    for(const request of sent) {
      assert.match(request.messages[0].content,/学习与复刻自定义视觉资产规则/);
      assert.doesNotMatch(JSON.stringify(request),/不该发送|video_url|file_id/);
      assert.equal(request.messages.length,2);
    }
    assert.match(sent[0].messages[0].content,/只提取角色、场景、道具/);
    assert.match(sent[0].messages[1].content,/【章节：reference.mp4】/);
    assert.match(sent[0].messages[1].content,/沈青梧在雨夜佩戴祖传玉坠/);
    const assets=await page.evaluate(()=>fixtureContent.mediaLibrary.visualAssets);
    for(const category of ['character','scene','prop']) assert.ok(assets.some(asset=>asset.category===category));
    assert.deepEqual(assets.filter(asset=>asset.category==='audio').map(asset=>[asset.name,asset.description]),[['段落01','沈默（低沉男声）：别碰她。']]);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

async function prepareAssets(page) {
  await importReference(page);
  await page.getByRole('button',{name:'返回项目',exact:true}).click();
  await page.evaluate(()=>{
    const lib=fixtureContent.mediaLibrary,path=lib.learningReferenceVideo.path;
    lib.learningVideoScripts={[path]:'沈青梧胸前佩戴祖传玉坠，在囚车里拿起干饼。'};
    lib.visualAssets=[{id:'existing',category:'character',name:'沈青梧',nickname:'青梧',description:'胸前佩戴祖传玉坠。',imageAssetId:'winter',imageVersionIds:['winter'],imageVersionNames:{winter:'冬装'}}];
    lib.assets=[{id:'winter',kind:'image',url:'data:image/png;base64,',name:'角色冬装',source:'AI 图片生成',prompt:'冬装角色佩戴青色草芽纹玉坠。'}];
  });
  await page.locator('.project-card').first().dblclick();
  await enterAssets(page);
}

test('props-only batches use one request with existing character versions and preserve empty results',{timeout:120000},async()=>{
  const {browser,page,errors}=await fixture();
  try {
    await prepareAssets(page);
    await page.evaluate(()=>{window.fixtureExtractionReply='{"characters":[],"scenes":[],"props":[]}';});
    await page.getByRole('button',{name:'提取资产',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'提取资产',exact:true});
    for(const label of ['角色','场景']) await dialog.getByRole('group',{name:'提取资产类型'}).getByRole('button',{name:label,exact:true}).click();
    assert.match(await dialog.locator('.asset-batch-summary').innerText(),/预计 1 次 AI 调用/);
    await dialog.getByRole('button',{name:'开始',exact:true}).click();
    await page.locator('.visual-asset-batch-status').filter({hasText:'已完成'}).waitFor();
    const sent=await requests(page);
    assert.equal(sent.length,1);
    assert.match(sent[0].messages[0].content,/只提取道具/);
    assert.match(sent[0].messages[1].content,/"nickname":"青梧"/);
    assert.match(sent[0].messages[1].content,/"name":"冬装","description":"冬装角色佩戴青色草芽纹玉坠。"/);
    assert.doesNotMatch(await page.locator('.visual-asset-batch-status').innerText(),/失败/);
    await page.locator('.visual-asset-tabs button').nth(2).click();
    await page.getByRole('button',{name:'提取资产',exact:true}).click();
    await page.getByRole('dialog',{name:'提取资产',exact:true}).getByRole('button',{name:'开始',exact:true}).click();
    await page.locator('.visual-asset-batch-status').filter({hasText:'已完成'}).waitFor();
    assert.equal((await requests(page)).length,2);
    assert.match((await requests(page))[1].messages[1].content,/冬装角色佩戴青色草芽纹玉坠/);
    assert.doesNotMatch(await page.locator('.visual-asset-batch-status').innerText(),/失败/);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('malformed grouped replies do not partially save characters or other assets',{timeout:120000},async()=>{
  const {browser,page,errors}=await fixture();
  try {
    await prepareAssets(page);
    await page.evaluate(()=>{window.fixtureExtractionReply='{"characters":[{"name":"新角色","description":"完整描述"}],"scenes":[],"props":[{"name":"残缺道具"}]}';});
    await page.getByRole('button',{name:'提取资产',exact:true}).click();
    await page.getByRole('dialog',{name:'提取资产',exact:true}).getByRole('button',{name:'开始',exact:true}).click();
    await page.locator('.visual-asset-batch-status').filter({hasText:'已完成'}).waitFor();
    assert.match(await page.locator('.visual-asset-batch-status').innerText(),/全正文提取回答/);
    assert.equal((await requests(page)).length,1);
    assert.equal(await page.locator('.visual-asset-card').count(),1);
    await page.getByRole('button',{name:'返回项目',exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>fixtureContent.mediaLibrary.visualAssets.map(asset=>asset.name)),['沈青梧']);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('stopping a full-text batch keeps the in-flight reply and skips later chapters',{timeout:120000},async()=>{
  const {browser,page,errors}=await fixture();
  try {
    await prepareAssets(page);
    await page.evaluate(()=>{
      fixtureContent.outline.push({id:'extra',title:'追加章节',content:'追加章节正文，用于填满第二批。'.repeat(500)});
      window.fixtureExtractionBlocked=true;
    });
    await page.getByRole('button',{name:'提取资产',exact:true}).click();
    await page.getByRole('dialog',{name:'提取资产',exact:true}).getByRole('button',{name:'开始',exact:true}).click();
    await page.waitForFunction(()=>!!window.fixtureFinishExtraction);
    await page.locator('.visual-asset-batch-status').getByRole('button',{name:'停止',exact:true}).click();
    await page.evaluate(()=>fixtureFinishExtraction('{"characters":[],"scenes":[],"props":[{"name":"干饼","description":"独立道具描述"}]}'));
    await page.locator('.visual-asset-batch-status').filter({hasText:'已停止'}).waitFor();
    if(await page.locator('.asset-candidate-dialog').count()) await page.locator('.asset-candidate-dialog .primary-button').click();
    assert.equal((await requests(page)).length,1);
    assert.match(await page.locator('.visual-asset-batch-status').innerText(),/1\/1/);
    await page.waitForFunction(()=>fixtureContent.mediaLibrary.visualAssets.some(asset=>asset.name==='干饼' && asset.category==='prop'));
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('full-text extraction ignores cleared or archived video scripts',{timeout:120000},async()=>{
  const {browser,page,errors}=await fixture();
  try {
    await importReference(page);
    await page.getByRole('button',{name:'返回项目',exact:true}).click();
    await page.evaluate(()=>{
      const lib=fixtureContent.mediaLibrary,path=lib.learningReferenceVideo.path;
      lib.learningVideoScripts={[path]:''};
      lib.learningOriginalTexts={[path]:{script:'旧归档不该发送',prompt:'旧提示词'}};
      fixtureContent.outline.find(n=>n.id===`learning-video:${path}`).script='残留副本不该发送';
    });
    await page.locator('.project-card').first().dblclick();
    await enterAssets(page);
    await page.getByRole('button',{name:'提取资产',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'提取资产',exact:true});
    await dialog.getByRole('button',{name:'开始',exact:true}).click();
    await page.locator('.visual-asset-batch-status').filter({hasText:'已完成'}).waitFor();
    const sent=await requests(page);
    assert.ok(sent.length>=1);
    assert.doesNotMatch(JSON.stringify(sent),/残留副本不该发送|旧归档不该发送/);
    assert.match(sent[0].messages[1].content,/沈青梧在雨夜佩戴祖传玉坠/);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
