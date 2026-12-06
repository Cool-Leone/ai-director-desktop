import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';

const port = process.env.AIDY_TEST_CDP_PORT;
test('原分镜/新分镜 drive generation, editing, media requests and settings', { skip: !port }, async () => {
  const bundle = await build({ entryPoints: ['src/main.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' }, plugins: [{ name: 'local-fixture', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\// }, args => ({ path: args.path, namespace: 'native-fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'native-fixture' }, () => ({ contents: `export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const convertFileSrc=path=>path?.endsWith('.mp4')?window.fixtureVideo:window.fixtureImage;export const listen=async()=>()=>{};export const getCurrentWindow=()=>({});export const open=async()=>null;export const save=async()=>null;` }));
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
  const generationDialog = 'document.querySelector(".storyboard-prompt-generation-dialog")';
  async function generatePrompts() {
    await click('生成新分镜');
    await until('Boolean(' + generationDialog + ')');
    await click('开始生成', generationDialog);
    await until('!(' + generationDialog + ')');
  }
  const row = 'document.querySelector(".storyboard-table-row")';
  const tabs = 'document.querySelector(".storyboard-prompt-variant-tabs")';
  const menu = 'document.querySelector(".storyboard-prompt-context-menu")';
  const tabLabels = `[...${tabs}.querySelectorAll("button")].map(b=>b.textContent.trim())`;
  async function contextMenu(target) {
    await evaluate(`(()=>{const target=${target};const rect=target.getBoundingClientRect();target.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:rect.left+4,clientY:rect.top+4}));})()`);
    await until('Boolean(' + menu + ')');
  }
  async function fill(selector, value) {
    await evaluate(`(()=>{const input=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  }
  async function enterProject() {
    await until('Boolean(document.querySelector(".project-card"))');
    await evaluate('document.querySelector(".project-card").dispatchEvent(new MouseEvent("dblclick",{bubbles:true}))');
    await until('Boolean(document.querySelector(".workspace-workflow"))');
    await click('AI生成', 'document.querySelector(".workspace-workflow")');
    await click('AI生成', 'document.querySelector(".workspace-main")');
    await until('Boolean(' + row + ')');
  }
  try {
    await call('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
    await evaluate('(' + (function () {
      document.body.innerHTML = '<div id="root"></div>';
      document.head.innerHTML = '<style></style>';
      let sequence = 0;
      crypto.randomUUID = () => 'fixture-variant-' + (++sequence);
      const storage = new Map();
      Object.defineProperty(window, 'localStorage', { value: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) } });
      const service = { baseUrl: 'http://fixture.invalid', model: 'fixture', apiKey: 'fixture' };
      // A prompt bank saved while the rewrite template was still called 分镜-H3.
      const templates = [{ id: 'custom-h3', scopeId: 'storyboard-h3', name: '测试-新分镜', description: '', content: 'SYSTEM_new', defaultContent: '', enabled: true, builtIn: false }];
      localStorage.setItem('ai-director-settings', JSON.stringify({ autoSave: false,
        aiServices: [{ ...service, id: 'agent', name: '测试文字' }], activeAiServiceId: 'agent',
        imageApiServices: [{ ...service, id: 'image-api', name: '测试图片', apiFormat: 'openai-images' }], activeImageApiServiceId: 'image-api',
        videoApiServices: [{ ...service, id: 'video-api', name: '测试视频', videoApiFormat: 'openai-video' }], activeVideoApiServiceId: 'video-api',
        promptTemplates: templates, activePromptTemplateIds: { 'storyboard-h3': 'custom-h3' },
      }));
      window.fixtureImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
      // Legacy project: retired S3/H3/30s versions plus a retired active tab.
      window.fixtureContent = { outline: [{ id: 'chapter', title: '测试章节', description: '', visualPrompt: '原分镜' }], mediaLibrary: {
        assets: [], webVideoTasks: [{ id: 'legacy-task', title: '旧任务', prompt: '旧', webUrl: 'https://fixture.invalid', ratio: '16:9', duration: '30', referenceCount: 0, createdAt: '2026-10-18T10:00:00Z', chapterId: 'chapter', shotId: 'one', promptVariant: '30s', delivery: { status: 'sent' } }],
        storyboards: { chapter: { sourcePrompt: '原分镜', promptVariant: 'h3', shots: [
          { id: 'one', prompt: '【段落01｜总时长8s】\n原剧情甲', shotNumber: '01', promptVariants: { s3: '旧S3稿甲', h3: '旧H3稿甲', '30s': '旧30秒稿甲' } },
          { id: 'two', prompt: '【段落01a｜总时长8s】\n原剧情乙', shotNumber: '01a', parentShotId: 'one' },
        ] } },
      } };
      window.fixtureCalls = []; window.fixtureConfirm = true; window.fixtureConfirmCount = 0; window.fixtureHold = false; window.fixtureFail = false;
      window.confirm = () => { fixtureConfirmCount++; return fixtureConfirm; };
      window.fixtureInvoke = async (command, args) => {
        fixtureCalls.push({ command, args: structuredClone(args) });
        if (command === 'load_projects') return [{ id: 'project', name: '测试项目', ratio: '16:9', resolution: '1920 × 1080', createdAt: '2026-10-18', updatedAt: '2026-10-18', path: 'fixture', state: '制作中', format: '', duration: '', color: 'blue' }];
        if (command === 'load_api_keys') return { agent: 'fixture', 'image-api': 'fixture', 'video-api': 'fixture' };
        if (command === 'save_api_keys') return;
        if (command === 'validate_edit_preview_cache_directory') return args.directory;
        if (command === 'plan_project_images') return [];
        if (command === 'load_project_content') return structuredClone(fixtureContent);
        if (command === 'save_project_content') { fixtureContent = structuredClone(args.content); return structuredClone(fixtureContent); }
        if (command === 'run_logged_ai_generation') return fixtureInvoke(args.command, { input: args.input });
        if (command === 'chat_with_model') {
          if (fixtureHold) await new Promise(resolve => { window.fixtureRelease = resolve; });
          const source = args.input.messages[1].content;
          const current = source.split('【原分镜提示词，唯一改写来源】\n').at(-1);
          if (fixtureFail && current.includes('原剧情乙')) throw Error('模拟第二镜失败');
          return `【段落${current.includes('原剧情乙') ? '01a' : '01'}｜总时长20s】\n新分镜改写${current.includes('原剧情乙') ? '乙' : '甲'}`;
        }
        if (command === 'generate_test_image') return [fixtureImage];
        if (command === 'cache_generated_images') return [{ id: 'cached', originalPath: 'cached.png', thumbnailPath: 'thumb.png', byteSize: 100 }];
        if (command === 'read_reference_image') return { dataUrl: fixtureImage, byteSize: 100 };
        if (command === 'generate_test_video') return [{ localPath: `video-${fixtureCalls.length}.mp4`, sourceUrl: 'fixture', contentType: 'video/mp4' }];
        if (command === 'generate_video_thumbnail') return 'thumbnail.png';
        throw Error('Unexpected fixture command: ' + command);
      };
    }).toString() + ')()');
    await evaluate('document.querySelector("style").textContent=' + JSON.stringify(fs.readFileSync('src/styles.css', 'utf8')));
    await evaluate(bundle.outputFiles[0].text);
    await enterProject();

    // Legacy versions are folded into 新分镜: H3 wins, and the retired active tab follows.
    assert.deepEqual(await evaluate(tabLabels), ['原分镜', '新分镜']);
    assert.equal(await evaluate(tabs + '.querySelector(".active").textContent.trim()'), '新分镜');
    assert.equal(await evaluate(row + '.querySelector("textarea").value'), '旧H3稿甲', 'the former H3 draft becomes the 新分镜');
    await until('Boolean(fixtureContent.mediaLibrary.webVideoTasks[0].promptVariant==="modified")');
    assert.equal(await evaluate('Object.keys(fixtureContent.mediaLibrary.storyboards.chapter.shots[0].promptVariants).join(",")'), 'modified', 'retired keys are gone');

    await click('原分镜', tabs);
    const original = await evaluate(row + '.querySelector("textarea").value');
    assert.equal(original, '【段落01｜总时长8s】\n原剧情甲');
    assert.equal(await evaluate(row + '.querySelector("textarea").readOnly'), true);
    await fill('#storyboard-prompt-one', '不能改动原稿');
    assert.equal(await evaluate(row + '.querySelector("textarea").value'), original, '原分镜 stays read-only');
    await evaluate(row + '.querySelector("textarea").dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}))');
    assert.equal(await evaluate('Boolean(' + menu + ')'), false, '原分镜 keeps its native context menu');

    // 新分镜 is editable, inherits 原分镜 until it is written, and resets back to it.
    await click('新分镜', tabs);
    assert.equal(await evaluate(row + '.querySelector("textarea").readOnly'), false);
    await contextMenu(row + '.querySelector("textarea")');
    assert.equal(await evaluate(menu + '.querySelector("button").textContent'), '恢复本镜新分镜为原分镜');
    assert.equal(await evaluate(menu + '.querySelector("button").disabled'), false);
    await evaluate(menu + '.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
    await until('!(' + menu + ')');
    await click('原分镜', tabs);
    await click('新分镜', tabs);
    assert.equal(await evaluate(row + '.querySelector("textarea").value'), '旧H3稿甲');

    // Resetting restores live inheritance from 原分镜.
    await contextMenu(row + '.querySelector("textarea")');
    await click('恢复本镜新分镜为原分镜', menu);
    assert.equal(await evaluate(row + '.querySelector("textarea").value'), original);
    await until('fixtureContent.mediaLibrary.storyboards.chapter.shots[0].promptVariants.modified===undefined');
    await contextMenu(tabs + '.querySelector("button.active")');
    assert.equal(await evaluate(menu + '.querySelector("button").textContent'), '恢复本章新分镜为原分镜');
    await evaluate(menu + '.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');

    // Generation always writes 新分镜, from either tab, and uses the original as its only source.
    await click('原分镜', tabs);
    await evaluate('fixtureCalls=[]');
    await evaluate('fixtureConfirm=true');
    await generatePrompts();
    await until('document.querySelector(".storyboard-status")?.textContent.includes("成功 2/2")');
    assert.equal(await evaluate(tabs + '.querySelector(".active").textContent.trim()'), '新分镜', 'generation switches to the version it writes');
    const requests = await evaluate('fixtureCalls.filter(c=>c.command==="chat_with_model").map(c=>c.args.input.messages)');
    assert.deepEqual(requests.map(messages => messages[0].content), ['SYSTEM_new', 'SYSTEM_new']);
    assert.ok(requests[0][1].content.includes('【后两镜参考，按章节顺序】\n【参考镜号：01a】\n原分镜提示词：\n【段落01a｜总时长8s】\n原剧情乙'));
    assert.ok(requests[0][1].content.endsWith('【原分镜提示词，唯一改写来源】\n' + original));
    assert.ok(requests[1][1].content.includes('【前两镜参考，按章节顺序】\n【参考镜号：01】\n原分镜提示词：\n' + original));
    assert.ok(requests[1][1].content.endsWith('【原分镜提示词，唯一改写来源】\n【段落01a｜总时长8s】\n原剧情乙'));
    assert.ok(requests.every(messages => !messages[1].content.includes('衔接校对') && !messages[1].content.includes('H3')));
    assert.equal(await evaluate('fixtureContent.mediaLibrary.storyboards.chapter.shots[0].promptVariants.modified.includes("新分镜改写甲")'), true);
    assert.equal(await evaluate('fixtureContent.mediaLibrary.storyboards.chapter.shots[0].prompt'), original, 'the original prompt is never rewritten');
    assert.equal(await evaluate(row + '.querySelector("textarea").value'), '【段落01｜总时长20s】\n新分镜改写甲');

    // A failed shot keeps its previous text.
    const before = await evaluate('fixtureContent.mediaLibrary.storyboards.chapter.shots[1].promptVariants.modified');
    await evaluate('fixtureCalls=[];fixtureFail=true');
    await generatePrompts();
    await until('document.querySelector(".storyboard-status")?.textContent.includes("成功 1/2")');
    assert.equal(await evaluate('fixtureContent.mediaLibrary.storyboards.chapter.shots[1].promptVariants.modified'), before);
    assert.ok((await evaluate('document.querySelector(".storyboard-status").textContent')).includes('第 01a 镜'));
    await evaluate('fixtureFail=false;fixtureCalls=[]');

    // Progress is visible while a held request runs and the控件 lock meanwhile.
    await evaluate('fixtureHold=true');
    await generatePrompts();
    await until('typeof fixtureRelease==="function"');
    assert.equal(await evaluate(tabs + '.querySelector("button").disabled'), true);
    assert.equal(await evaluate(row + '.querySelector("textarea").disabled'), true);
    assert.match(await evaluate('document.querySelector(".storyboard-status").textContent'), /新分镜生成中：\d\/2/);
    await evaluate('fixtureHold=false;fixtureRelease()');
    await until('document.querySelector(".storyboard-status")?.textContent.includes("成功 2/2")');

    // Media generation reads the active 新分镜 text.
    await click('生成图片', row);
    await until('fixtureContent.mediaLibrary.storyboards.chapter.shots[0].imageAssetId==="cached"');
    const imageRequest = await evaluate('fixtureCalls.find(c=>c.command==="generate_test_image").args.input');
    assert.ok(imageRequest.prompt.includes('新分镜改写甲') && !imageRequest.prompt.includes('原剧情甲'));

    // 20 seconds is allowed now; the 30s provider clamps to its own fixed length.
    await click('生成视频', row);
    await until('Boolean(fixtureContent.mediaLibrary.storyboards.chapter.shots[0].videoAssetId)');
    const video = await evaluate('fixtureCalls.filter(c=>c.command==="generate_test_video").at(-1).args.input');
    assert.equal(video.seconds, '20');

    // The persistence round trip keeps both versions separate.
    await click('原分镜', tabs);
    assert.equal(await evaluate(row + '.querySelector("textarea").value'), original);
    await click('新分镜', tabs);
    await evaluate('document.querySelector(".workspace-back-button").click()');
    await until('!document.querySelector(".workspace-shell")');
    await enterProject();
    assert.equal(await evaluate(tabs + '.querySelector(".active").textContent.trim()'), '新分镜');
    assert.equal(await evaluate(row + '.querySelector("textarea").value'), '【段落01｜总时长20s】\n新分镜改写甲');
    await click('原分镜', tabs);
    assert.equal(await evaluate(row + '.querySelector("textarea").value'), original);

    // Settings expose exactly 原分镜 / 新分镜, and the legacy template is reachable as 新分镜.
    await click('设置');
    await click('工作流提示词');
    assert.deepEqual(await evaluate('[...document.querySelectorAll(".prompt-category-tabs button")].map(b=>b.textContent)'), ['对话', '故事框架', '章节大纲', '章节细纲', '正文', '脚本', '视觉资产', '原分镜', '新分镜']);
    await click('新分镜', 'document.querySelector(".prompt-category-tabs")');
    assert.equal(await evaluate('document.querySelector(".prompt-category-tabs .active").textContent'), '新分镜');
    assert.ok((await evaluate('document.querySelector(".prompt-template-list").textContent')).includes('测试-新分镜'));
    await click('原分镜', 'document.querySelector(".prompt-category-tabs")');
    assert.equal(await evaluate('document.querySelector(".prompt-category-tabs .active").textContent'), '原分镜');
    assert.ok((await evaluate('document.querySelector(".prompt-template-list").textContent')).includes('本章原分镜'));
    const settingsShot = await call('Page.captureScreenshot');
    fs.writeFileSync('tmp/storyboard-variant-settings.png', Buffer.from(settingsShot.data, 'base64'));
    await evaluate('document.querySelector(".settings-close").click()');
    await until('!document.querySelector(".settings-overlay")');
    const screenshot = await call('Page.captureScreenshot');
    fs.writeFileSync('tmp/storyboard-prompt-variants.png', Buffer.from(screenshot.data, 'base64'));
  } finally { socket.close(); await fetch('http://127.0.0.1:' + port + '/json/close/' + tab.id); }
});
