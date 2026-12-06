import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('./browser-playwright.cjs');

async function buildProjectEditorFixture() {
  return build({ entryPoints:['src/main.tsx'],bundle:true,write:false,format:'iife',jsx:'automatic',loader:{'.css':'empty'},plugins:[{name:'native-mock',setup(builder){
    builder.onResolve({filter:/^@tauri-apps\//},args=>({path:args.path,namespace:'mock'}));
    builder.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:`export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const convertFileSrc=()=>window.fixtureImage;export const listen=async()=>()=>{};export const getCurrentWindow=()=>({onCloseRequested:async()=>()=>{},destroy:async()=>{}});export const open=async()=>null;export const save=async()=>null;`}));
    builder.onResolve({filter:/\.txt\?raw$/},args=>({path:path.resolve(args.resolveDir,args.path.replace(/\?raw$/,'')),namespace:'raw'}));
    builder.onLoad({filter:/.*/,namespace:'raw'},args=>({contents:fs.readFileSync(args.path,'utf8'),loader:'text'}));
  }}]});
}

test('chat images open the shared workbench, navigate only their reply, and preserve edits and selection guards', async () => {
  const bundle = await buildProjectEditorFixture();
  const server = http.createServer((_, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<div id="root"></div>'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true });
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.addStyleTag({ content: fs.readFileSync('src/styles.css', 'utf8') + fs.readFileSync('src/imageEditing.css', 'utf8') });
    await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 192;
      canvas.getContext('2d').fillRect(0, 0, 320, 192); window.fixtureImage = canvas.toDataURL();
      window.__TAURI_INTERNALS__ = {}; window.fixtureCalls = []; window.alert = message => { throw Error(message); };
      localStorage.setItem('ai-director-settings', JSON.stringify({ autoSave: false }));
      window.fixtureContent = {
        outline: [{ id: 'chapter', title: '测试章节', description: '' }],
        aiChat: { messages: [
          { role: 'assistant', text: '本次生成两张', generatedImages: ['D:/fixture/first.png', 'D:/fixture/second.png'] },
          { role: 'assistant', text: '另一条回复', generatedImages: ['D:/fixture/third.png'] }
        ], chatHistory: [] },
        mediaLibrary: { visualAssets: ['first', 'second', 'third'].map(id => ({ id: 'asset-' + id, name: id, category: 'character', description: '', imageAssetId: id })), assets: ['first', 'second', 'third'].map(id => ({ id, name: id, kind: 'image', url: `D:/fixture/${id}-thumb.jpg`, originalPath: `D:/fixture/${id}.png`, thumbnailPath: `D:/fixture/${id}-thumb.jpg`, originUrl: `https://example.com/${id}.png`, source: 'AI 图片生成', prompt: '生成描述' })) }
      };
      window.fixtureInvoke = async (command, args) => {
        fixtureCalls.push({ command, args: structuredClone(args) });
        if (command === 'load_projects') return [{ id: 'project', name: '对话图片测试', ratio: '16:9', resolution: '1920 × 1080', path: 'fixture-only', state: '制作中', createdAt: '2026-10-20', updatedAt: '2026-10-20', format: '', duration: '', color: 'blue' }];
        if (command === 'load_api_keys') return {};
        if (command === 'load_ai_request_logs' || command === 'plan_project_images') return [];
        if (command === 'load_project_content') return structuredClone(fixtureContent);
        if (command === 'save_project_content') { fixtureContent = structuredClone(args.content); return; }
        if (command.startsWith('get_default_')) return 'fixture-only';
        if (command === 'validate_edit_preview_cache_directory') return args.directory;
        if (command === 'read_image_attachment') return { dataUrl: fixtureImage, name: args.path, path: args.path };
        if (command === 'save_edit_screenshot') {
          if (window.blockSave) await new Promise(resolve => window.finishSave = resolve);
          return { id: args.input.fileId, originalPath: `D:/fixture/${args.input.fileId}.png`, thumbnailPath: `D:/fixture/${args.input.fileId}-thumb.jpg`, byteSize: 100 };
        }
        throw Error('Unimplemented fixture command: ' + command);
      };
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.locator('.project-card').first().dblclick();
    const generated = page.locator('.ai-generated-image-draggable');
    await generated.nth(1).dblclick();
    const editor = page.getByRole('dialog', { name: '素材预览与编辑', exact: true });
    const title = editor.locator('.image-workbench-title strong');
    await title.filter({ hasText: 'second' }).waitFor();
    assert.equal(await editor.locator('.image-workbench-body.preview').count(), 1);
    assert.equal(await page.getByRole('dialog', { name: '图片预览', exact: true }).count(), 0);
    assert.equal(await editor.getByLabel('本条回复的生成图片').innerText(), '上一张\n2 / 2\n下一张');
    assert.equal(await editor.getByLabel('下一张生成图片').isDisabled(), true);
    await editor.getByLabel('上一张生成图片').click();
    await title.filter({ hasText: 'first' }).waitFor();
    assert.equal(await editor.getByLabel('上一张生成图片').isDisabled(), true);
    await editor.getByLabel('下一张生成图片').click();
    await title.filter({ hasText: 'second' }).waitFor();
    assert.equal(await page.evaluate(() => fixtureCalls.filter(item => item.command === 'read_image_attachment').at(-1).args.path), 'D:/fixture/second.png');
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.assets.length), 3);
    await editor.evaluate(el => el.dataset.instance = 'same-workbench');
    // 单一预览模式：用弹窗内的生成图片导航切换，实例保持不变。
    await editor.getByLabel('上一张生成图片').click();
    await title.filter({ hasText: 'first' }).waitFor();
    assert.equal(await editor.getAttribute('data-instance'), 'same-workbench');
    assert.equal(await editor.locator('.image-workbench-body.preview').count(), 1);
    assert.equal(await editor.locator('.image-workbench-tabs').count(), 0);
    await page.waitForFunction(() => !document.querySelector('.image-edit-tools button[title="向右旋转 90°"]')?.disabled && !document.querySelector('.image-edit-canvas-wrap > canvas').hidden);
    assert.equal(await editor.getByLabel('AI 图片工具').count(), 0);
    assert.equal(await page.evaluate(() => fixtureCalls.some(item => item.command === 'qwen_image_capabilities')), false);
    assert.equal(await editor.locator('.image-workbench-shared-chat').isVisible(), false);
    await editor.getByRole('button', { name: '旋转', exact: true }).click();
    await page.waitForFunction(() => { const c = document.querySelector('.image-edit-canvas-wrap > canvas'); return !c.hidden && c.width === 192 && c.height === 320; });
    await editor.getByLabel('下一张生成图片').click();
    await title.filter({ hasText: 'second' }).waitFor();
    assert.equal(await editor.getAttribute('data-instance'), 'same-workbench');
    assert.equal(await page.getByRole('dialog', { name: '素材预览与编辑', exact: true }).count(), 1);
    await editor.getByLabel('上一张生成图片').click();
    await title.filter({ hasText: 'first' }).waitFor();
    await page.waitForFunction(() => { const c = document.querySelector('.image-edit-canvas-wrap > canvas'); return !c.hidden && c.width === 320 && c.height === 192; });
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.assets.length), 3);
    await editor.getByLabel('关闭素材编辑').click();
    await generated.nth(2).dblclick();
    await title.filter({ hasText: 'third' }).waitFor();
    assert.equal(await editor.getByLabel('本条回复的生成图片').count(), 0);
    await editor.getByLabel('关闭素材编辑').click();
    await page.getByRole('button', { name: '素材库', exact: true }).click();
    assert.equal(await page.locator('.media-library-card').count(), 1);
    await page.getByRole('group', { name: '素材分类筛选', exact: true }).getByRole('button', { name: '对话', exact: true }).click();
    assert.equal(await page.locator('.media-library-card').count(), 3);
    await page.locator('.media-library-card').filter({ hasText: 'second' }).dblclick();
    await title.filter({ hasText: 'second' }).waitFor();
    assert.equal(await editor.getByLabel('本条回复的生成图片').count(), 0);
    fs.mkdirSync('tmp', { recursive: true }); await page.screenshot({ path: 'tmp/chat-image-shared-workbench.png' });
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
});

