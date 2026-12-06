import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';

const port = process.env.AIDY_TEST_CDP_PORT;
test('MiniMax settings stay unified and always send the fixed sampling recipe', { skip: !port }, async () => {
  const bundle = await build({ entryPoints: ['src/main.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' }, plugins: [{ name: 'local-fixture', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\// }, args => ({ path: args.path, namespace: 'native-fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'native-fixture' }, () => ({ contents: `export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const convertFileSrc=()=>window.fixtureImage;export const listen=async()=>()=>{};export const getCurrentWindow=()=>({});export const open=async()=>null;export const save=async()=>null;` }));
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
  async function input(selector, value) {
    await evaluate(`(()=>{const item=document.querySelector(${JSON.stringify(selector)});item.focus();Object.getOwnPropertyDescriptor(Object.getPrototypeOf(item),'value').set.call(item,${JSON.stringify(value)});item.dispatchEvent(new Event('input',{bubbles:true}));item.blur()})()`);
  }
  try {
    await call('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
    await evaluate(`
      document.body.innerHTML='<div id="root"></div>';document.head.innerHTML='<style></style>';
      document.querySelector('style').textContent=${JSON.stringify(fs.readFileSync('src/styles.css', 'utf8'))};
      const storage=new Map();Object.defineProperty(window,'localStorage',{value:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)}});
      localStorage.setItem('ai-director-request-logs-v1','[]');
      let sequence=0;crypto.randomUUID=()=> 'fixture-task-'+(++sequence);
      localStorage.setItem('ai-director-settings',JSON.stringify({autoSave:false,videoApiServices:[{id:'test-minimax-video',name:'MiniMax-H3',baseUrl:'http://127.0.0.1:7861',model:'MiniMax-H3',apiKey:'',videoApiFormat:'gradio-minimax-h3'}],activeVideoApiServiceId:'test-minimax-video',chatProviderCategory:'video',chatVideoApiServiceId:'test-minimax-video'}));
      window.fixtureImage='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
      window.fixtureContent={outline:[{id:'chapter',title:'测试章节',description:'',visualPrompt:'# 【镜号01｜总时长14s】'}],mediaLibrary:{assets:[{id:'ref-a',kind:'image',name:'角色·陆清禾',url:fixtureImage},{id:'ref-b',kind:'image',name:'角色·赵石川',url:fixtureImage}],storyboards:{chapter:{sourcePrompt:'fixture',shots:[{id:'shot-one',prompt:'# 【镜号01｜总时长14s】\\n原始镜头提示词',referenceAssetIds:['ref-a','ref-b']},{id:'shot-two',prompt:'# 【镜号02｜总时长10s】\\n另一镜头',referenceAssetIds:['ref-b']}]}}}};
      window.fixtureCalls=[];window.fixtureSends=[];window.confirm=()=>true;
      window.fixtureInvoke=async(command,args)=>{
        fixtureCalls.push({command,args:structuredClone(args)});
        if(command==='load_projects')return [{id:'project',name:'本地测试项目',ratio:'16:9',resolution:'1920 × 1080',createdAt:'2026-10-11',updatedAt:'2026-10-11',path:'fixture-only',state:'制作中',format:'',duration:'',color:'blue'}];
        if(command==='load_api_keys')return {};
        if(command==='load_project_content')return structuredClone(fixtureContent);
        if(command==='save_project_content'){fixtureContent=structuredClone(args.content);return structuredClone(fixtureContent);}
        if(command==='generate_test_video')return new Promise(resolve=>fixtureSends.push({args:structuredClone(args),release:()=>resolve([{localPath:'fixture-video-'+fixtureSends.length+'.mp4',sourceUrl:'fixture://video'}])}));
        if(command==='generate_video_thumbnail')return 'fixture-thumbnail.png';
        if(command==='read_image_attachment')return {dataUrl:fixtureImage};
        throw Error('Unimplemented fixture command: '+command);
      };
    `);
    await evaluate(bundle.outputFiles[0].text);
    await until(`document.querySelector('.project-card h3')?.textContent==='本地测试项目'`);
    await evaluate(`document.querySelector('.project-card').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
    await until(`Boolean(document.querySelector('.workspace-workflow'))`);
    await click('AI生成', `document.querySelector('.workspace-workflow')`);
    await click('AI生成', `document.querySelector('.workspace-main')`);
    await until("document.querySelectorAll('.storyboard-table-row').length===2");
    async function openStoryboardSettings() {
      await evaluate(`document.querySelector('.storyboard-toolbar button[title^="视频比例"]').click()`);
      await until(`Boolean(document.querySelector('[aria-label="分镜视频设置"]'))`);
    }
    async function closeSettings() {
      await evaluate("document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
      await until("!document.querySelector('.ai-duration-popover')");
    }
    await openStoryboardSettings();
    assert.equal(await evaluate("document.querySelectorAll('.ai-video-ratio-grid button').length"), 4);
    assert.equal(await evaluate("document.querySelectorAll('.video-resolution-options button').length"), 4);
    assert.equal(await evaluate("Boolean(document.querySelector('[aria-label=\"MiniMax-H3 总采样次数\"]'))"), false);
    assert.equal(await evaluate("Boolean(document.querySelector('.video-minimax-settings'))"), false);
    await click('9:16', `document.querySelector('[aria-label="分镜视频设置"]')`);
    await click('720p', `document.querySelector('[aria-label="分镜视频设置"]')`);
    const bounds = await evaluate("(()=>{const r=document.querySelector('.ai-duration-popover').getBoundingClientRect();return {bottom:r.bottom,right:r.right,top:r.top,height:r.height}})()");
    assert.ok(bounds.bottom <= 1000 && bounds.right <= 1600 && bounds.top >= 0);
    await closeSettings();
    await evaluate(`document.querySelector('[aria-label="设置视频比例和时长"]').click()`);
    await until(`Boolean(document.querySelector('[aria-label="视频生成设置"]'))`);
    assert.match(await evaluate("document.querySelector('[aria-label=\"设置视频比例和时长\"]').textContent"), /9:16/);
    assert.match(await evaluate("document.querySelector('[aria-label=\"设置视频比例和时长\"]').textContent"), /720p/);
    await closeSettings();
    await click('生成视频', "document.querySelector('.storyboard-table-row')");
    await until("fixtureSends.length===1");
    assert.equal(await evaluate("fixtureSends[0].args.input.steps"), 6);
    assert.equal(await evaluate("fixtureSends[0].args.input.engine"), 'selflift');
    assert.equal(await evaluate("fixtureSends[0].args.input.lowresScale"), 0.5);
    assert.equal(await evaluate("fixtureSends[0].args.input.transitionStep"), 5);
    assert.equal(await evaluate("fixtureSends[0].args.input.width"), 768);
    assert.equal(await evaluate("fixtureSends[0].args.input.height"), 1344);
    assert.equal(await evaluate("fixtureSends[0].args.input.aspectRatio"), '9:16');
    assert.equal(await evaluate("fixtureSends[0].args.input.seconds"), '14');
    await evaluate("fixtureSends[0].release()");
    await until("!document.querySelector('.workspace-ai .ai-send').disabled");
    await evaluate(`document.querySelector('[aria-label="查看 AI 请求日志"]').click()`);
    await until("Boolean(document.querySelector('.ai-request-log-prompt'))");
    const storedLog = await evaluate("JSON.parse(localStorage.getItem('ai-director-request-logs-v1')).find(entry=>entry.projectId==='project')");
    assert.equal(storedLog.request.input.steps, 6);
    assert.equal(storedLog.request.input.width, 768);
    assert.equal(storedLog.request.input.height, 1344);
    await evaluate(`document.querySelector('[aria-label="关闭请求日志"]').click()`);
    await until("fixtureContent.mediaLibrary.storyboards.chapter.shots[0].videoAssetId!==undefined");
    await evaluate("document.dispatchEvent(new CustomEvent('ai-director-library-assets-drop',{detail:[{id:'ref-b',name:'角色·赵石川'},{id:'ref-a',name:'角色·陆清禾'}]}))");
    await until("document.querySelectorAll('.ai-attachment-chips > span').length===2");
    await input('.workspace-ai .ai-compose-box textarea', '右侧视频提示词');
    await evaluate("document.querySelector('.workspace-ai .ai-send').click()");
    await until("fixtureSends.length===2");
    assert.equal(await evaluate("fixtureSends[1].args.input.steps"), 6);
    assert.equal(await evaluate("fixtureSends[1].args.input.engine"), 'selflift');
    await evaluate("fixtureSends[1].release()");
    await until("!document.querySelector('.workspace-ai .ai-send').disabled");
    // Batch generation must not reopen manual sampling controls or change the fixed recipe.
    await evaluate("for(const shot of fixtureContent.mediaLibrary.storyboards.chapter.shots){delete shot.videoAssetId;delete shot.videoAssetIds}fixtureContent.mediaLibrary.storyboards.chapter.shots.push({id:'shot-three',prompt:'# 【镜号03｜总时长6s】',referenceAssetIds:[]})");
    await click('返回项目');
    await until("Boolean(document.querySelector('.project-card'))");
    await evaluate("document.querySelector('.project-card').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    await until("Boolean(document.querySelector('.workspace-workflow'))");
    await click('AI生成', `document.querySelector('.workspace-workflow')`);
    await click('AI生成', `document.querySelector('.workspace-main')`);
    await until("document.querySelectorAll('.storyboard-table-row').length===3");
    await click('批量视频');
    await until("fixtureSends.length===5");
    assert.deepEqual(await evaluate("fixtureSends.slice(2).map(item=>item.args.input.steps)"), [6,6,6]);
    assert.deepEqual(await evaluate("[...new Set(fixtureSends.slice(2).map(item=>item.args.input.engine))]"), ['selflift']);
    await openStoryboardSettings();
    assert.equal(await evaluate("Boolean(document.querySelector('[aria-label=\"MiniMax-H3 总采样次数\"]'))"), false);
    await closeSettings();
    await evaluate("fixtureSends.slice(2).forEach(item=>item.release())");
    await until("document.body.textContent.includes('批量生成完成：成功 3/3')");
  } finally { socket.close(); await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`); }
});
