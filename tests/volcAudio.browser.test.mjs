import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';

const port = process.env.AIDY_TEST_CDP_PORT;
// A real silent WAV lets the attachment player exercise browser play/pause events.
const silentWave = Buffer.alloc(44 + 8000 * 3);
silentWave.write('RIFF', 0);silentWave.writeUInt32LE(silentWave.length - 8, 4);silentWave.write('WAVEfmt ', 8);silentWave.writeUInt32LE(16, 16);silentWave.writeUInt16LE(1, 20);silentWave.writeUInt16LE(1, 22);silentWave.writeUInt32LE(8000, 24);silentWave.writeUInt32LE(8000, 28);silentWave.writeUInt16LE(1, 32);silentWave.writeUInt16LE(8, 34);silentWave.write('data', 36);silentWave.writeUInt32LE(silentWave.length - 44, 40);silentWave.fill(128, 44);
const fixtureAudio = 'data:audio/wav;base64,' + silentWave.toString('base64');
test('Volc audio provider configures, generates, archives, retries saving, and stops with the native protocol', { skip: !port }, async () => {
  const bundle = await build({ entryPoints: ['src/main.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' }, plugins: [{ name: 'qwen-fixture', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\// }, args => ({ path: args.path, namespace: 'native-fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'native-fixture' }, () => ({ contents: `export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const convertFileSrc=path=>/\\.(mp3|wav|flac)$/i.test(path)?window.fixtureAudio:window.fixtureImage;export const listen=async(name,callback)=>{window.fixtureEvents[name]=callback;return()=>{if(window.fixtureEvents[name]===callback)delete window.fixtureEvents[name]}};export const getCurrentWindow=()=>({onCloseRequested:async callback=>{window.fixtureClose=callback;return()=>{if(window.fixtureClose===callback)window.fixtureClose=null}},destroy:async()=>{window.fixtureDestroyed=true}});export const open=async()=>window.fixtureFiles;export const save=async()=>null;` }));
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
  async function until(expression) { for(let i=0;i<100;i++){if(await evaluate(expression))return;await new Promise(resolve=>setTimeout(resolve,50));}throw Error(`Missing ${expression}\n${await evaluate("JSON.stringify([...document.querySelectorAll('.workspace-shell,.workspace-layout,.workspace-ai,.ai-conversation,.ai-messages,.ai-input-wrap,.ai-send,#music-settings')].map(e=>({cls:e.className,rect:e.getBoundingClientRect().toJSON(),flex:getComputedStyle(e).flex,minHeight:getComputedStyle(e).minHeight,display:getComputedStyle(e).display,rows:getComputedStyle(e).gridTemplateRows,row:getComputedStyle(e).gridRow,height:getComputedStyle(e).height})))")}\n${await evaluate('document.body.innerText.slice(-3000)')}`); }
  async function click(label,scope='document') { await evaluate(`(()=>{const button=[...${scope}.querySelectorAll('button')].find(item=>item.textContent.trim()===${JSON.stringify(label)});if(!button||button.disabled)throw Error('Button unavailable: '+${JSON.stringify(label)});button.click()})()`); }
  async function doubleClick(selector) {
    const point=await evaluate(`(()=>{const rect=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:rect.x+rect.width/2,y:rect.y+rect.height/2}})()`);
    for(const clickCount of [1,2]) {
      await call('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount});
      await call('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount});
    }
  }
  async function input(selector,value) { await evaluate(`(()=>{const item=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(Object.getPrototypeOf(item),'value').set.call(item,${JSON.stringify(value)});item.dispatchEvent(new Event('input',{bubbles:true}))})()`); }
  async function limitMode(label,value) { await evaluate(`(()=>{const item=document.querySelector('[aria-label="音乐 ${label}模式"]');item.value=${JSON.stringify(value)};item.dispatchEvent(new Event('change',{bubbles:true}))})()`); }
  async function toolbarLayout() {
    return evaluate("(()=>{const toolbar=document.querySelector('.ai-compose-toolbar').getBoundingClientRect();return [...document.querySelectorAll('.ai-compose-toolbar .ai-provider-mode,.ai-compose-toolbar .ai-attachment-tool,.ai-compose-toolbar .ai-send')].map(button=>{const r=button.getBoundingClientRect();return [r.x-toolbar.x,r.y-toolbar.y,r.width,r.height].map(n=>Math.round(n*100)/100)})})()");
  }
  async function assertToolbarStable(expected) {
    const layout=await toolbarLayout();assert.equal(layout.length,6);assert.deepEqual(layout,expected);
    assert.equal(await evaluate("(()=>{const tools=document.querySelector('.ai-compose-toolbar .ai-input-tools');const send=document.querySelector('.ai-send').getBoundingClientRect();return tools.getBoundingClientRect().right+2<=send.left&&tools.scrollWidth<=tools.clientWidth+1})()"),true,'parameter controls must fit before the send button');
  }
  async function assertImagePopoverPlaced() {
    await until("(()=>{const p=document.querySelector('.ai-image-setting-popover').getBoundingClientRect();const anchor=document.querySelector('.ai-generation-settings-trigger[data-settings-kind=image]').getBoundingClientRect();return Math.abs(anchor.top-p.bottom-8)<1&&p.top>=8&&p.left>=8&&p.right<=innerWidth-8})()");
  }
  async function assertVideoPopoverPlaced() {
    await until("(()=>{const p=document.querySelector('[aria-label=\"视频生成设置\"]').getBoundingClientRect();const anchor=document.querySelector('[aria-label=\"设置视频比例和时长\"]').getBoundingClientRect();return Math.abs(anchor.top-p.bottom-8)<1&&p.top>=8&&p.left>=8&&p.right<=innerWidth-8})()");
  }
  async function assertMusicPopoverPlaced() {
    await until("(()=>{const p=document.querySelector('#music-settings').getBoundingClientRect();const box=document.querySelector('.ai-compose-box').getBoundingClientRect();const anchor=document.querySelector('[aria-label=\"设置音乐参数\"]').getBoundingClientRect();return Math.abs(p.width-Math.min(312,box.width,innerWidth-16))<1&&Math.abs(p.right-box.right)<1&&Math.abs(p.bottom-(anchor.top-8))<1&&p.left>=box.left-1&&p.top>=8&&p.right<=innerWidth-8})()");
    assert.equal(await evaluate("(()=>{const p=document.querySelector('#music-settings');return p.scrollWidth<=p.clientWidth+1&&[...p.querySelectorAll('input')].every(input=>{const r=input.getBoundingClientRect();return r.width>0&&r.right<=p.getBoundingClientRect().right-8})})()"),true,'all four parameters must fit inside the right-aligned panel');
  }
  try {
    await call('Runtime.enable');
    await call('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
    await evaluate(`
      document.body.innerHTML='<div id="root"></div>';document.head.innerHTML='<style></style>';document.querySelector('style').textContent=${JSON.stringify(fs.readFileSync('src/styles.css','utf8')+fs.readFileSync('src/MusicGenerator.css','utf8')+fs.readFileSync('src/chatMessageText.css','utf8')+fs.readFileSync('src/imageEditing.css','utf8'))};
      const storage=new Map();Object.defineProperty(window,'localStorage',{value:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)}});
      localStorage.setItem('ai-director-settings',JSON.stringify({autoSave:false,aiServices:[{id:'writing-cloud',name:'写作备用 Agent',baseUrl:'https://fixture.invalid/v1',model:'writing-model',apiKey:'fixture-key',maxTokens:3072},{id:'test-local-agent',name:'测试本地语言',baseUrl:'http://127.0.0.1:7861/v1',model:'qwen3.8-flash-next-q2_0',apiKey:'',localUnified:true,maxTokens:4096}],activeAiServiceId:'test-local-agent',chatProviderCategory:'agent',chatAiServiceId:'test-local-agent',audioApiServices:[{id:'audio-local-yue2',name:'本地-YuE2',baseUrl:'',model:'YuE2',apiKey:''},{id:'audio-local-backup',name:'本地-YuE2-备用',baseUrl:'http://127.0.0.1:7862',model:'YuE2',apiKey:'',localUnified:true}]}));
      let sequence=0;crypto.randomUUID=()=> 'fixture-task-'+(++sequence);
      window.__TAURI_INTERNALS__={};window.fixtureEvents={};window.fixtureLogs=[];window.fixtureCalls=[];window.fixtureSends=[];window.fixtureFiles=[];window.confirm=()=>true;window.alert=message=>{window.fixtureAlert=message};
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.fixtureCopied=text}}});
      window.fixtureAudio=${JSON.stringify(fixtureAudio)};
      window.fixtureImage='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
      window.fixtureContent={outline:[{id:'chapter',title:'测试章节',description:'',visualPrompt:'# 【镜号01】'}],mediaLibrary:{visualAssets:[{id:'character-one',name:'陆青禾',category:'character',description:'年轻女孩',createdAt:'2026-10-12'}],assets:[{id:'ref-a',kind:'image',name:'角色·陆青禾',source:'fixture',prompt:'fixture',url:fixtureImage},{id:'ref-b',kind:'image',name:'场景·药圃',source:'fixture',prompt:'fixture',url:fixtureImage}],storyboards:{chapter:{sourcePrompt:'fixture',shots:[{id:'shot-one',prompt:'两个角色在药圃',referenceAssetIds:['ref-a','ref-b']},{id:'shot-too-many',prompt:'太多参考图',referenceAssetIds:Array(11).fill('ref-a')}]}}}};
      window.fixtureInvoke=async(command,args)=>{
        fixtureCalls.push({command,args:structuredClone(args)});
        if(command==='load_projects')return [{id:'project',name:'Qwen测试项目',ratio:'16:9',resolution:'1920 × 1080',createdAt:'2026-10-12',updatedAt:'2026-10-12',path:'fixture-only',state:'制作中',format:'',duration:'',color:'blue'}];
        if(command==='load_api_keys')return {'writing-cloud':'fixture-key','audio-volc-generation-1':'fixture-volc-key'};
        if(command==='save_api_keys')return;
        if(command==='load_ai_request_logs')return structuredClone(fixtureLogs);
        if(command==='save_ai_request_log'){fixtureLogs=[args.entry,...fixtureLogs.filter(item=>item.id!==args.entry.id)];return;}
        if(command==='get_default_projects_directory'||command==='get_default_edit_preview_cache_directory')return 'fixture-only';
        if(command==='validate_edit_preview_cache_directory')return args.directory;
        if(command==='load_project_content')return structuredClone(fixtureContent);
        if(command==='save_project_content'){if(window.fixtureFailSave)throw Error('fixture disk full');fixtureContent=structuredClone(args.content);return;}

        if(command==='prepare_music_source'){if(window.fixtureSourceFail)throw Error('invalid audio');return;}
        if(command==='test_local_service')return {model:args.capability==='language'?'detected-qwen3.8':'YuE2',message:'连接成功 · 可用'};
        if(command==='chat_local_language'){
          window.fixtureLanguageInput=structuredClone(args.input);
          return new Promise(resolve=>{window.fixtureChatResolve=resolve;setTimeout(()=>fixtureEvents['local-language-progress']?.({payload:{requestId:args.input.requestId,text:'流式回复片段'}}),100)});
        }
        if(command==='chat_music_assistant'){
          window.fixtureWritingInput=structuredClone(args.input);
          return new Promise((resolve,reject)=>{window.fixtureWritingResolve=resolve;window.fixtureWritingReject=reject;});
        }
        if(command==='stop_local_chat'&&args.requestId===window.fixtureWritingInput?.requestId){fixtureWritingResolve('已停止的写作内容');return;}
        if(command==='stop_local_chat'){fixtureChatResolve('流式回复片段\\n[已停止回复]');return;}
        if(command==='generate_volc_audio'){
          window.fixtureVolcInput=structuredClone(args.input);
          return new Promise((resolve,reject)=>{window.fixtureVolcResolve=resolve;window.fixtureVolcReject=reject;});
        }
        if(command==='stop_volc_audio'){window.fixtureVolcStopped=args.requestId;fixtureVolcReject('已停止本次音频请求');return;}
        if(command==='submit_local_music'){
          window.fixtureMusicSubmits=(window.fixtureMusicSubmits||0)+1;
          window.fixtureMusicStatus='queued';
          return {task_id:'12345678-1234-1234-1234-'+String(fixtureMusicSubmits).padStart(12,'0'),status:'queued',message:'已加入统一队列'};
        }
        if(command==='get_local_task'){
          if(window.fixtureQueryFail)throw Error('offline');
          return {task_id:args.taskId,status:fixtureMusicStatus,seed:123,message:fixtureMusicStatus==='queued'?'已加入统一队列':fixtureMusicStatus==='complete'?'生成完成':fixtureMusicStatus==='cancelled'?'已取消':'正在加载模型'};
        }
        if(command==='cancel_local_task'){window.fixtureMusicStatus='cancelled';return {task_id:args.taskId,status:'cancelled',message:'已取消'};}
        if(command==='download_local_music')return {id:'music-'+args.taskId,path:'D:/fixture/music.flac',byteSize:8192};
        if(command==='test_qwen_image_connection')return {referenceLimit:10};
        if(command==='generate_test_image'){
          fixtureSends.push(structuredClone(args.input));
          for(const status of ['queued','running','complete'])fixtureEvents['qwen-image-progress']?.({payload:{requestId:args.input.requestId,source:args.input.source,taskId:'00000000-0000-0000-0000-000000000001',status,message:status==='complete'?'图片生成完成':'图片任务'+status}});
          return [fixtureImage];
        }
        if(command==='cache_generated_images')return args.input.images.map((_,index)=>({id:'image-'+fixtureSends.length+'-'+index,originalPath:'fixture.png',thumbnailPath:'fixture-thumb.png',byteSize:64}));
        if(command==='read_image_attachment'||command==='read_chat_image_attachment')return {dataUrl:fixtureImage,name:args.path.split('/').pop(),path:args.path};
        throw Error('Unimplemented fixture command: '+command);
      };
    `);
    await evaluate(bundle.outputFiles[0].text);
    await until("document.querySelector('.project-card h3')?.textContent==='Qwen测试项目'");

    await click('设置');await click('AI 服务');await click('音频 API');await click('火山-音频生成-1');
    assert.ok(await evaluate("document.body.innerText.includes('火山-音频生成-1')"));
    assert.equal(await evaluate("document.querySelectorAll('.ai-key-control').length"),1);
    assert.equal(await evaluate("document.querySelector('.ai-key-control input').type"),'password');
    assert.ok(await evaluate("document.querySelector('.ai-service-fields').innerText.includes('API Key')"));
    const settingsShot=await call('Page.captureScreenshot');fs.writeFileSync('tmp/volc-audio-provider.png',Buffer.from(settingsShot.data,'base64'));
    await click('保存');await until("!document.querySelector('.settings-overlay')");
    assert.equal(await evaluate("JSON.parse(localStorage.getItem('ai-director-settings')).audioApiServices.find(s=>s.id==='audio-volc-generation-1').apiKey"),'');
    await evaluate("document.querySelector('.project-card').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    await until("Boolean(document.querySelector('.workspace-workflow'))");
    // The cloud provider uses its documented protocol and independent controls.
    await doubleClick('.ai-audio-launcher');
    await until("Boolean(document.querySelector('.ai-provider-popover'))");
    await evaluate("[...document.querySelectorAll('.ai-provider-popover .provider-service-row')].find(row=>row.querySelector('span')?.textContent==='火山-音频生成-1').click()");
    await until("document.querySelector('.ai-mode-badge').textContent==='音频生成 · 火山-音频生成-1'");
    await evaluate("document.querySelector('[aria-label=设置音乐参数]').click()");
    await until("Boolean(document.querySelector('[aria-label=音频输出格式]'))");
    assert.equal(await evaluate("Boolean(document.querySelector('[aria-label=\"音乐 采样步数\"]'))"),false);
    await evaluate("(()=>{const select=document.querySelector('[aria-label=音频输出格式]');select.value='ogg_opus';select.dispatchEvent(new Event('change',{bubbles:true}))})()");
    assert.equal(await evaluate("document.querySelector('[aria-label=音频采样率]').value"),'48000');
    const volcShot=await call('Page.captureScreenshot');fs.writeFileSync('tmp/volc-audio-settings.png',Buffer.from(volcShot.data,'base64'));
    await evaluate("document.querySelector('[aria-label=设置音乐参数]').click()");
    await evaluate("window.fixtureFiles=['D:/fixture/reference.png'];document.querySelector('[aria-label=选择音频生成参考文件]').click()");
    await until("Boolean(document.querySelector('[aria-label=\"移除参考 1\"]'))");
    await evaluate("document.querySelector('[aria-label=\"移除参考 1\"]').click()");
    await evaluate("window.fixtureFiles=['D:/fixture/reference-1.wav','D:/fixture/reference-2.mp3'];document.querySelector('[aria-label=选择音频生成参考文件]').click()");
    await until("Boolean(document.querySelector('[aria-label=\"移除参考 2\"]'))");
    await input('[aria-label=音频提示词]','5 秒雨声，远处有一声雷鸣');
    await evaluate("document.querySelector('.ai-send').click()");
    await until("Boolean(window.fixtureVolcInput)");
    assert.equal(await evaluate('fixtureVolcInput.model'),'seed-audio-1.0');
    assert.equal(await evaluate('fixtureVolcInput.apiKey'),'fixture-volc-key');
    assert.equal(await evaluate('fixtureVolcInput.options.sampleRate'),48000);
    assert.deepEqual(await evaluate('fixtureVolcInput.options.referencePaths'),['D:/fixture/reference-1.wav','D:/fixture/reference-2.mp3']);
    assert.equal(await evaluate('fixtureVolcInput.prompt'),'5 秒雨声，远处有一声雷鸣');
    assert.equal(await evaluate('fixtureCalls.filter(c=>c.command===\"submit_local_music\").length'),0);
    await evaluate("fixtureVolcResolve({id:'volc-fixture-1',path:'D:/fixture/volc-audio.mp3',byteSize:1024})");
    await until("fixtureContent.mediaLibrary.assets.some(a=>a.source==='火山-音频生成-1 · 音频生成')");
    assert.equal(await evaluate("fixtureLogs.find(l=>l.command==='generate_volc_audio').request.input.apiKey"),'[已隐藏]');
    await until("fixtureLogs.some(l=>l.command==='generate_volc_audio'&&l.status==='success')");
    await input('[aria-label=音频提示词]','停止测试');
    await evaluate("window.fixtureVolcInput=null;document.querySelector('.ai-send').click()");
    await until("fixtureVolcInput?.prompt==='停止测试'");
    await evaluate("document.querySelector('.ai-send').click()");
    await until("window.fixtureVolcStopped===fixtureVolcInput.requestId");
    await until("document.querySelector('.music-chat-progress').textContent.includes('已停止')");
    await until("!document.querySelector('.ai-send .ai-stop-icon')");
    await input('[aria-label=音频提示词]','保存重试测试');
    await evaluate("window.fixtureVolcInput=null;document.querySelector('.ai-send').click()");
    await until("fixtureVolcInput?.prompt==='保存重试测试'");
    await evaluate("window.fixtureFailSave=true;fixtureVolcResolve({id:'volc-fixture-2',path:'D:/fixture/volc-audio-2.mp3',byteSize:1024})");
    await until("document.querySelector('.music-chat-progress').textContent.includes('恢复保存')");
    const submissions=await evaluate("fixtureCalls.filter(c=>c.command==='generate_volc_audio').length");
    await evaluate("window.fixtureFailSave=false");
    await click('恢复查询 / 保存');
    await until("fixtureContent.mediaLibrary.assets.some(a=>a.id==='volc-fixture-2')");
    await until("!document.querySelector('.music-chat-progress button')");
    assert.equal(await evaluate("fixtureCalls.filter(c=>c.command==='generate_volc_audio').length"),submissions);
    assert.equal(await evaluate("fixtureContent.mediaLibrary.assets.filter(a=>a.id==='volc-fixture-2').length"),1);
  } finally { socket.close();await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`); }
});
