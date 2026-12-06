import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';

const port = process.env.AIDY_TEST_CDP_PORT;
test('Qwen supplier persists settings without a key and serves chat and storyboards with ordered references', { skip: !port }, async () => {
  const bundle = await build({ entryPoints: ['src/main.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' }, plugins: [{ name: 'qwen-fixture', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\// }, args => ({ path: args.path, namespace: 'native-fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'native-fixture' }, () => ({ contents: `export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const convertFileSrc=()=>window.fixtureImage;export const listen=async(name,callback)=>{window.fixtureEvents[name]=callback;return()=>{if(window.fixtureEvents[name]===callback)delete window.fixtureEvents[name]}};export const getCurrentWindow=()=>({onCloseRequested:async callback=>{window.fixtureClose=callback;return()=>{if(window.fixtureClose===callback)window.fixtureClose=null}},destroy:async()=>{window.fixtureDestroyed=true}});export const open=async()=>window.fixtureFiles;export const save=async()=>null;` }));
    builder.onResolve({ filter: /\.txt\?raw$/ }, args => ({ path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')), namespace: 'raw-fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'raw-fixture' }, args => ({ contents: fs.readFileSync(args.path, 'utf8'), loader: 'text' }));
  } }] });
  const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve,reject) => { socket.onopen=resolve;socket.onerror=reject; });
  let id=0;const pending=new Map();
  socket.onmessage=event=>{const response=JSON.parse(event.data);if(response.method==='Runtime.exceptionThrown')console.error(response.params.exceptionDetails.exception?.description);const resolve=pending.get(response.id);if(resolve){pending.delete(response.id);resolve(response);}};
  async function call(method,params={}) { const current=++id;const result=new Promise(resolve=>pending.set(current,resolve));socket.send(JSON.stringify({id:current,method,params}));const response=await result;if(response.error)throw Error(JSON.stringify(response.error));return response.result; }
  async function evaluate(expression) { const result=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception.description);return result.result.value; }
  async function until(expression) { for(let i=0;i<100;i++){if(await evaluate(expression))return;await new Promise(resolve=>setTimeout(resolve,50));}throw Error(`Missing ${expression}\n${await evaluate('document.body.innerText.slice(-3000)')}`); }
  async function click(label,scope='document') { await evaluate(`(()=>{const button=[...${scope}.querySelectorAll('button')].find(item=>item.textContent.trim()===${JSON.stringify(label)});if(!button||button.disabled)throw Error('Button unavailable: '+${JSON.stringify(label)});button.click()})()`); }
  async function input(selector,value) { await evaluate(`(()=>{const item=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(Object.getPrototypeOf(item),'value').set.call(item,${JSON.stringify(value)});item.dispatchEvent(new Event('input',{bubbles:true}))})()`); }
  try {
    await call('Runtime.enable');
    await call('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
    await evaluate(`
      document.body.innerHTML='<div id="root"></div>';document.head.innerHTML='<style></style>';document.querySelector('style').textContent=${JSON.stringify(fs.readFileSync('src/styles.css','utf8'))};
      const storage=new Map();Object.defineProperty(window,'localStorage',{value:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)}});
      localStorage.setItem('ai-director-settings',JSON.stringify({autoSave:false,imageApiServices:[{id:'test-local-image',name:'测试本地图片',baseUrl:'http://127.0.0.1:7861',model:'Qwen-Image-2.1',apiKey:'',apiFormat:'local-qwen-image',qwenSteps:8,qwenSeed:-1}],activeImageApiServiceId:'test-local-image',chatProviderCategory:'image',chatImageApiServiceId:'test-local-image'}));
      let sequence=0;crypto.randomUUID=()=> 'fixture-task-'+(++sequence);
      window.__TAURI_INTERNALS__={};window.fixtureEvents={};window.fixtureLogs=[];window.fixtureCalls=[];window.fixtureSends=[];window.fixtureFiles=[];window.confirm=()=>true;window.alert=message=>{window.fixtureAlert=message};
      window.fixtureImage='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
      window.fixtureContent={outline:[{id:'chapter',title:'测试章节',description:'',visualPrompt:'# 【镜号01】'}],mediaLibrary:{visualAssets:[{id:'character-one',name:'陆青禾',category:'character',description:'年轻女孩',createdAt:'2026-10-12'}],assets:[{id:'ref-a',originalPath:'D:/refs/a.png',kind:'image',name:'角色·陆青禾',source:'fixture',prompt:'fixture',url:fixtureImage},{id:'ref-b',originalPath:'D:/refs/b.png',kind:'image',name:'场景·药圃',source:'fixture',prompt:'fixture',url:fixtureImage}],storyboards:{chapter:{sourcePrompt:'fixture',shots:[{id:'shot-one',prompt:'两个角色在药圃',referenceAssetIds:['ref-a','ref-b']},{id:'shot-too-many',prompt:'太多参考图',referenceAssetIds:Array(11).fill('ref-a')}]}}}};
      window.fixtureInvoke=async(command,args)=>{
        fixtureCalls.push({command,args:structuredClone(args)});
        if(command==='load_projects')return [{id:'project',name:'Qwen测试项目',ratio:'16:9',resolution:'1920 × 1080',createdAt:'2026-10-12',updatedAt:'2026-10-12',path:'fixture-only',state:'制作中',format:'',duration:'',color:'blue'}];
        if(command==='load_api_keys')return {};
        if(command==='save_api_keys')return;
        if(command==='load_ai_request_logs')return structuredClone(fixtureLogs);
        if(command==='save_ai_request_log'){fixtureLogs=[args.entry,...fixtureLogs.filter(item=>item.id!==args.entry.id)];return;}
        if(command==='get_default_projects_directory'||command==='get_default_edit_preview_cache_directory')return 'fixture-only';
        if(command==='validate_edit_preview_cache_directory')return args.directory;
        if(command==='load_project_content')return structuredClone(fixtureContent);
        if(command==='plan_project_images')return [];
        if(command==='save_project_content'){if(window.fixtureFailSave)throw Error('fixture disk full');fixtureContent=structuredClone(args.content);return;}
        if(command==='test_qwen_image_connection')return {referenceLimit:10};
        if(command==='generate_test_image'){
          fixtureSends.push(structuredClone(args.input));
          for(const status of ['queued','running','complete'])fixtureEvents['qwen-image-progress']?.({payload:{requestId:args.input.requestId,source:args.input.source,taskId:'00000000-0000-0000-0000-000000000001',status,message:status==='complete'?'图片生成完成':'图片任务'+status}});
          return [fixtureImage];
        }
        if(command==='cache_generated_images')return args.input.images.map((_,index)=>({id:'image-'+fixtureSends.length+'-'+index,originalPath:'fixture-only/assets/images/fixture.png',thumbnailPath:'fixture-only/assets/thumbnails/fixture-thumb.png',byteSize:64}));
        if(command==='read_image_attachment'||command==='read_chat_image_attachment'||command==='read_reference_image')return {dataUrl:fixtureImage,name:args.path.split('/').pop(),path:args.path};
        throw Error('Unimplemented fixture command: '+command);
      };
    `);
    await evaluate(bundle.outputFiles[0].text);
    await until("document.querySelector('.project-card h3')?.textContent==='Qwen测试项目'");
    await click('设置');await click('AI 服务');await click('图片 API');await click('测试本地图片');
    assert.equal(await evaluate("document.querySelectorAll('.ai-key-control').length"),0);
    assert.equal(await evaluate("document.querySelector('.ai-service-fields input[spellcheck=false]').value"),'http://127.0.0.1:7861');
    assert.equal(await evaluate("document.querySelector('.ai-service-list').innerText.includes('ComfyUI')"),false);
    await click('测试连接');await until("document.querySelector('.comfy-connection-status').innerText.includes('最多 10 张')");
    await input('[aria-label="Qwen 图片迭代次数"]','6');await input('[aria-label="Qwen 图片随机种子"]','42');
    const screenshot=await call('Page.captureScreenshot');fs.writeFileSync('tmp/qwen-settings-preview.png',Buffer.from(screenshot.data,'base64'));
    await click('测试生成');await until('fixtureSends.length===1');await until("document.querySelector('.image-test-result img')?.naturalWidth===1");
    assert.equal(await evaluate('fixtureSends[0].steps'),6);assert.equal(await evaluate('fixtureSends[0].seed'),42);assert.equal(await evaluate('fixtureSends[0].config.apiKey'),'');
    assert.equal(await evaluate("Boolean(document.querySelector('.qwen-image-progress'))"),false);
    await click('关闭',"document.querySelector('.image-test-dialog')");await click('保存');await until("!document.querySelector('.settings-overlay')");
    assert.equal(await evaluate("JSON.parse(localStorage.getItem('ai-director-settings')).imageApiServices.find(item=>item.id==='test-local-image').qwenSteps"),6);
    await evaluate("document.querySelector('.project-card').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");await until("Boolean(document.querySelector('.workspace-workflow'))");
    await input('.ai-compose-box textarea','生成一把茶壶');await evaluate("document.querySelector('[aria-label=生成图片]').click()");
    await until('fixtureSends.length===2');await until("document.querySelectorAll('.ai-message-image-grid.generated img').length===1");
    assert.equal(await evaluate('fixtureSends[1].apiFormat'),'local-qwen-image');assert.equal(await evaluate('fixtureSends[1].steps'),6);
    await until("!document.querySelector('[aria-label=生成图片]').disabled");
    // Exceeding the local backend's limit must not submit or clear the attachments.
    await evaluate("fixtureFiles=Array.from({length:11},(_,index)=>'D:/refs/ref-'+index+'.png');document.querySelector('.ai-attachment-tool').click()");
    await until("document.querySelectorAll('.ai-attachment-chips img').length===11");
    await input('.ai-compose-box textarea','请参考这些图');await evaluate("document.querySelector('[aria-label=生成图片]').click()");
    await until("document.body.innerText.includes('最多支持 10 张参考图')");assert.equal(await evaluate('fixtureSends.length'),2);
    await evaluate("document.querySelector('.ai-attachment-chips button').click()");
    await until("document.querySelectorAll('.ai-attachment-chips img').length===10");
    await evaluate("document.querySelector('[aria-label=生成图片]').click()");await until('fixtureSends.length===3');
    assert.equal(await evaluate('fixtureSends[2].referenceImages.length'),10);
    assert.match(await evaluate('fixtureSends[2].prompt'),/图片1是ref-1.png[\s\S]*图片10是ref-10.png/);
    await until("!document.querySelector('[aria-label=生成图片]').disabled");
    await click('AI生成',"document.querySelector('.workspace-workflow')");await click('AI生成',"document.querySelector('.workspace-main')");await until("document.querySelectorAll('.storyboard-table-row').length===2");
    await click('生成图片',"document.querySelector('.storyboard-table-row')");await until('fixtureSends.length===4');
    assert.equal(await evaluate('fixtureSends[3].referenceImages.length'),2);assert.equal(await evaluate('fixtureSends[3].steps'),6);assert.equal(await evaluate('fixtureSends[3].seed'),42);
    assert.match(await evaluate('fixtureSends[3].prompt'),/图片1是角色·陆青禾\n图片2是场景·药圃/);
    await click('生成图片',"document.querySelectorAll('.storyboard-table-row')[1]");await until("document.body.innerText.includes('每镜最多支持 10 张参考图')");assert.equal(await evaluate('fixtureSends.length'),4);
    await click('资产与分镜',"document.querySelector('.workspace-main')");
    await until("Boolean(document.querySelector('.visual-asset-generate'))");
    await evaluate("document.querySelector('.visual-asset-generate').click()");await until('fixtureSends.length===5');
    assert.equal(await evaluate('fixtureSends[4].steps'),6);assert.equal(await evaluate('fixtureSends[4].seed'),42);
    await until("Boolean(fixtureContent.mediaLibrary.visualAssets[0].imageAssetId)");
    assert.ok(await evaluate("fixtureLogs.some(item=>item.request.input.steps===6&&item.request.input.seed===42&&item.status==='success')"));
    assert.equal(await evaluate("JSON.stringify(fixtureContent.aiChat).includes('data:image/')"), false);
    assert.equal(await evaluate("fixtureContent.mediaLibrary.assets.filter(item=>item.originalPath).some(item=>item.originUrl?.startsWith('data:image/'))"), false);
    await until("Boolean(document.querySelector('.visual-asset-provider-button'))");
    await evaluate("window.saveBaseline=fixtureCalls.filter(item=>item.command==='save_project_content').length;document.querySelector('.visual-asset-provider-button').click()");
    await until("Boolean(document.querySelector('.visual-asset-provider-menu'))");
    await evaluate("document.querySelector('.visual-asset-provider-menu [role=menuitemradio]').click()");
    await evaluate("document.querySelector('.visual-asset-create').click()");
    await until("Boolean(document.querySelector('.asset-create-dialog'))");
    await evaluate("document.querySelector('.asset-create-dialog .primary-button').click()");
    await until("document.querySelectorAll('.visual-asset-card').length===2");
    assert.equal(await evaluate("fixtureCalls.filter(item=>item.command==='save_project_content').length-saveBaseline"), 0);
    await until("fixtureCalls.filter(item=>item.command==='save_project_content').length-saveBaseline===1");
    assert.equal(await evaluate("fixtureContent.mediaLibrary.visualAssets.length"), 2);
    // Leaving while an editor has pending changes must persist the latest text.
    await input('.visual-prompt-textarea','退出前最新修改');
    await evaluate("document.querySelector('.workspace-back-button').click()");
    await until("!document.querySelector('.workspace-shell')");
    assert.equal(await evaluate("fixtureContent.outline[0].visualPrompt"), '退出前最新修改');
    await evaluate("document.querySelector('.project-card').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    await until("Boolean(document.querySelector('.workspace-workflow'))");
    await click('AI生成',"document.querySelector('.workspace-workflow')");
    await input('.visual-prompt-textarea','关闭前需要保存');
    await evaluate("window.fixtureFailSave=true;document.querySelector('.workspace-back-button').click()");
    await until("document.querySelector('.save-status-control')?.textContent==='重试保存'");
    assert.equal(await evaluate("Boolean(document.querySelector('.workspace-shell'))"), true);
    await evaluate("fixtureClose({preventDefault:()=>{window.fixtureClosePrevented=true}})");
    assert.equal(await evaluate("Boolean(window.fixtureDestroyed)"), false);
    assert.equal(await evaluate("window.fixtureClosePrevented"), true);
    await evaluate("window.fixtureFailSave=false;fixtureClose({preventDefault:()=>{}})");
    await until("window.fixtureDestroyed===true");
    assert.equal(await evaluate("window.fixtureDestroyed"), true);
    assert.equal(await evaluate("fixtureContent.outline[0].visualPrompt"), '关闭前需要保存');
  } finally { socket.close();await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`); }
});


