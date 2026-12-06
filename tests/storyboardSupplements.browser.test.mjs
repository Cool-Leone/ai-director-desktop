import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';

const port = process.env.AIDY_TEST_CDP_PORT;
test('supplement rows preserve group numbers, save and reload, export labels and bind generation to their own shot', { skip: !port }, async () => {
  const bundle = await build({ entryPoints: ['src/main.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' }, plugins: [{ name: 'local-fixture', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\// }, args => ({ path: args.path, namespace: 'native-fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'native-fixture' }, () => ({ contents: `export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const convertFileSrc=()=>window.fixtureImage;export const listen=async()=>()=>{};export const getCurrentWindow=()=>({});export const open=async()=>"fixture-export";export const save=async()=>null;` }));
    builder.onResolve({ filter: /\.txt\?raw$/ }, args => ({ path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')), namespace: 'raw-fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'raw-fixture' }, args => ({ contents: fs.readFileSync(args.path, 'utf8'), loader: 'text' }));
  } }] });
  const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const pending = new Map();
  socket.onmessage = event => { const response = JSON.parse(event.data); const resolve = pending.get(response.id); if (resolve) { pending.delete(response.id); resolve(response); } };
  async function call(method, params = {}) {
    const current = ++id;
    const result = new Promise(resolve => pending.set(current, resolve));
    socket.send(JSON.stringify({ id: current, method, params }));
    const response = await result; if (response.error) throw Error(JSON.stringify(response.error)); return response.result;
  }
  async function evaluate(expression) {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception.description);
    return result.result.value;
  }
  async function until(expression) {
    for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await new Promise(resolve => setTimeout(resolve, 50)); }
    throw Error(`UI did not reach: ${expression}\n${await evaluate('document.body.innerText.slice(-2000)')}`);
  }
  async function click(label, scope = 'document') {
    await evaluate(`(()=>{const button=[...${scope}.querySelectorAll('button')].find(item=>item.textContent.trim()===${JSON.stringify(label)});if(!button||button.disabled)throw Error('Button unavailable: '+${JSON.stringify(label)});button.click()})()`);
  }
  try {
    await call('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
    await evaluate(`
      document.body.innerHTML='<div id="root"></div>';document.head.innerHTML='<style></style>';
      document.querySelector('style').textContent=${JSON.stringify(fs.readFileSync('src/styles.css', 'utf8'))};
      const storage=new Map();Object.defineProperty(window,'localStorage',{value:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)}});
      let sequence=0;crypto.randomUUID=()=> 'fixture-task-'+(++sequence);
      localStorage.setItem('ai-director-settings',JSON.stringify({autoSave:false,imageApiServices:[{id:'test-local-image',name:'测试本地图片',baseUrl:'http://fixture.test',model:'Qwen',apiKey:'',apiFormat:'local-qwen-image'}],activeImageApiServiceId:'test-local-image',videoApiServices:[{id:'test-doubao-web-custom',name:'豆包网页',baseUrl:'https://www.doubao.com/chat/',model:'Seedance 2.0 Fast',apiKey:'',videoApiFormat:'doubao-web'}],activeVideoApiServiceId:'test-doubao-web-custom'}));
      window.fixtureImage='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
      window.fixtureContent={outline:[{id:'chapter',title:'测试章节',description:'',visualPrompt:'# 【镜号01｜总时长14s】'}],mediaLibrary:{assets:[{id:'ref-a',kind:'image',name:'角色·陆清禾',url:fixtureImage},{id:'ref-b',kind:'image',name:'角色·赵石川',url:fixtureImage}],storyboards:{chapter:{sourcePrompt:'fixture',shots:[{id:'shot-one',prompt:'# 【镜号01｜总时长14s】\\n原始镜头提示词',referenceAssetIds:['ref-a','ref-b']},{id:'shot-two',prompt:'# 【镜号02｜总时长10s】\\n另一镜头',referenceAssetIds:['ref-b']}]}}}};
      window.fixtureCalls=[];window.fixtureDeliveries={};window.fixtureSends=[];
      window.fixtureInvoke=async(command,args)=>{
        fixtureCalls.push({command,args:structuredClone(args)});
        if(command==='load_projects')return [{id:'project',name:'本地测试项目',ratio:'16:9',resolution:'1920 × 1080',createdAt:'2026-10-11',updatedAt:'2026-10-11',path:'fixture-only',state:'制作中',format:'',duration:'',color:'blue'}];
        if(command==='load_api_keys')return {};
        if(command==='plan_project_images')return [];
        if(command==='read_reference_image'||command==='read_image_attachment')return {dataUrl:fixtureImage,byteSize:100};
        if(command==='generate_test_image')return [fixtureImage];
        if(command==='cache_generated_images')return [{id:'generated-image',originalPath:'fixture-image.png',thumbnailPath:'fixture-image.png',byteSize:100}];
        if(command==='load_project_content')return structuredClone(fixtureContent);
        if(command==='save_project_content'){fixtureContent=structuredClone(args.content);return structuredClone(fixtureContent);}
        if(command==='prepare_doubao_web_task'){fixtureDeliveries[args.taskId]={status:'pending',detail:''};return null;}
        if(command==='get_doubao_task_delivery'||command==='refresh_doubao_task_delivery')return fixtureDeliveries[args.taskId]??null;
        if(command==='send_doubao_web_task')return new Promise(resolve=>fixtureSends.push({args,release:delivery=>{fixtureDeliveries[args.taskId]=delivery;resolve(delivery)}}));
        if(command==='download_doubao_video')return {media:{path:'fixture-video.mp4',originalPath:'fixture-video.mp4',byteSize:100},downloadedAt:new Date().toISOString(),downloadStartedAt:new Date().toISOString(),conversationUrl:'https://www.doubao.com/chat/fixture-conversation'};
        if(command==='export_reference_images')return {exported:args.images.length,folders:new Set(args.images.map(image=>image.shotLabel)).size,failed:[]};if(command==='generate_video_thumbnail')return 'fixture-thumbnail.png';
        throw Error('Unimplemented fixture command: '+command);
      };
    `);
    await evaluate(bundle.outputFiles[0].text);
    await until(`document.querySelector('.project-card h3')?.textContent==='本地测试项目'`);
    await evaluate(`document.querySelector('.project-card').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
    await until(`Boolean(document.querySelector('.workspace-workflow'))`);
    await click('AI生成', `document.querySelector('.workspace-workflow')`);
    await click('AI生成', `document.querySelector('.workspace-main')`);
    await until(`document.querySelectorAll('.storyboard-table-row').length===2&&[...document.querySelector('.storyboard-table-row').querySelectorAll('button')].some(item=>item.textContent==='豆包网页生成')`);
    await evaluate('window.confirm=()=>true');
    const labels = () => evaluate(`[...document.querySelectorAll('.storyboard-row-number')].map(item=>item.textContent)`);
    await evaluate(`document.querySelector('.storyboard-shot-add').click()`);
    await until(`document.querySelectorAll('.storyboard-table-row').length===3`);
    assert.deepEqual(await labels(), ['01', '01a', '02']);
    assert.equal(await evaluate(`document.activeElement.getAttribute('aria-label')`), '分镜 01a 提示词');
    assert.equal(await evaluate(`document.querySelector('[aria-label="分镜 01a 提示词"]').value`), '');
    assert.equal(await evaluate(`document.querySelectorAll('.storyboard-table-row')[1].querySelectorAll('.storyboard-reference-item').length`), 2);
    assert.equal(await evaluate(`getComputedStyle(document.querySelectorAll('.storyboard-table-row')[0]).borderBottomWidth`), '0px');
    assert.equal(await evaluate(`getComputedStyle(document.querySelectorAll('.storyboard-table-row')[1]).borderBottomWidth`), '1px');
    await evaluate(`document.querySelector('.storyboard-shot-add').click()`);
    await until(`document.querySelectorAll('.storyboard-table-row').length===4`);
    await evaluate(`document.querySelectorAll('.storyboard-table-row')[1].querySelector('.storyboard-shot-add').click()`);
    await until(`document.querySelectorAll('.storyboard-table-row').length===5`);
    assert.deepEqual(await labels(), ['01', '01a', '01b', '01c', '02']);
    await evaluate(`document.querySelector('[aria-label="删除补充分镜 01b"]').click()`);
    await until(`document.querySelectorAll('.storyboard-table-row').length===4`);
    await evaluate(`document.querySelector('.storyboard-shot-add').click()`);
    await until(`document.querySelectorAll('.storyboard-table-row').length===5`);
    assert.deepEqual(await labels(), ['01', '01a', '01c', '01d', '02']);
    await evaluate(`(()=>{const input=document.querySelector('[aria-label="分镜 01a 提示词"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'# 【镜号01a｜总时长4s】\\n补充镜头');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await click('豆包网页生成', `document.querySelectorAll('.storyboard-table-row')[1]`);
    await until(`fixtureSends.length===1`);
    assert.equal(await evaluate(`fixtureContent.mediaLibrary.webVideoTasks[0].title`), '测试章节 · 01a');
    assert.equal(await evaluate(`fixtureContent.mediaLibrary.webVideoTasks[0].shotId`), await evaluate(`document.querySelectorAll('.storyboard-table-row')[1].dataset.shotId`));
    await evaluate(`fixtureSends[0].release({status:'failed',detail:'模拟任务完成，不调用外部服务'})`);
    await until(`document.querySelectorAll('.storyboard-table-row')[1].textContent.includes('模拟任务完成')`);
    await evaluate(`document.querySelector('[aria-label$="按镜号导出本章参考素材"]').click()`);
    await until(`fixtureCalls.some(call=>call.command==='export_reference_images')`);
    assert.deepEqual(await evaluate(`fixtureCalls.find(call=>call.command==='export_reference_images').args.images.map(image=>image.shotLabel)`), ['01','01','01a','01a','01c','01c','01d','01d','02']);
    await click('批量图片');
    await until(`document.querySelector('.storyboard-status')?.textContent.includes('成功 3/3')`);
    assert.equal(await evaluate(`fixtureCalls.filter(call=>call.command==='generate_test_image').length`), 3);
    assert.deepEqual(await evaluate(`fixtureContent.mediaLibrary.storyboards.chapter.shots.filter(shot=>shot.imageAssetId).map(shot=>shot.shotNumber)`), ['01','01a','02']);
    await evaluate(`document.querySelector('.workspace-back-button').click()`);
    await until(`!document.querySelector('.workspace-shell')`);
    await evaluate(`document.querySelector('.project-card').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
    await until(`Boolean(document.querySelector('.workspace-workflow'))`);
    await click('AI生成', `document.querySelector('.workspace-workflow')`);
    await click('AI生成', `document.querySelector('.workspace-main')`);
    await until(`document.querySelectorAll('.storyboard-table-row').length===5`);
    assert.deepEqual(await labels(), ['01', '01a', '01c', '01d', '02']);
    assert.ok((await evaluate(`document.querySelector('[aria-label="分镜 01a 提示词"]').value`)).includes('补充镜头'));
    await call('Page.captureScreenshot', { format: 'png' }).then(result => fs.writeFileSync('tmp/storyboard-supplements-preview.png', Buffer.from(result.data, 'base64')));
  } finally { socket.close(); await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`); }
});

