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
test('local language and music persist settings, stream replies, cancel tasks, and archive recoverable results', { skip: !port }, async () => {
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
        if(command==='load_api_keys')return {'writing-cloud':'fixture-key'};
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

    await click('设置');await click('AI 服务');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.api-category-tabs button')].map(button=>button.textContent)"),['Agent API','音频 API','图片 API','视频 API']);
    await click('测试本地语言');
    assert.equal(await evaluate("document.querySelectorAll('.ai-key-control').length"),0);
    assert.equal(await evaluate("document.querySelector('#agent-max-reply-tokens').value"),'4096');
    const replySettingsScreenshot=await call('Page.captureScreenshot');fs.writeFileSync('tmp/reply-length-settings-preview.png',Buffer.from(replySettingsScreenshot.data,'base64'));
    await input('#agent-max-reply-tokens','8192');
    assert.equal(await evaluate("document.querySelector('[aria-label=调整最大回复长度]').value"),'8192');
    await click('写作备用 Agent');
    assert.equal(await evaluate("document.querySelector('#agent-max-reply-tokens')"),null);
    await click('测试本地语言');
    assert.equal(await evaluate("document.querySelector('#agent-max-reply-tokens').value"),'8192');
    await evaluate("document.querySelector('[aria-label=恢复默认回复长度]').click()");
    assert.equal(await evaluate("document.querySelector('#agent-max-reply-tokens').value"),'4096');
    await input('[aria-label=调整最大回复长度]','8192');
    assert.equal(await evaluate("document.querySelector('#agent-max-reply-tokens').value"),'8192');
    await click('测试连接');await until("document.body.innerText.includes('连接成功 · 可用')");
    assert.equal(await evaluate("[...document.querySelectorAll('.ai-service-fields input[spellcheck=false]')].at(-1).value"),'detected-qwen3.8');
    await click('音频 API');await click('本地-YuE2');
    assert.equal(await evaluate("document.querySelectorAll('.ai-key-control').length"),0);
    assert.equal(await evaluate("document.querySelector('.ai-service-fields input[spellcheck=false]').value"),'http://127.0.0.1:7861');
    await click('测试连接');await until("document.body.innerText.includes('连接成功 · 可用')");
    await click('保存');await until("!document.querySelector('.settings-overlay')");
    assert.equal(await evaluate("JSON.parse(localStorage.getItem('ai-director-settings')).audioApiServices[0].localUnified"),true);
    assert.equal(await evaluate("JSON.parse(localStorage.getItem('ai-director-settings')).aiServices.find(service=>service.id==='test-local-agent').maxTokens"),8192);
    assert.equal(await evaluate("JSON.parse(localStorage.getItem('ai-director-settings')).aiServices.find(service=>service.id==='writing-cloud').maxTokens"),3072);
    await click('设置');await click('AI 服务');await click('测试本地语言');
    assert.equal(await evaluate("document.querySelector('#agent-max-reply-tokens').value"),'8192');
    await click('保存');await until("!document.querySelector('.settings-overlay')");
    await evaluate("document.querySelector('.project-card').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    await until("Boolean(document.querySelector('.workspace-workflow'))");
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.ai-provider-switch > button')].map(button=>button.getAttribute('aria-label').split('，')[0])"),['对话 API','音频 API','图片 API','视频 API']);
    await input('.ai-compose-box textarea','你好');await click('↑',"document.querySelector('.ai-compose-box')");
    await until("document.querySelector('.local-chat-progress')?.innerText.includes('流式回复片段')");
    assert.equal(await evaluate('fixtureLanguageInput.config.localUnified'),true);
    assert.equal(await evaluate('fixtureLanguageInput.config.apiKey'),'');
    assert.equal(await evaluate('fixtureLanguageInput.config.maxTokens'),8192);
    assert.equal(await evaluate("fixtureLogs.find(log=>log.command==='chat_local_language').request.input.config.maxTokens"),8192);
    assert.equal(await evaluate('fixtureLanguageInput.messages.at(-1).content'),'你好');
    assert.equal(await evaluate("[...document.querySelectorAll('.local-chat-progress button')].some(button=>button.textContent.includes('停止回复') || button.getAttribute('aria-label')==='停止回复')"),false);
    assert.equal(await evaluate("document.querySelector('.ai-compose-toolbar .ai-send').getAttribute('aria-label')"),'停止回复');
    assert.equal(await evaluate("document.querySelector('.ai-compose-toolbar .ai-send').disabled"),false);
    assert.equal(await evaluate("Boolean(document.querySelector('.ai-compose-toolbar .ai-stop-icon'))"),true);
    const stopScreenshot=await call('Page.captureScreenshot');fs.writeFileSync('tmp/chat-stop-preview.png',Buffer.from(stopScreenshot.data,'base64'));
    await evaluate("document.querySelector('.ai-compose-toolbar .ai-send').click()");await until("!document.querySelector('.local-chat-progress')");
    await until("fixtureContent.aiChat.messages.some(message=>message.text.includes('流式回复片段'))");
    assert.equal(await evaluate("fixtureCalls.filter(call=>call.command==='stop_local_chat').length"),1);
    await until("document.querySelector('.ai-compose-toolbar .ai-send').getAttribute('aria-label')==='发送' && !document.querySelector('.ai-compose-toolbar .ai-send').disabled");
    assert.equal(await evaluate("Boolean(document.querySelector('.ai-compose-toolbar .ai-stop-icon'))"),false);
    // Completing a reply also restores the same composer control.
    await input('.ai-compose-box textarea','再回复一次');await click('↑',"document.querySelector('.ai-compose-box')");
    await until("document.querySelector('.local-chat-progress')?.innerText.includes('流式回复片段')");
    await evaluate("fixtureChatResolve('正常完成的回复')");
    await until("fixtureContent.aiChat.messages.some(message=>message.text==='正常完成的回复')");
    await until("document.querySelector('.ai-compose-toolbar .ai-send').getAttribute('aria-label')==='发送' && !document.querySelector('.ai-compose-toolbar .ai-send').disabled");
    assert.equal(await evaluate("fixtureCalls.filter(call=>call.command==='stop_local_chat').length"),1);
    const fixedToolbar=await toolbarLayout();
    await input('.ai-compose-box textarea','保留这条对话草稿');
    await evaluate("document.querySelector('.ai-audio-launcher').click()");
    await until("document.querySelector('.ai-mode-badge').textContent==='音频生成 · 本地-YuE2'");
    await assertToolbarStable(fixedToolbar);
    assert.equal(await evaluate("document.querySelector('.ai-attachment-tool').disabled"),true);
    // Parameter buttons share the video appearance in both themes and open states.
    await evaluate("document.querySelector('.workspace-layout').style.setProperty('--ai-panel-width','380px')");
    await until("Math.abs(document.querySelector('.workspace-ai').getBoundingClientRect().width-380)<0.1");
    for(const theme of ['dark','light']) {
      await evaluate(`document.documentElement.dataset.theme='${theme}'`);
      const signatures=[];
      for(const modeIndex of [3,1,2]) {
        await evaluate(`document.querySelectorAll('.ai-provider-switch button')[${modeIndex}].click()`);
        const appearance=()=>evaluate("(()=>{const button=document.querySelector('.ai-compose-toolbar .ai-generation-settings-trigger');const s=getComputedStyle(button);const icon=button.querySelector('svg');return [button.className,button.type,button.getAttribute('aria-haspopup'),button.parentElement.className,...Array.from(button.children,child=>child.tagName),s.height,s.padding,s.borderWidth,s.borderRadius,s.borderColor,s.backgroundColor,s.color,s.fontFamily,s.fontSize,s.fontWeight,s.gap,getComputedStyle(icon).color,icon.outerHTML]})()");
        const closed=await appearance();
        await evaluate("document.querySelector('.ai-compose-toolbar .ai-generation-settings-trigger').click()");
        await until("document.querySelector('.ai-compose-toolbar .ai-generation-settings-trigger').getAttribute('aria-expanded')==='true'");
        const expanded=await appearance();
        const shot=await call('Page.captureScreenshot');fs.writeFileSync(`tmp/parameter-button-${theme}-${modeIndex}-preview.png`,Buffer.from(shot.data,'base64'));
        signatures.push({closed,expanded});
        await evaluate("document.querySelector('.ai-compose-toolbar .ai-generation-settings-trigger').click()");
        await until("document.querySelector('.ai-compose-toolbar .ai-generation-settings-trigger').getAttribute('aria-expanded')==='false'");
      }
      assert.deepEqual(signatures[1],signatures[0],'audio parameter button must match video');
      assert.deepEqual(signatures[2],signatures[0],'image parameter button must match video');
    }
    await evaluate("document.documentElement.dataset.theme='dark'");
    // Each supported panel width keeps all five icons and send in the same slots.
    for(const width of [300,380,480]) {
      await evaluate(`document.querySelector('.workspace-layout').style.setProperty('--ai-panel-width','${width}px')`);
      await until(`Math.abs(document.querySelector('.workspace-ai').getBoundingClientRect().width-${width})<0.1`);
      await evaluate("document.querySelector('.ai-provider-switch button').click()");
      const baseline=await toolbarLayout();
      for(const modeIndex of [1,2,3,0]) {
        await evaluate(`document.querySelectorAll('.ai-provider-switch button')[${modeIndex}].click()`);
        await assertToolbarStable(baseline);
        if(modeIndex!==0) assert.equal(await evaluate("getComputedStyle(document.querySelector('.ai-compose-toolbar .ai-generation-settings-trigger span')).display==='none'"),width===300);
      }
      await evaluate("document.querySelector('.ai-audio-launcher').click()");
      await assertToolbarStable(baseline);
      assert.equal(await evaluate("getComputedStyle(document.querySelector('.ai-generation-settings-trigger[data-settings-kind=music] span')).display==='none'"),width===300);
    }
    await evaluate("document.querySelectorAll('.ai-provider-switch button')[2].click()");
    await until("Boolean(document.querySelector('.ai-generation-settings-trigger[data-settings-kind=image]'))");
    await evaluate("document.querySelector('.ai-generation-settings-trigger[data-settings-kind=image]').click()");
    await until("Boolean(document.querySelector('.ai-image-setting-popover'))");
    const imagePanelShell=await evaluate("(()=>{const s=getComputedStyle(document.querySelector('.ai-image-setting-popover'));return [s.padding,s.borderRadius,s.borderColor,s.backgroundColor,s.boxShadow]})()");
    // Image panels use their measured height, keeping the same gap as audio.
    for(const width of [300,380,480]) {
      await evaluate(`document.querySelector('.workspace-layout').style.setProperty('--ai-panel-width','${width}px')`);
      await until(`Math.abs(document.querySelector('.workspace-ai').getBoundingClientRect().width-${width})<0.1`);
      await assertImagePopoverPlaced();
      if(width===380) {
        const shot=await call('Page.captureScreenshot');fs.writeFileSync('tmp/image-settings-gap-preview.png',Buffer.from(shot.data,'base64'));
      }
    }
    for(const [width,height] of [[1280,800],[1600,640],[1600,1000]]) {
      await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
      await assertImagePopoverPlaced();
    }
    await evaluate("document.querySelector('.ai-image-setting-popover').style.paddingBottom='28px'");
    await assertImagePopoverPlaced();
    await evaluate("document.querySelector('.ai-image-setting-popover').style.paddingBottom=''");
    await assertImagePopoverPlaced();
    const imagePanelGap=await evaluate("document.querySelector('.ai-generation-settings-trigger[data-settings-kind=image]').getBoundingClientRect().top-document.querySelector('.ai-image-setting-popover').getBoundingClientRect().bottom");
    await evaluate("document.querySelectorAll('.ai-provider-switch button')[3].click()");
    await until("Boolean(document.querySelector('[aria-label=\"设置视频比例和时长\"]'))");
    await evaluate("document.querySelector('[aria-label=\"设置视频比例和时长\"]').click()");
    await until("Boolean(document.querySelector('[aria-label=\"视频生成设置\"]'))");
    for(const width of [300,380,480]) {
      await evaluate(`document.querySelector('.workspace-layout').style.setProperty('--ai-panel-width','${width}px')`);
      await until(`Math.abs(document.querySelector('.workspace-ai').getBoundingClientRect().width-${width})<0.1`);
      await assertVideoPopoverPlaced();
      if(width===380) {
        const shot=await call('Page.captureScreenshot');fs.writeFileSync('tmp/video-settings-gap-preview.png',Buffer.from(shot.data,'base64'));
      }
    }
    for(const [width,height] of [[1280,800],[1600,640],[1600,1000]]) {
      await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
      await assertVideoPopoverPlaced();
    }
    await evaluate("document.querySelector('[aria-label=\"视频生成设置\"]').style.paddingBottom='28px'");
    await assertVideoPopoverPlaced();
    await evaluate("document.querySelector('[aria-label=\"视频生成设置\"]').style.paddingBottom=''");
    await assertVideoPopoverPlaced();
    assert.equal(await evaluate("document.querySelector('[aria-label=\"设置视频比例和时长\"]').getBoundingClientRect().top-document.querySelector('[aria-label=\"视频生成设置\"]').getBoundingClientRect().bottom"),imagePanelGap,'video and image panel gaps must match');
    // Providers have different panel heights and extra settings.
    for(const provider of ['本地 MiniMax-H3']) {
      await doubleClick('.ai-provider-switch button:nth-child(4)');
      await until("Boolean(document.querySelector('.ai-provider-popover'))");
      await evaluate(`(()=>{const row=[...document.querySelectorAll('.ai-provider-popover .provider-service-row')].find(item=>item.querySelector('span')?.textContent===${JSON.stringify(provider)});if(!row)throw Error('Missing video provider');row.click()})()`);
      await evaluate("document.querySelector('[aria-label=\"设置视频比例和时长\"]').click()");
      await until("Boolean(document.querySelector('[aria-label=\"视频生成设置\"]'))");
      await assertVideoPopoverPlaced();
      assert.equal(await evaluate("document.querySelector('[aria-label=\"视频生成设置\"] .video-minimax-settings').classList.contains('inactive')"),provider!=='本地 MiniMax-H3');
    }

    await evaluate("document.querySelector('.ai-audio-launcher').click()");
    await until("Boolean(document.querySelector('[aria-label=\"设置音乐参数\"]'))");
    await evaluate("document.querySelector('[aria-label=\"设置音乐参数\"]').click()");
    await until("Boolean(document.querySelector('#music-settings'))");
    assert.deepEqual(await evaluate("(()=>{const s=getComputedStyle(document.querySelector('#music-settings'));return [s.padding,s.borderRadius,s.borderColor,s.backgroundColor,s.boxShadow]})()"),imagePanelShell);
    await assertMusicPopoverPlaced();
    assert.equal(await evaluate("document.querySelector('[aria-label=\"设置音乐参数\"]').getBoundingClientRect().top-document.querySelector('#music-settings').getBoundingClientRect().bottom"),imagePanelGap,'image and audio panel gaps must match');
    // Resize while open, and keep every mode inside the composer instead of covering the editor.
    for(const width of [300,380,480]) {
      await evaluate(`document.querySelector('.workspace-layout').style.setProperty('--ai-panel-width','${width}px')`);
      await until(`Math.abs(document.querySelector('.workspace-ai').getBoundingClientRect().width-${width})<0.1`);
      const baseline=await toolbarLayout();
      for(const label of ['歌曲创作','歌曲翻唱','纯音乐']) {
        await click(label,"document.querySelector('#music-settings')");
        await assertMusicPopoverPlaced();
        await assertToolbarStable(baseline);
        if(width===380) {
          assert.ok(await evaluate("document.querySelector('#music-settings').getBoundingClientRect().height<=250"),'normal panel height should remain close to the image settings');
          const shot=await call('Page.captureScreenshot');fs.writeFileSync(`tmp/music-panel-${label}-preview.png`,Buffer.from(shot.data,'base64'));
        }
      }
    }
    await call('Emulation.setDeviceMetricsOverride',{width:1600,height:640,deviceScaleFactor:1,mobile:false});
    await assertMusicPopoverPlaced();
    await call('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
    await assertMusicPopoverPlaced();
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await evaluate("document.querySelector('.workspace-layout').style.setProperty('--ai-panel-width','300px')");
    await until("Math.abs(document.querySelector('.workspace-ai').getBoundingClientRect().width-300)<0.1");
    // Single click switches mode; real double-click opens the matching audio menu.
    assert.equal(await evaluate("Boolean(document.querySelector('.ai-provider-popover'))"),false);
    await evaluate("document.querySelector('.ai-provider-switch button').click()");
    await doubleClick('.ai-audio-launcher');
    await until("document.querySelector('.ai-provider-popover')?.getAttribute('aria-label')==='选择音频 API供应商'");
    assert.equal(await evaluate("document.querySelector('.ai-audio-launcher').getAttribute('aria-expanded')"),'true');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.ai-provider-popover .provider-service-row span')].map(item=>item.textContent)"),['本地-YuE2','火山-音频生成-1','本地-YuE2-备用']);
    assert.equal(await evaluate("document.querySelector('.ai-provider-popover [aria-checked=true] span').textContent"),'本地-YuE2');
    await click('本地-YuE2-备用',"document.querySelector('.ai-provider-popover')");
    await until("document.querySelector('.ai-mode-badge').textContent==='音频生成 · 本地-YuE2-备用'");
    assert.equal(await evaluate("JSON.parse(localStorage.getItem('ai-director-settings')).activeAudioApiServiceId"),'audio-local-backup');
    assert.equal(await evaluate("JSON.parse(localStorage.getItem('ai-director-settings')).chatAiServiceId"),'test-local-agent');
    assert.equal(await evaluate("Boolean(document.querySelector('.ai-provider-popover'))"),false);
    await doubleClick('.ai-audio-launcher');
    await until("Boolean(document.querySelector('.ai-provider-popover'))");
    assert.equal(await evaluate("document.querySelector('.ai-provider-popover [aria-checked=true] span').textContent"),'本地-YuE2-备用');
    await click('本地-YuE2',"document.querySelector('.ai-provider-popover')");
    await doubleClick('.ai-audio-launcher');
    await until("Boolean(document.querySelector('.ai-provider-popover'))");
    const audioProvidersScreenshot=await call('Page.captureScreenshot');fs.writeFileSync('tmp/audio-provider-menu-preview.png',Buffer.from(audioProvidersScreenshot.data,'base64'));
    await evaluate("document.querySelector('.workspace-main').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))");
    await until("!document.querySelector('.ai-provider-popover')");
    await doubleClick('.ai-audio-launcher');
    await until("Boolean(document.querySelector('.ai-provider-popover'))");
    await click('管理服务商…',"document.querySelector('.ai-provider-popover')");
    await until("Boolean(document.querySelector('.settings-overlay'))");
    assert.equal(await evaluate("document.querySelector('.api-category-tabs button.active').textContent"),'音频 API');
    await click('保存');await until("!document.querySelector('.settings-overlay')");
    assert.equal(await evaluate("Boolean(document.querySelector('.music-generator-backdrop'))"),false);
    assert.equal(await evaluate("document.querySelector('.ai-compose-box textarea').value"),'');
    await input('.ai-compose-box textarea','雨夜，轻柔钢琴');
    await evaluate("document.querySelector('.ai-provider-switch button').click()");
    assert.equal(await evaluate("document.querySelector('.ai-compose-box textarea').value"),'保留这条对话草稿');
    await click('音乐生成');
    assert.equal(await evaluate("document.querySelector('.ai-compose-box textarea').value"),'雨夜，轻柔钢琴');
    assert.equal(await evaluate("(()=>{const settings=document.querySelector('[aria-label=\"设置音乐参数\"]').getBoundingClientRect();const send=document.querySelector('.ai-send').getBoundingClientRect();return settings.right+2<=send.left})()"),true);
    await evaluate("document.querySelector('[aria-label=\"设置音乐参数\"]').click()");
    await until("Boolean(document.querySelector('#music-settings'))");
    assert.equal(await evaluate("document.querySelector('#music-settings header strong').textContent"),'纯音乐');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#music-settings input')].map(input=>input.value)"),['-1','16']);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#music-settings select')].map(input=>input.value)"),['auto','auto']);
    assert.ok(await evaluate("document.querySelector('[aria-label=设置音乐参数]').textContent.includes('纯音乐 · 自动')"));
    await limitMode('时长','manual');await limitMode('长度','manual');
    await input('[aria-label="音乐 随机种子"]','42');
    await input('[aria-label="音乐 时长上限（秒）"]','12');
    await input('[aria-label="音乐 采样步数"]','8');
    await input('[aria-label="音乐 长度上限（tokens）"]','4096');
    const popoverScreenshot=await call('Page.captureScreenshot');fs.writeFileSync('tmp/bgm-settings-preview.png',Buffer.from(popoverScreenshot.data,'base64'));
    assert.equal(await evaluate("(()=>{const p=document.querySelector('#music-settings').getBoundingClientRect();return p.left>=0&&p.right<=innerWidth&&p.top>=0&&p.bottom<document.querySelector('[aria-label=\"设置音乐参数\"]').getBoundingClientRect().top})()"),true);
    await evaluate("document.querySelector('.workspace-main')?.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))");
    await until("!document.querySelector('#music-settings')");
    await evaluate("document.querySelector('[aria-label=\"设置音乐参数\"]').click()");
    await until("Boolean(document.querySelector('#music-settings'))");
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#music-settings input')].map(input=>input.value)"),['42','12','8','4096']);
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await until("!document.querySelector('#music-settings')");
    await evaluate("document.querySelector('.ai-send').click()");await until('window.fixtureMusicSubmits===1');
    assert.deepEqual(await evaluate("fixtureCalls.find(call=>call.command==='submit_local_music').args.input"),{baseUrl:'http://127.0.0.1:7861',mode:'instrumental',lyrics:'',audioPath:null,style:'雨夜，轻柔钢琴',seed:42,maxDuration:12,steps:8,maxAbcTokens:4096});
    assert.equal(await evaluate("Boolean(localStorage.getItem('ai-director-music-job:project'))"),true);
    await until("document.querySelector('.ai-send').getAttribute('aria-label')==='停止音乐生成'");
    // Switching modes keeps the existing task alive; it still saves and displays its result.
    await evaluate("document.querySelector('.ai-provider-switch button').click()");
    await evaluate("window.fixtureMusicStatus='complete'");
    await until("fixtureContent.mediaLibrary.assets.some(asset=>asset.kind==='audio'&&asset.source.includes('YuE2'))");
    await until("!localStorage.getItem('ai-director-music-job:project')");
    await until("Boolean(document.querySelector('.music-result audio'))");
    assert.equal(await evaluate("fixtureContent.aiChat.messages.some(message=>message.generatedAudio?.path==='D:/fixture/music.flac')"),true);
    await click('音乐生成');
    await until("document.querySelector('.ai-send').getAttribute('aria-label')==='生成音乐'");
    // A local save failure preserves the draft and never submits a GPU task.
    await input('.ai-compose-box textarea','保存失败后仍保留的提示词');
    await evaluate("window.fixtureFailSave=true;document.querySelector('.ai-send').click()");
    await until("document.querySelector('.music-chat-progress')?.innerText.includes('fixture disk full')");
    assert.equal(await evaluate('fixtureMusicSubmits'),1);
    assert.equal(await evaluate("document.querySelector('.ai-compose-box textarea').value"),'保存失败后仍保留的提示词');
    await evaluate('window.fixtureFailSave=false');
    // A failed query retains the ID; retry only queries the existing task.
    await input('.ai-compose-box textarea','紧张的弦乐');
    await evaluate("window.fixtureQueryFail=true;document.querySelector('.ai-send').click()");
    await until("document.body.innerText.includes('恢复查询 / 保存')");
    assert.equal(await evaluate('fixtureMusicSubmits'),2);
    await evaluate('window.fixtureQueryFail=false');await click('恢复查询 / 保存');
    await until("document.querySelector('.music-chat-progress').innerText.includes('已加入统一队列')");
    await evaluate("document.querySelector('.ai-send').click()");
    await until("!localStorage.getItem('ai-director-music-job:project')");
    assert.equal(await evaluate('fixtureMusicSubmits'),2);
    await until("document.querySelector('.ai-send').getAttribute('aria-label')==='生成音乐'");
    // Leave and reopen the project: restore parameters and resume without re-submitting.
    await input('.ai-compose-box textarea','恢弘的管弦乐');
    await evaluate("document.querySelector('.ai-send').click()");await until('fixtureMusicSubmits===3');
    await until("Boolean(localStorage.getItem('ai-director-music-job:project'))");
    await click('返回项目');
    await until("Boolean(document.querySelector('.project-card'))");
    await evaluate("window.fixtureMusicStatus='complete';document.querySelector('.project-card').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    await until("fixtureContent.mediaLibrary.assets.filter(asset=>asset.kind==='audio').length===2");
    await until("document.querySelectorAll('.music-result audio').length===2");
    assert.equal(await evaluate('fixtureMusicSubmits'),3);
    await click('音乐生成');
    await evaluate("document.querySelector('[aria-label=\"设置音乐参数\"]').click()");
    await until("Boolean(document.querySelector('#music-settings'))");
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#music-settings input')].map(input=>input.value)"),['42','12','8','4096']);
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    // Persisted output survives another reopen; recovery does not duplicate it.
    await click('返回项目');await until("Boolean(document.querySelector('.project-card'))");
    await evaluate("document.querySelector('.project-card').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    await until("document.querySelectorAll('.music-result audio').length===2");
    assert.equal(await evaluate('fixtureMusicSubmits'),3);
    const resultScreenshot=await call('Page.captureScreenshot');fs.writeFileSync('tmp/bgm-result-preview.png',Buffer.from(resultScreenshot.data,'base64'));
    assert.ok(await evaluate("fixtureLogs.some(log=>log.command==='submit_local_music'&&log.status==='success')"));
    // Song/cover modes keep separate drafts and require their real inputs.
    await click('音乐生成');
    await evaluate("document.querySelector('[aria-label=\"设置音乐参数\"]').click()");
    await until("Boolean(document.querySelector('#music-settings'))");
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.music-mode-tabs button')].map(item=>item.textContent)"),['歌曲创作','纯音乐','歌曲翻唱']);
    await click('歌曲创作',"document.querySelector('#music-settings')");
    await assertToolbarStable(fixedToolbar);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#music-settings input')].map(item=>item.value)"),['-1','32']);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#music-settings select')].map(item=>item.value)"),['auto','auto']);
    // Auto/manual controls are independent and remember the last manual values.
    await limitMode('时长','manual');await input('[aria-label="音乐 时长上限（秒）"]','240');
    await limitMode('长度','manual');await input('[aria-label="音乐 长度上限（tokens）"]','12288');
    await limitMode('时长','auto');await limitMode('长度','auto');
    await limitMode('时长','manual');await limitMode('长度','manual');
    assert.equal(await evaluate("document.querySelector('[aria-label=\"音乐 时长上限（秒）\"]').value"),'240');
    assert.equal(await evaluate("document.querySelector('[aria-label=\"音乐 长度上限（tokens）\"]').value"),'12288');
    await limitMode('时长','auto');await limitMode('长度','auto');
    assert.ok(await evaluate("document.querySelector('[aria-label=设置音乐参数]').title.includes('时长自动 · 长度自动')"));
    for(const theme of ['dark','light']) {
      await evaluate(`document.documentElement.dataset.theme='${theme}'`);
      await assertMusicPopoverPlaced();
      const shot=await call('Page.captureScreenshot');fs.writeFileSync(`tmp/music-auto-settings-${theme}.png`,Buffer.from(shot.data,'base64'));
    }
    await evaluate("document.documentElement.dataset.theme='dark'");
    await input('[aria-label=音乐风格]','温暖流行，女声');
    assert.equal(await evaluate("document.querySelectorAll('#music-settings textarea').length"),0);
    await evaluate("document.querySelector('.ai-send').click()");
    await until("document.querySelector('.music-chat-progress').innerText.includes('填写歌词')");
    assert.equal(await evaluate('fixtureMusicSubmits'),3);
    await input('[aria-label=音乐歌词]','[Verse]\n微风吹过山岗\n[Chorus]\n歌声随风飘扬');
    await click('歌曲翻唱',"document.querySelector('#music-settings')");
    await assertToolbarStable(fixedToolbar);
    assert.equal(await evaluate("document.querySelector('.ai-attachment-tool').disabled"),false);
    assert.equal(await evaluate("document.querySelector('[aria-label=音乐歌词]').value"),'');
    assert.equal(await evaluate("Boolean(document.querySelector('.music-source-attachment'))"),false);
    await input('[aria-label=音乐歌词]','[Verse]\n翻唱原曲歌词');
    await input('[aria-label=音乐风格]','原声吉他改编');
    await click('纯音乐',"document.querySelector('#music-settings')");
    assert.equal(await evaluate("Boolean(document.querySelector('[aria-label=音乐歌词]'))"),false);
    assert.equal(await evaluate("Boolean(document.querySelector('[aria-label=音乐风格]'))"),false);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#music-settings input')].map(item=>item.value)"),['42','12','8','4096']);
    await click('歌曲创作',"document.querySelector('#music-settings')");
    await assertToolbarStable(fixedToolbar);
    assert.equal(await evaluate("document.querySelector('[aria-label=音乐风格]').value"),'温暖流行，女声');
    assert.ok(await evaluate("document.querySelector('[aria-label=音乐歌词]').value.includes('微风')"));
    await until("(()=>{const p=document.querySelector('#music-settings').getBoundingClientRect();const send=document.querySelector('.ai-send').getBoundingClientRect();return p.top>=0&&p.bottom<=innerHeight&&send.bottom<=innerHeight})()");
    const songScreenshot=await call('Page.captureScreenshot');fs.writeFileSync('tmp/music-song-settings-preview.png',Buffer.from(songScreenshot.data,'base64'));
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await evaluate("document.querySelector('[aria-label=音乐歌词]').focus();document.querySelector('[aria-label=音乐歌词]').setSelectionRange(0,0)");
    await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
    await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    assert.ok(await evaluate("document.querySelector('[aria-label=音乐歌词]').value.startsWith('\\n[Verse]')"));
    assert.equal(await evaluate('fixtureMusicSubmits'),3,'Enter must insert a lyric newline');
    await evaluate("document.querySelector('[aria-label=音乐歌词]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,isComposing:true,bubbles:true}))");
    assert.equal(await evaluate('fixtureMusicSubmits'),3,'IME confirmation must not submit');
    const songComposerScreenshot=await call('Page.captureScreenshot');fs.writeFileSync('tmp/music-song-composer-preview.png',Buffer.from(songComposerScreenshot.data,'base64'));
    await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,modifiers:2});
    await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,modifiers:2});
    await until('fixtureMusicSubmits===4');
    await until("Boolean(localStorage.getItem('ai-director-music-job:project'))");
    assert.deepEqual(await evaluate("JSON.parse(localStorage.getItem('ai-director-music-job:project')).draft"),{mode:'song',prompt:'温暖流行，女声',lyrics:'[Verse]\n微风吹过山岗\n[Chorus]\n歌声随风飘扬',audioPath:''});
    assert.equal(await evaluate("document.querySelector('[aria-label=音乐歌词]').value"),'');
    assert.equal(await evaluate("document.querySelector('[aria-label=音乐风格]').value"),'温暖流行，女声');
    assert.deepEqual(await evaluate("fixtureCalls.filter(call=>call.command==='submit_local_music').at(-1).args.input"),{baseUrl:'http://127.0.0.1:7861',mode:'song',style:'温暖流行，女声',lyrics:'[Verse]\n微风吹过山岗\n[Chorus]\n歌声随风飘扬',audioPath:null,seed:-1,maxDuration:600,steps:32,maxAbcTokens:20000});
    await evaluate("window.fixtureMusicStatus='complete'");
    await until("fixtureContent.mediaLibrary.assets.some(asset=>asset.source==='本地-YuE2 · 歌曲创作')");
    await until("!localStorage.getItem('ai-director-music-job:project')");
    // Editing a music message restores its mode and lyrics rather than submitting the transcript.
    await evaluate("[...document.querySelectorAll('.ai-message.user')].find(item=>item.innerText.includes('微风')).querySelector('button').click()");
    await until("document.querySelector('.ai-compose-box textarea').value.includes('微风')");
    assert.equal(await evaluate("document.querySelector('[aria-label=音乐风格]').value"),'温暖流行，女声');
    await evaluate("document.querySelector('[aria-label=\"设置音乐参数\"]').click()");
    await until("Boolean(document.querySelector('#music-settings'))");
    assert.ok(await evaluate("document.querySelector('[aria-label=音乐歌词]').value.includes('微风')"));
    await click('歌曲翻唱',"document.querySelector('#music-settings')");
    await assertToolbarStable(fixedToolbar);
    assert.equal(await evaluate("document.querySelector('.ai-attachment-tool').disabled"),false);
    assert.equal(await evaluate("document.querySelector('[aria-label=音乐风格]').value"),'原声吉他改编');
    assert.equal(await evaluate("document.querySelector('[aria-label=音乐歌词]').value"),'[Verse]\n翻唱原曲歌词');
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await evaluate("document.querySelector('.ai-send').click()");
    await until("document.querySelector('.music-chat-progress').innerText.includes('翻唱原音频')");
    assert.equal(await evaluate('fixtureMusicSubmits'),4);
    await evaluate("window.fixtureFiles='D:/fixture/original.mp3'");await evaluate("document.querySelector('[aria-label=选择翻唱原音频]').click()");
    await until("document.querySelector('[aria-label=试听翻唱原音频]')?.disabled===false");
    assert.ok(await evaluate("document.querySelector('.music-source-attachment').innerText.includes('original.mp3')"));
    await call('Runtime.evaluate',{expression:"document.querySelector('[aria-label=试听翻唱原音频]').click()",userGesture:true});
    await until("Boolean(document.querySelector('[aria-label=暂停试听翻唱原音频]'))");
    await evaluate("document.querySelector('[aria-label=暂停试听翻唱原音频]').click()");
    await until("document.querySelector('.music-source-attachment audio').paused");
    assert.equal(await evaluate("document.querySelector('.music-source-attachment').innerText.includes('无法试听')"),false);
    await call('Runtime.evaluate',{expression:"window.fixtureOldPlayer=document.querySelector('.music-source-attachment audio');document.querySelector('[aria-label=试听翻唱原音频]').click()",userGesture:true});
    await until("!fixtureOldPlayer.paused");
    await evaluate("window.fixtureFiles='D:/fixture/replaced.wav'");await evaluate("document.querySelector('[aria-label=选择翻唱原音频]').click()");
    await until("document.querySelector('.music-source-attachment').innerText.includes('replaced.wav')");
    assert.equal(await evaluate("fixtureOldPlayer.paused"),true,'replacing a source stops its audition');
    await evaluate("document.querySelector('[aria-label=移除翻唱原音频]').click()");
    await until("!document.querySelector('[aria-label=试听翻唱原音频]')");
    await evaluate("window.fixtureSourceFail=true");await evaluate("document.querySelector('[aria-label=选择翻唱原音频]').click()");
    await until("document.querySelector('.music-chat-progress').innerText.includes('invalid audio')");
    assert.equal(await evaluate("Boolean(document.querySelector('[aria-label=试听翻唱原音频]'))"),false);
    await evaluate("window.fixtureSourceFail=false");await evaluate("document.querySelector('[aria-label=选择翻唱原音频]').click()");
    await until("document.querySelector('[aria-label=试听翻唱原音频]')?.disabled===false");
    assert.equal(await evaluate("(()=>{const settings=document.querySelector('[aria-label=\"设置音乐参数\"]').getBoundingClientRect();return settings.right+2<=document.querySelector('.ai-send').getBoundingClientRect().left})()"),true);
    await evaluate("document.querySelector('[aria-label=\"设置音乐参数\"]').click()");
    await until("Boolean(document.querySelector('#music-settings'))");
    await until("(()=>{const p=document.querySelector('#music-settings').getBoundingClientRect();const send=document.querySelector('.ai-send').getBoundingClientRect();return p.top>=0&&p.bottom<=innerHeight&&send.bottom<=innerHeight})()");
    await assertMusicPopoverPlaced();
    const coverScreenshot=await call('Page.captureScreenshot');fs.writeFileSync('tmp/music-cover-settings-preview.png',Buffer.from(coverScreenshot.data,'base64'));
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await assertToolbarStable(fixedToolbar);
    await until("(()=>{const card=document.querySelector('.music-source-attachment').getBoundingClientRect();const style=document.querySelector('[aria-label=音乐风格]').getBoundingClientRect();const lyrics=document.querySelector('[aria-label=音乐歌词]').getBoundingClientRect();return card.height<=60&&card.bottom<style.top&&style.bottom<lyrics.top&&document.querySelector('.ai-send').getBoundingClientRect().bottom<=innerHeight})()");
    const coverComposerScreenshot=await call('Page.captureScreenshot');fs.writeFileSync('tmp/music-cover-composer-preview.png',Buffer.from(coverComposerScreenshot.data,'base64'));
    await evaluate("document.querySelector('.ai-send').click()");await until('fixtureMusicSubmits===5');
    assert.deepEqual(await evaluate("fixtureCalls.filter(call=>call.command==='submit_local_music').at(-1).args.input"),{baseUrl:'http://127.0.0.1:7861',mode:'cover',style:'原声吉他改编',lyrics:'[Verse]\n翻唱原曲歌词',audioPath:'D:/fixture/replaced.wav',seed:-1,maxDuration:3,steps:32,maxAbcTokens:20000});
    await until("Boolean(localStorage.getItem('ai-director-music-job:project'))");
    assert.equal(await evaluate("JSON.parse(localStorage.getItem('ai-director-music-job:project')).mode"),'cover');
    assert.deepEqual(await evaluate("JSON.parse(localStorage.getItem('ai-director-music-job:project')).draft"),{mode:'cover',prompt:'原声吉他改编',lyrics:'[Verse]\n翻唱原曲歌词',audioPath:'D:/fixture/replaced.wav'});
    await click('返回项目');await until("Boolean(document.querySelector('.project-card'))");
    await evaluate("window.fixtureMusicStatus='complete';document.querySelector('.project-card').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    await until("fixtureContent.mediaLibrary.assets.some(asset=>asset.source==='本地-YuE2 · 歌曲翻唱')");
    await until("!localStorage.getItem('ai-director-music-job:project')");
    await until("document.querySelectorAll('.music-result audio').length===4");
    assert.equal(await evaluate('fixtureMusicSubmits'),5);
    await click('音乐生成');
    await until("document.querySelector('[aria-label=试听翻唱原音频]')?.disabled===false");
    await evaluate("document.querySelector('[aria-label=\"设置音乐参数\"]').click()");
    await until("Boolean(document.querySelector('#music-settings'))");
    assert.equal(await evaluate("document.querySelector('[aria-label=音乐歌词]').value"),'');
    assert.equal(await evaluate("document.querySelector('[aria-label=音乐风格]').value"),'原声吉他改编');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#music-settings select')].map(item=>item.value)"),['auto','auto']);
    assert.ok(await evaluate("document.querySelector('#music-settings').innerText.includes('参考原音频 3 秒')"));
    await click('歌曲创作',"document.querySelector('#music-settings')");
    await assertToolbarStable(fixedToolbar);
    assert.ok(await evaluate("document.querySelector('[aria-label=音乐歌词]').value.includes('微风')"));
    assert.equal(await evaluate("document.querySelector('[aria-label=音乐风格]').value"),'温暖流行，女声');
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    // Music writing uses the selected language provider, previews safely, and never starts audio generation.
    const musicSubmitsBeforeWriting=await evaluate('fixtureMusicSubmits');
    await click('AI 润色');
    await until("document.querySelector('.music-writing-dialog')?.innerText.includes('测试本地语言')");
    await input('[aria-label=\"音乐 AI 创作要求\"]','保留女声，增加弦乐层次');
    await click('生成预览',"document.querySelector('.music-writing-dialog')");
    await until('Boolean(window.fixtureWritingInput)');
    assert.equal(await evaluate('fixtureWritingInput.config.localUnified'),true);
    assert.equal(await evaluate('fixtureWritingInput.config.maxTokens'),8192);
    assert.ok(await evaluate("fixtureWritingInput.messages[1].content.includes('温暖流行，女声')&&fixtureWritingInput.messages[1].content.includes('微风')"));
    assert.equal(await evaluate("document.querySelector('[aria-label=音乐风格]').value"),'温暖流行，女声');
    await evaluate("fixtureWritingResolve('温暖流行，温柔女声，钢琴与弦乐，舒缓节奏，副歌渐进铺陈')");
    await until("document.querySelector('[aria-label=\"音乐 AI 结果预览\"]').value.includes('副歌')");
    assert.equal(await evaluate("document.querySelector('[aria-label=音乐风格]').value"),'温暖流行，女声','preview must not overwrite the draft');
    for(const theme of ['dark','light']) {
      await evaluate(`document.documentElement.dataset.theme='${theme}'`);
      const shot=await call('Page.captureScreenshot');fs.writeFileSync(`tmp/music-writing-${theme}-preview.png`,Buffer.from(shot.data,'base64'));
      assert.equal(await evaluate("(()=>{const d=document.querySelector('.music-writing-dialog');const r=d.getBoundingClientRect();return r.top>=16&&r.bottom<=innerHeight-16&&r.left>=16&&r.right<=innerWidth-16&&d.scrollWidth<=d.clientWidth+1})()"),true);
    }
    await evaluate("document.documentElement.dataset.theme='dark'");
    await click('采用',"document.querySelector('.music-writing-dialog')");
    await until("!document.querySelector('.music-writing-dialog')");
    assert.ok(await evaluate("document.querySelector('[aria-label=音乐风格]').value.includes('副歌')"));
    await click('AI 写词');
    await input('[aria-label=\"音乐 AI 创作要求\"]','保留少年成长的主题');
    await click('生成预览',"document.querySelector('.music-writing-dialog')");
    const lyricsInstruction=await evaluate('fixtureWritingInput.messages[0].content');
    assert.ok(lyricsInstruction.includes('润色并补全缺失段落'));
    assert.ok(lyricsInstruction.includes('[Intro] 和 [Interlude] 后面不要写歌词'));
    assert.ok(lyricsInstruction.includes('副歌即使重复也必须逐行写全'));
    assert.ok(lyricsInstruction.includes('主歌与副歌优先编号'));
    assert.ok(lyricsInstruction.includes('[Outro] 也只输出标签'));
    const requestedStructure=lyricsInstruction.split('默认标签顺序（此处只列骨架，实际输出须在演唱段落填入完整歌词）：')[1].split('【歌词内容】')[0].trim();
    assert.deepEqual(requestedStructure.split('\n'),['[Intro]','[Verse 1]','[Pre-Chorus]','[Chorus 1]','[Verse 2]','[Pre-Chorus]','[Chorus 2]','[Bridge]','[Chorus 3]','[Outro]']);
    await evaluate(`fixtureWritingResolve(${JSON.stringify('[Verse]\n新的歌词\n[Chorus]\n希望在前方')})`);
    await until("document.querySelector('[aria-label=\"音乐 AI 结果预览\"]').value.includes('希望')");
    assert.ok(await evaluate("document.querySelector('[aria-label=音乐歌词]').value.includes('微风')"));
    await click('取消',"document.querySelector('.music-writing-dialog')");
    await click('AI 写词');
    await click('生成预览',"document.querySelector('.music-writing-dialog')");
    await click('停止生成',"document.querySelector('.music-writing-dialog')");
    await until("document.querySelector('.music-writing-dialog').innerText.includes('已停止生成')");
    assert.equal(await evaluate("document.querySelector('[aria-label=\"音乐 AI 结果预览\"]').value"),'');
    assert.ok(await evaluate("fixtureCalls.some(c=>c.command==='stop_local_chat'&&c.args.requestId===fixtureWritingInput.requestId)"));
    await click('生成预览',"document.querySelector('.music-writing-dialog')");
    await evaluate("fixtureWritingReject('fixture writing offline')");
    await until("document.querySelector('.music-writing-dialog').innerText.includes('fixture writing offline')");
    await click('生成预览',"document.querySelector('.music-writing-dialog')");
    await evaluate(`fixtureWritingResolve(${JSON.stringify('[Verse]\n新的歌词\n[Chorus]\n希望在前方')})`);
    await until("document.querySelector('[aria-label=\"音乐 AI 结果预览\"]').value.includes('希望')");
    await click('采用',"document.querySelector('.music-writing-dialog')");
    assert.ok(await evaluate("document.querySelector('[aria-label=音乐歌词]').value.includes('希望')"));
    // Empty label scaffolds must request a complete song, rather than polish placeholders.
    await input('[aria-label=音乐歌词]','[Verse]\n[Chorus]');
    await click('AI 写词');
    await click('生成预览',"document.querySelector('.music-writing-dialog')");
    await until("fixtureWritingInput.messages[0].content.includes('没有实际歌词（只有标签也视为空）')");
    assert.ok(await evaluate("fixtureWritingInput.messages[1].content.includes('按 YuE2 标准结构创作或补全整首歌曲')"));
    await click('取消',"document.querySelector('.music-writing-dialog')");
    await evaluate("document.querySelector('[aria-label=设置音乐参数]').click()");
    await click('歌曲翻唱',"document.querySelector('#music-settings')");
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await input('[aria-label=音乐歌词]','[Verse 1]\n保留原曲歌词\n[Chorus 1]\n保留原曲副歌');
    await click('AI 写词');
    await click('生成预览',"document.querySelector('.music-writing-dialog')");
    await until("fixtureWritingInput.messages[0].content.includes('不要为了套用标准模板擅自补段')");
    assert.ok(await evaluate("fixtureWritingInput.messages[1].content.includes('保留原曲结构与行数')"));
    await click('取消',"document.querySelector('.music-writing-dialog')");
    await click('AI 润色');
    await click('生成预览',"document.querySelector('.music-writing-dialog')");
    await evaluate("document.querySelector('[aria-label=设置音乐参数]').click()");
    await click('纯音乐',"document.querySelector('#music-settings')");
    await until("!document.querySelector('.music-writing-dialog')");
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    assert.equal(await evaluate("[...document.querySelectorAll('.music-writing-action')].map(e=>e.textContent).join(',')"),'AI 润色');
    await click('AI 润色');
    await input('[aria-label="音乐 AI 创作要求"]','无人声，安静的钢琴');
    await click('生成预览',"document.querySelector('.music-writing-dialog')");
    await until("fixtureWritingInput.messages[0].content.includes('无人声')");
    await evaluate("fixtureWritingResolve('无人声，舒缓钢琴独奏')");
    await until("document.querySelector('[aria-label=\"音乐 AI 结果预览\"]').value.includes('独奏')");
    await click('取消',"document.querySelector('.music-writing-dialog')");
    // The language selection remains independent from the active audio provider.
    await doubleClick('.ai-provider-switch button:first-child');
    await until("Boolean(document.querySelector('.ai-provider-popover'))");
    await evaluate("[...document.querySelectorAll('.ai-provider-popover .provider-service-row')].find(row=>row.querySelector('span')?.textContent==='写作备用 Agent').click()");
    await evaluate("document.querySelector('.ai-audio-launcher').click()");
    await click('AI 润色');
    await until("document.querySelector('.music-writing-dialog').innerText.includes('写作备用 Agent')");
    await input('[aria-label="音乐 AI 创作要求"]','钢琴与弦乐');
    await click('生成预览',"document.querySelector('.music-writing-dialog')");
    await until("fixtureWritingInput.config.model==='writing-model'");
    assert.equal(await evaluate('fixtureWritingInput.config.localUnified'),false);
    assert.equal(await evaluate("Object.hasOwn(fixtureWritingInput.config,'maxTokens')"),false);
    await evaluate("fixtureWritingResolve('钢琴与弦乐的纯音乐')");
    await until("document.querySelector('[aria-label=\"音乐 AI 结果预览\"]').value.includes('弦乐')");
    await click('取消',"document.querySelector('.music-writing-dialog')");
    await doubleClick('.ai-provider-switch button:first-child');
    await until("Boolean(document.querySelector('.ai-provider-popover'))");
    await evaluate("[...document.querySelectorAll('.ai-provider-popover .provider-service-row')].find(row=>row.querySelector('span')?.textContent==='DeepSeek').click()");
    await evaluate("document.querySelector('.ai-audio-launcher').click()");
    await click('AI 润色');
    assert.equal(await evaluate("[...document.querySelectorAll('.music-writing-dialog button')].find(b=>b.textContent==='生成预览').disabled"),true);
    assert.ok(await evaluate("document.querySelector('.music-writing-dialog').innerText.includes('配置 Agent API')"));
    await click('取消',"document.querySelector('.music-writing-dialog')");
    assert.equal(await evaluate('fixtureMusicSubmits'),musicSubmitsBeforeWriting);
    assert.ok(await evaluate("fixtureLogs.some(log=>log.command==='chat_music_assistant'&&log.status==='success')"));
    await click('素材库',"document.querySelector('.workspace-workflow')");
    await until("Boolean(document.querySelector('.media-category-tabs'))");await click('音频',"document.querySelector('.media-category-tabs')");
    await until("Boolean(document.querySelector('.media-audio-player audio'))");
    // Records retain the actual submission after clearing and editing the composer.
    const songDraft={mode:'song',prompt:'温暖流行，女声',lyrics:'[Verse]\n微风吹过山岗\n[Chorus]\n歌声随风飘扬',audioPath:''};
    assert.deepEqual(await evaluate("fixtureContent.mediaLibrary.assets.find(a=>a.source==='本地-YuE2 · 歌曲创作').musicDraft"),songDraft);
    assert.deepEqual(await evaluate("fixtureContent.mediaLibrary.assets.find(a=>a.source==='本地-YuE2 · 歌曲翻唱').musicDraft"),{mode:'cover',prompt:'原声吉他改编',lyrics:'[Verse]\n翻唱原曲歌词',audioPath:'D:/fixture/replaced.wav'});
    async function selectMusicAsset(mode) {
      await evaluate(`(()=>{const asset=fixtureContent.mediaLibrary.assets.find(a=>a.musicDraft?.mode===${JSON.stringify(mode)});[...document.querySelectorAll('.media-library-card')].find(card=>card.querySelector('strong')?.textContent===asset.name).click()})()`);
      await until(`document.querySelector('.media-inspector-name')?.innerText.includes(${JSON.stringify(mode==='song'?'歌曲创作':mode==='cover'?'歌曲翻唱':'纯音乐')})`);
    }
    await selectMusicAsset('song');
    assert.equal(await evaluate("document.querySelector('.music-record-lyrics p').textContent"),songDraft.lyrics);
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.music-record-lyrics p')).whiteSpace"),'pre-wrap');
    await evaluate("document.querySelector('[aria-label=复制歌词]').click()");
    await until(`fixtureCopied===${JSON.stringify(songDraft.lyrics)}`);
    await evaluate("document.querySelector('[aria-label=复制音乐风格]').click()");
    await until(`fixtureCopied===${JSON.stringify(songDraft.prompt)}`);
    await evaluate("document.querySelector('.music-record-lyrics summary').click()");
    assert.equal(await evaluate("document.querySelector('.music-record-lyrics').open"),false);
    await evaluate("document.querySelector('.music-record-lyrics summary').click()");
    assert.equal(await evaluate("document.querySelector('.music-record-lyrics').open"),true);
    for(const theme of ['dark','light']) {
      await evaluate(`document.documentElement.dataset.theme='${theme}'`);
      assert.equal(await evaluate("(()=>{const r=document.querySelector('.music-creation-record');const p=r.parentElement;return r.scrollWidth<=r.clientWidth+1&&r.getBoundingClientRect().right<=p.getBoundingClientRect().right})()"),true);
      const shot=await call('Page.captureScreenshot');fs.writeFileSync(`tmp/music-creation-record-${theme}.png`,Buffer.from(shot.data,'base64'));
    }
    await evaluate("document.documentElement.dataset.theme='dark'");
    await selectMusicAsset('cover');
    assert.ok(await evaluate("document.querySelector('.music-creation-record').textContent.includes('原音频')&&document.querySelector('.music-creation-record').textContent.includes('replaced.wav')"));
    await selectMusicAsset('instrumental');
    assert.equal(await evaluate("Boolean(document.querySelector('.music-record-lyrics'))"),false);
    // Simulate a legacy song whose only lyrics live in an archived conversation.
    await click('返回项目');await until("Boolean(document.querySelector('.project-card'))");
    await evaluate(`(()=>{const song=fixtureContent.mediaLibrary.assets.find(a=>a.musicDraft?.mode==='song');delete song.musicDraft;const messages=fixtureContent.aiChat.messages;const output=messages.find(m=>m.generatedAudio?.id===song.id);delete output.generatedAudio.draft;const requestId=output.musicRequestId;const archived=messages.filter(m=>m.musicRequestId===requestId);fixtureContent.aiChat.messages=messages.filter(m=>m.musicRequestId!==requestId);fixtureContent.aiChat.chatHistory=[...(fixtureContent.aiChat.chatHistory??[]),{id:'archived-song',title:'历史歌曲',messages:archived}];})()`);
    await evaluate("document.querySelector('.project-card').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    await until("fixtureContent.mediaLibrary.assets.find(a=>a.source==='本地-YuE2 · 歌曲创作').musicDraft?.lyrics.includes('微风')");
    assert.deepEqual(await evaluate("fixtureContent.mediaLibrary.assets.find(a=>a.source==='本地-YuE2 · 歌曲创作').musicDraft"),songDraft);
    // The persisted asset record survives deletion of the corresponding conversation.
    await click('返回项目');await until("Boolean(document.querySelector('.project-card'))");
    await evaluate("fixtureContent.aiChat.chatHistory=fixtureContent.aiChat.chatHistory.filter(chat=>chat.id!=='archived-song');document.querySelector('.project-card').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    await click('素材库',"document.querySelector('.workspace-workflow')");
    await until("Boolean(document.querySelector('.media-category-tabs'))");await click('音频',"document.querySelector('.media-category-tabs')");
    await selectMusicAsset('song');
    assert.equal(await evaluate("document.querySelector('.music-record-lyrics p').textContent"),songDraft.lyrics);
  } finally { socket.close();await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`); }
});
