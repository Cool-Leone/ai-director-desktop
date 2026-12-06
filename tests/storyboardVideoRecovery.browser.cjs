const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { build } = require('esbuild');
const { chromium } = require('./browser-playwright.cjs');

(async () => {
  const bundle = await build({ entryPoints: ['src/main.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' }, plugins: [{ name: 'native-fixture', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\// }, args => ({ path: args.path, namespace: 'native-fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'native-fixture' }, () => ({ contents: `export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const convertFileSrc=path=>window.fixtureImage;export const listen=async()=>()=>{};export const getCurrentWindow=()=>({onCloseRequested:async()=>()=>{},destroy:async()=>{}});export const open=async()=>null;export const save=async()=>null;` }));
    builder.onResolve({ filter: /\.txt\?raw$/ }, args => ({ path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')), namespace: 'raw-fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'raw-fixture' }, args => ({ contents: fs.readFileSync(args.path, 'utf8'), loader: 'text' }));
  } }] });
  const server = http.createServer((_, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<div id="root"></div>'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.addStyleTag({ content: fs.readFileSync('src/styles.css','utf8') + fs.readFileSync('src/MusicGenerator.css','utf8') + fs.readFileSync('src/chatMessageText.css','utf8') + fs.readFileSync('src/imageEditing.css','utf8') });
    await page.evaluate(() => {
      window.__TAURI_INTERNALS__ = {};
      window.fixtureImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
      window.fixtureModel = { id: 'public-model', model_id: 'mj-video-seedance-2-0-720p-r01', model: 'mj-video-seedance-2-0-720p-r01', name: 'Seedance 2.0 · 720P · 线路01', product_type: 'video', price: 0.91, pricing_unit: 'per_task', price_version: 'v1', resolution: '720P', seconds: 10, duration_options: [4,5,6,7,8,9,10,11,12,13,14,15], accepted_ratios: ['16:9','9:16','1:1'], ratio: '16:9', description: '最多10张图片参考，不支持视频和音频参考。', capabilities: { image_reference: true, max_images: 10, max_total_references: 10 } };
      window.fixtureFast = { ...fixtureModel, id: 'public-fast', model_id: 'mj-video-seedance-2-0-fast-720p-r01', model: 'mj-video-seedance-2-0-fast-720p-r01', name: 'Seedance 2.0 Fast · 720P · 线路01', price: 0.78, duration_options: [4,5,6,7,8,9,10,11,12], description: '最多8张图片参考。', capabilities: { image_reference: true, max_images: 8, max_total_references: 11 } };
      localStorage.setItem('ai-director-settings', JSON.stringify({ autoSave: false, chatProviderCategory: 'video', chatVideoApiServiceId: 'video-gradio-minimax-h3' }));
      window.fixtureKeys = {}; window.fixtureCalls = []; window.fixtureLogs = []; window.fixtureVideos = []; window.fixtureConfirm = true;
      window.confirm = () => fixtureConfirm; window.alert = message => { window.fixtureAlert = message; };
      window.fixtureContent = { outline: [{ id: 'chapter', title: '测试章节', description: '', visualPrompt: '# 总时长13s\n人物走路' }], mediaLibrary: { assets: [], storyboards: { chapter: { sourcePrompt: '# 总时长13s\n人物走路', shots: [{ id: 'shot', prompt: '# 总时长13s\n人物走路' }, { id: 'shot2', prompt: '# 总时长8s\n人物微笑' }] } } } };
      window.fixtureInvoke = async (command, args) => {
        fixtureCalls.push({ command, args: structuredClone(args) });
        if (command === 'load_projects') return [{ id: 'project', name: '漫剧测试项目', ratio: '16:9', resolution: '1920 × 1080', createdAt: '2026-10-20', updatedAt: '2026-10-20', path: 'fixture-only', state: '制作中', format: '', duration: '', color: 'blue' }];
        if (command === 'plan_project_images') return []; if (command === 'load_api_keys') return fixtureKeys;
        if (command === 'save_api_keys') { fixtureKeys = args.keys; return; }
        if (command === 'load_ai_request_logs') return structuredClone(fixtureLogs);
        if (command === 'save_ai_request_log') { fixtureLogs = [args.entry, ...fixtureLogs.filter(item => item.id !== args.entry.id)]; return; }
        if (command === 'load_project_content') return structuredClone(fixtureContent);
        if (command === 'save_project_content') { fixtureContent = structuredClone(args.content); return; }
        if (command.startsWith('get_default_')) return 'fixture-only';
        if (command === 'validate_edit_preview_cache_directory') return args.directory;
        if (command === 'manju_catalog') return { models: [fixtureModel, fixtureFast], wallet: args.includeWallet ? { available: 9.09, frozen: 0.91 } : null };
        if (command === 'manju_model_detail') return args.config.model.includes('-fast-') ? fixtureFast : fixtureModel;
        if (command === 'generate_test_video') {
          fixtureVideos.push(structuredClone(args.input)); await new Promise(resolve => window.releaseVideo = resolve);

          return [{ localPath: 'D:/fixture/result.mp4', sourceUrl: 'https://fixture.invalid/video.mp4', contentType: 'video/mp4' }];
        }
        if (command === 'generate_video_thumbnail') return 'D:/fixture/thumb.png';
        throw Error('Unimplemented fixture command: ' + command);
      };
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });



    const open = async () => {
      await page.locator('.project-card').first().dblclick();
      await page.getByRole('button', { name: 'AI生成', exact: true }).click();
      await page.getByRole('navigation', { name: 'AI 生成阶段' }).getByRole('button', { name: 'AI生成', exact: true }).click();
      await page.locator('.storyboard-table-row').first().waitFor();
    };
    const leave = async () => { await page.getByRole('button', { name: '返回项目', exact: true }).click(); await page.locator('.project-card').first().waitFor(); };
    await open();
    await page.getByRole('button', { name: '生成视频', exact: true }).first().click();
    await page.waitForFunction(() => fixtureVideos.length === 1);
    await leave();
    await open();
    // Edits made in the reopened workspace must survive the old request callback.
    await page.getByRole('button', { name: '新分镜', exact: true }).click();
    await page.locator('.storyboard-table-row textarea').first().fill('# 总时长13s\n重新进入后的新提示词');
    await leave();
    await open();
    await page.evaluate(() => releaseVideo());
    await page.waitForFunction(() => fixtureContent.mediaLibrary.storyboards.chapter.shots[0].videoAssetId && fixtureContent.mediaLibrary.appliedVideoRequestIds?.length === 1);
    let state = await page.evaluate(() => ({content:fixtureContent, logs:fixtureLogs, requests:fixtureVideos.length}));
    assert.match(state.content.mediaLibrary.storyboards.chapter.shots[0].promptVariants.modified, /重新进入后的新提示词/);
    assert.equal(state.content.mediaLibrary.assets.filter(a => a.kind === 'video').length, 1);
    assert.equal(state.content.mediaLibrary.storyboards.chapter.shots[1].videoAssetId, undefined);
    assert.equal(JSON.parse(state.logs[0].response)[0].localPath, 'D:/fixture/result.mp4');
    assert.equal(state.requests, 1);
    await leave(); await open();
    assert.equal(await page.evaluate(() => fixtureVideos.length), 1);
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.assets.filter(a => a.kind === 'video').length), 1);
    // Also complete a position video while the project is entirely closed.
    await page.getByRole('button', { name: '生成人物站位视频', exact: true }).first().click();
    await page.waitForFunction(() => fixtureVideos.length === 2);
    await leave();
    await page.evaluate(() => releaseVideo());
    await page.waitForFunction(() => fixtureLogs.filter(log => log.status === 'success').length === 2);
    await open();
    await page.waitForFunction(() => fixtureContent.mediaLibrary.storyboards.chapter.shots[0].positionVideoAssetId && fixtureContent.mediaLibrary.appliedVideoRequestIds.length === 2);
    assert.equal(await page.evaluate(() => fixtureVideos.length), 2);
    assert.deepEqual(errors, []);
    console.log('PASS: exit/reopen during generation, completion while closed, video and position video recovery, preserves new edits, no duplicate generation or assets.');
  } catch (error) {
    console.error(await page.evaluate(() => ({body:document.body.innerText.slice(-2500), calls:fixtureCalls.slice(-8), content:fixtureContent, logs:fixtureLogs})));
    throw error;
  } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
