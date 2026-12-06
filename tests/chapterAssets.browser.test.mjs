import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';

const port = process.env.AIDY_TEST_CDP_PORT;
test('asset extraction uses chapter text for visuals and storyboard segments for dialogue', { skip: !port }, async () => {
  const bundle = await build({ entryPoints: ['src/main.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' }, plugins: [{ name: 'asset-fixture', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\// }, args => ({ path: args.path, namespace: 'native-fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'native-fixture' }, () => ({ contents: `export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const convertFileSrc=path=>path;export const listen=async()=>()=>{};export const getCurrentWindow=()=>({onCloseRequested:async()=>()=>{}});export const open=async()=>null;export const save=async()=>null;` }));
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
    const response = await result;
    if (response.error) throw Error(JSON.stringify(response.error));
    return response.result;
  }
  async function evaluate(expression) {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception.description);
    return result.result.value;
  }
  async function until(expression) {
    for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await new Promise(resolve => setTimeout(resolve, 50)); }
    throw Error(`Missing ${expression}\n${await evaluate('JSON.stringify(fixtureAlerts)')}\n${await evaluate('document.body.innerText.slice(-2000)')}`);
  }
  async function click(label, scope = 'document') {
    await evaluate(`(()=>{const button=[...${scope}.querySelectorAll('button')].find(item=>item.textContent.trim()===${JSON.stringify(label)});if(!button||button.disabled)throw Error('Button unavailable');button.click()})()`);
  }
  async function enterAssets() {
    await evaluate("document.querySelector('.project-card').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    await until("Boolean(document.querySelector('.workspace-workflow'))");
    await click('AI生成', "document.querySelector('.workspace-workflow')");
    await click('资产与分镜', "document.querySelector('.workspace-main')");
    await until("Boolean(document.querySelector('.visual-asset-extraction-trigger'))");
  }
  async function leaveAssets() {
    await evaluate("document.querySelector('.workspace-back-button').click()");
    await until("!document.querySelector('.workspace-shell')");
  }
  async function confirmCandidates() {
    await until("Boolean(document.querySelector('.asset-candidate-dialog'))");
    await evaluate("document.querySelector('.asset-candidate-dialog .primary-button').click()");
    await until("!document.querySelector('.asset-candidate-dialog')");
  }
  try {
    await evaluate(`
      document.body.innerHTML='<div id="root"></div>';
      const storage=new Map();Object.defineProperty(window,'localStorage',{value:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)}});
      localStorage.setItem('ai-director-settings',JSON.stringify({autoSave:false,activeAiServiceId:'deepseek',aiServices:[{id:'deepseek',name:'Fixture API',baseUrl:'https://fixture.invalid/v1',model:'fixture',apiKey:'fixture'}],activePromptTemplateIds:{'visual-assets':'custom-assets'},promptTemplates:[{id:'custom-assets',scopeId:'visual-assets',name:'自定义提取',content:'仅从用户给出的单章脚本内容中提取{{资产类型}}。正面特写加三视图，白色背景。返回 JSON 数组。',enabled:true}]}));
      window.__TAURI_INTERNALS__={};window.fixtureRequests=[];window.fixtureAlerts=[];window.alert=message=>fixtureAlerts.push(message);window.confirm=()=>true;
      let sequence=0;crypto.randomUUID=()=> 'asset-fixture-'+(++sequence);
      window.fixtureContent={outline:[{id:'chapter',title:'本章',description:'',script:'陆青禾在药圃拿起陶壶。',content:'青禾穿青衣，祖传玉坠挂在胸前，陶壶有裂纹，药圃四周有竹篱笆。',visualPrompt:'【段落01｜0–2s｜总时长2s｜药圃·白日】陆青禾（轻声女声）：壶放这里。\\n【段落02｜2–4s｜总时长2s｜药圃·白日】陆青禾（轻声女声）：小心裂纹。'},{id:'other',title:'别章',description:'',script:'其他章节脚本不该发送',content:'其他章节正文不该发送'}],mediaLibrary:{visualAssets:[{id:'existing',name:'陆青禾',nickname:'青禾',category:'character',description:'已有描述不覆盖'}]}};
      window.fixtureInvoke=async(command,args)=>{
        if(command==='load_projects')return [{id:'project',name:'资产提取测试',ratio:'16:9',resolution:'1920 × 1080',createdAt:'2026-10-12',updatedAt:'2026-10-12',path:'fixture-only',state:'制作中',format:'',duration:'',color:'blue'}];
        if(command==='load_api_keys')return {deepseek:'fixture'};
        if(command==='load_ai_request_logs')return [];
        if(command==='save_ai_request_log'||command==='save_api_keys')return;
        if(command==='get_default_projects_directory'||command==='get_default_edit_preview_cache_directory')return 'fixture-only';
        if(command==='validate_edit_preview_cache_directory')return args.directory;
        if(command==='load_project_content')return structuredClone(fixtureContent);
        if(command==='save_project_content'){fixtureContent=structuredClone(args.content);return;}
        if(command==='run_logged_ai_generation' && args.command==='chat_with_model') return window.fixtureInvoke('chat_with_model',{input:args.input});
        if(command==='chat_with_model'){
          fixtureRequests.push(structuredClone(args.input));
          const system=args.input.messages[0].content;
          if(system.includes('【本次全正文提取与返回格式')) return JSON.stringify({characters:[{name:'沈青梧',nickname:'青梧',description:'完整角色提示词',variants:[{name:'雨夜形态',description:'雨夜完整提示词',chapterIds:['chapter']}],chapterIds:['chapter']}],scenes:[{name:'药圃',description:'场景提示词',variants:[],chapterIds:['chapter']}],props:[{name:'陶壶',description:'道具提示词',variants:[],chapterIds:['chapter']}]});
          if(system.includes('本次只整理一类资产：台词')) {
            if(system.includes('按分镜段落逐段提取')) return JSON.stringify([{name:'段落01',description:'陆青禾（轻声女声）：壶放这里。'},{name:'段落02',description:'陆青禾（轻声女声）：小心裂纹。'}]);
            return JSON.stringify([{name:'台词',description:'陆青禾（轻声女声）：脚本兜底台词。'}]);
          }
          return JSON.stringify([{name:'新增资产'+fixtureRequests.length,description:'测试描述'}]);
        }
        throw Error('Unimplemented fixture command: '+command);
      };
    `);
    await evaluate(bundle.outputFiles[0].text);
    await until("Boolean(document.querySelector('.project-card'))");
    await enterAssets();
    assert.equal(await evaluate("document.querySelectorAll('.visual-asset-extract').length"),0);

    // 视觉资产来自全正文，候选需人工确认后写入资产库。
    await click('提取资产');
    await click('开始', "document.querySelector('.asset-batch-dialog')");
    await until("fixtureRequests.length===1 && Boolean(document.querySelector('.asset-candidate-dialog'))");
    const visualRequest = await evaluate('fixtureRequests[0]');
    assert.match(visualRequest.messages[0].content, /本次全正文提取/);
    assert.match(visualRequest.messages[1].content, /青禾穿青衣/);
    assert.doesNotMatch(visualRequest.messages[1].content, /【单章脚本】/);
    assert.match(visualRequest.messages[1].content, /"name":"陆青禾","nickname":"青禾"/);
    await confirmCandidates();
    await until("fixtureContent.mediaLibrary.visualAssets.length===4");
    const visualAssets = await evaluate('fixtureContent.mediaLibrary.visualAssets');
    assert.equal(visualAssets.find(asset=>asset.name==='陆青禾').description,'已有描述不覆盖');
    assert.equal(visualAssets.find(asset=>asset.name==='沈青梧').description,'完整角色提示词');
    assert.equal(visualAssets.find(asset=>asset.name==='药圃').category,'scene');
    assert.equal(visualAssets.find(asset=>asset.name==='陶壶').category,'prop');
    const shenAsset = visualAssets.find(asset=>asset.name==='沈青梧');
    assert.equal(shenAsset.variants.length, 1);
    assert.match(shenAsset.variants[0].id, /^variant-/);
    assert.match(await evaluate("[...document.querySelectorAll('.visual-asset-variant')].find(item=>item.getAttribute('aria-label')?.startsWith('变体 ')).textContent"), /雨夜/);
    assert.equal(await evaluate("document.querySelectorAll('.image-asset-card textarea.visual-asset-description').length"), 0);

    // 卡片只保留图片与生图按钮，删除/名称/小名/版本入口全部去掉。
    assert.equal(await evaluate("document.querySelectorAll('.image-asset-card .visual-asset-card-heading, .image-asset-card .visual-asset-card-menu, .image-asset-card .visual-asset-delete, .image-asset-card .visual-asset-versions').length"), 0);
    assert.equal(await evaluate("document.querySelectorAll('.image-asset-card .visual-asset-subject-tile .visual-asset-tile-generate').length"), 2);
    assert.equal(await evaluate("document.querySelectorAll('.image-asset-card .visual-asset-tile-generate').length"), 3);

    // 台词切到分类时直接从当前分镜读取，不消耗 AI 调用。
    await evaluate("[...document.querySelectorAll('.visual-asset-tabs button')].find(button=>button.textContent.startsWith('台词')).click()");
    await until("fixtureContent.mediaLibrary.visualAssets.filter(asset=>asset.category==='audio').length===2");
    assert.equal(await evaluate('fixtureRequests.length'), 1);
    assert.equal(Boolean(await evaluate("document.querySelector('.asset-candidate-dialog')")), false);
    const dialogueAssets = await evaluate("fixtureContent.mediaLibrary.visualAssets.filter(asset=>asset.category==='audio').map(asset=>[asset.name,asset.description])");
    assert.deepEqual(dialogueAssets,[['段落01','陆青禾（轻声女声）：壶放这里。'],['段落02','陆青禾（轻声女声）：小心裂纹。']]);

    // 重新点击台词分类时同步分镜改动，仍不发送 AI 请求。
    await leaveAssets();
    await evaluate("fixtureContent.outline[0].visualPrompt='【段落01｜0–2s｜药圃·白日】陆青禾（轻声女声）：壶放这里。\\n△ 陆青禾（惊恐，声音高亢）：\"小心裂纹！\"'");
    await enterAssets();
    await evaluate("[...document.querySelectorAll('.visual-asset-tabs button')].find(button=>button.textContent.startsWith('台词')).click()");
    await until("fixtureContent.mediaLibrary.visualAssets.find(asset=>asset.category==='audio')?.description.includes('小心裂纹！')");
    assert.equal(await evaluate('fixtureRequests.length'), 1);
    assert.deepEqual(await evaluate("fixtureContent.mediaLibrary.visualAssets.filter(asset=>asset.category==='audio').map(asset=>[asset.name,asset.description])"),[['段落01','陆青禾（轻声女声）：壶放这里。\n陆青禾（惊恐，声音高亢）：小心裂纹！'],['段落02','陆青禾（轻声女声）：小心裂纹。']]);

    // 「提取资产」弹窗不再提供台词选项。
    await click('提取资产');
    assert.equal(await evaluate("[...document.querySelectorAll('.asset-batch-category-toggles button')].map(button=>button.textContent.trim()).join('、')"), '角色、场景、道具');
    await evaluate("document.querySelector('.asset-batch-dialog .cancel-button').click()");

    // 正文缺失时禁止打开提取弹窗（视觉资产改为全正文提取后，脚本不再是必要条件）。
    await leaveAssets();
    await evaluate("fixtureContent.outline.forEach(node=>node.content=' ')");
    await enterAssets();
    await click('提取资产');
    assert.equal(await evaluate("Boolean(document.querySelector('.asset-batch-dialog'))"), false);
    assert.equal(await evaluate('fixtureRequests.length'), 1);
    assert.match(await evaluate('fixtureAlerts.at(-1)'), /请先在各章正文编辑器中写入正文/);
  } finally { socket.close(); await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`); }
});
