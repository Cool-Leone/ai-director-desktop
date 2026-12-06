import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('./browser-playwright.cjs');

test('manual image import persists task receipts, links assets, shots and the original chat, and deduplicates after reopening', async () => {
  const bundle = await build({ entryPoints: ['src/main.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' }, plugins: [{ name: 'native-mock', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\// }, args => ({ path: args.path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: `export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const convertFileSrc=()=>window.fixtureImage;export const listen=async()=>()=>{};export const getCurrentWindow=()=>({onCloseRequested:async()=>()=>{},destroy:async()=>{}});export const open=async()=>{window.pickerCalls++;return window.selection};export const save=async()=>null;` }));
    builder.onResolve({ filter: /\.txt\?raw$/ }, args => ({ path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')), namespace: 'raw' }));
    builder.onLoad({ filter: /.*/, namespace: 'raw' }, args => ({ contents: fs.readFileSync(args.path, 'utf8'), loader: 'text' }));
  } }] });
  const server = http.createServer((_, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<div id="root"></div>'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true });
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.addStyleTag({ content: fs.readFileSync('src/styles.css', 'utf8') });
    await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 320; c.height = 180;
      window.images = ['red', 'blue'].map(color => { c.getContext('2d').fillStyle = color; c.getContext('2d').fillRect(0, 0, 320, 180); return c.toDataURL(); });
      window.fixtureImage = images[0]; window.selection = null; window.pickerCalls = 0;
      window.__TAURI_INTERNALS__ = {}; window.fixtureCalls = []; window.confirm = () => true; window.alert = message => { throw Error(message); };
      localStorage.setItem('ai-director-settings', JSON.stringify({ autoSave: false, chatProviderCategory: 'image', chatImageApiServiceId: 'image-doubao-web' }));
      window.fixtureContent = { outline: [{ id: 'chapter', title: '测试章节', description: '' }], aiChat: { activeChatId: 'original-chat', messages: [
        { role: 'user', text: '角色原图', doubaoImageRequestId: 'doubao-manual-chat' },
        { role: 'assistant', text: '请求失败：发送结果尚未确认', doubaoImageRequestId: 'doubao-manual-chat' }
      ], chatHistory: [] }, mediaLibrary: { assets: [], visualAssets: [{ id: 'character', name: '苏青灵', category: 'character', description: '角色描述' }], storyboards: { chapter: { shots: [{ id: 'shot', number: 1, description: '测试分镜', imageAssetIds: [] }] } } } };
      const log = (id, input, extra = {}) => ({ id, source: id, command: 'generate_test_image', provider: '豆包网页版', model: 'Seedream 5.5', baseUrl: 'https://www.doubao.com/chat/', status: 'uncertain', createdAt: '18:35:00', createdAtIso: '2026-11-12T10:35:00Z', projectId: 'project', error: '发送结果尚未确认。请继续查询原任务。', request: { input: { apiFormat: 'doubao-web-image', prompt: '角色原图', requestId: id, ...input } }, ...extra });
      window.fixtureLogs = [log('doubao-manual-asset', { visualAssetId: 'character' }), log('doubao-manual-shot', {}, { chapterId: 'chapter', shotId: 'shot' }), log('doubao-manual-chat', { chatSessionId: 'original-chat' }, { source: '右侧图片生成' }), log('alias', { requestId: 'doubao-manual-asset', visualAssetId: 'character' }), log('pending', {}, { status: 'pending' })];
      window.fixtureInvoke = async (command, args) => {
        fixtureCalls.push({ command, args: structuredClone(args) });
        if (command === 'load_projects') return [{ id: 'project', name: '手动导入测试', ratio: '16:9', resolution: '1920 × 1080', path: 'D:/fixture', state: '制作中', createdAt: '2026-11-12', updatedAt: '2026-11-12', format: '', duration: '', color: 'blue' }];
        if (command === 'load_api_keys') return {};
        if (command === 'load_ai_request_logs') return structuredClone(fixtureLogs);
        if (command === 'save_ai_request_log') { fixtureLogs = [structuredClone(args.entry), ...fixtureLogs.filter(item => item.id !== args.entry.id)]; return; }
        if (command === 'load_project_content') return structuredClone(fixtureContent);
        if (command === 'plan_project_images') return [];
        if (command === 'save_project_content') { fixtureContent = structuredClone(args.content); return; }
        if (command.startsWith('get_default_')) return 'D:/fixture';
        if (command === 'validate_edit_preview_cache_directory') return args.directory;
        if (command === 'get_doubao_request_conversation') return { ready: false, canOpenTaskPage: true };
        if (command === 'get_doubao_image_downloads') return { paths: [], total: 0, directory: 'D:/fixture/downloads' };
        if (command === 'read_image_attachment') {
          if (window.readFailure) throw Error('模拟图片损坏');
          if (window.holdRead) await new Promise(resolve => { window.releaseRead = resolve; });
          return { dataUrl: images[args.path.includes('blue') ? 1 : 0], name: '原图', path: args.path };
        }
        if (command === 'cache_generated_images') {
          const id = args.input.images[0] === images[0] ? 'red' : 'blue';
          return [{ id, originalPath: `D:/fixture/assets/${id}.png`, thumbnailPath: `D:/fixture/assets/${id}.jpg`, byteSize: 2048 }];
        }
        throw Error('Unexpected native call: ' + command);
      };
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.locator('.project-card').first().dblclick();
    await page.getByRole('button', { name: '查看 AI 请求日志' }).click();
    const dialog = page.getByRole('dialog', { name: '请求日志', exact: true });
    const select = id => dialog.locator(`[data-log-id="${id}"] .ai-request-log-select`).click();
    const importButton = dialog.getByRole('button', { name: '导入图片', exact: true });
    await select('doubao-manual-asset');
    await importButton.click();
    await page.waitForFunction(() => window.pickerCalls === 1);
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.assets.length), 0, 'cancel does not change the project');
    await page.evaluate(() => { window.selection = ['D:/red.png', 'D:/blue.png', 'D:/red-renamed.png']; window.readFailure = true; });
    await importButton.click();
    await dialog.getByRole('status').filter({ hasText: '模拟图片损坏' }).waitFor();
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.assets.length), 0);
    await page.evaluate(() => { window.readFailure = false; window.holdRead = true; });
    await importButton.click();
    await page.waitForFunction(() => typeof window.releaseRead === 'function');
    await select('alias');
    assert.equal(await importButton.isEnabled(), false, 'alias shares the import lock');
    assert.equal(await dialog.getByRole('button', { name: /^继续查询并下载任务/ }).isEnabled(), false, 'automatic recovery shares the lock');
    assert.equal(await dialog.locator('[data-log-id="alias"] .ai-request-log-delete').isEnabled(), false);
    await dialog.getByLabel('关闭请求日志').click();
    await page.evaluate(() => { window.holdRead = false; window.releaseRead(); });
    await page.waitForFunction(() => fixtureLogs.find(log => log.id === 'alias').manualImageImport?.assetIds.length === 2);
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.assets.length), 2);
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.visualAssets[0].imageVersionIds.length), 2);
    assert.match(await page.evaluate(() => fixtureLogs.find(log => log.id === 'alias').error), /发送结果尚未确认/);
    await page.getByRole('button', { name: '查看 AI 请求日志' }).click();
    await select('doubao-manual-asset');
    assert.match(await dialog.locator('.ai-request-log-meta').innerText(), /已手动导入 · 2 张/);
    assert.equal(await dialog.getByRole('button', { name: /^继续查询并下载任务/ }).count(), 0);
    assert.ok(await importButton.isVisible());
    // Renamed input has the same bytes and must reuse the existing archived asset.
    await page.evaluate(() => { window.selection = ['D:/red-renamed.png']; });
    await importButton.click();
    await page.waitForFunction(() => !document.querySelector('.ai-request-log-delete:disabled'));
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.assets.length), 2);
    await select('doubao-manual-shot'); await importButton.click();
    await page.waitForFunction(() => fixtureContent.mediaLibrary.storyboards.chapter.shots[0].imageAssetIds.length === 1);
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.storyboards.chapter.shots[0].imageAssetId), 'red');
    await dialog.getByLabel('关闭请求日志').click();
    // Preserve the original chat in history, and never insert its result into a new chat.
    await page.getByLabel('新建对话', { exact: true }).click();
    await page.getByRole('button', { name: '查看 AI 请求日志' }).click();
    await select('doubao-manual-chat'); await importButton.click();
    await page.waitForFunction(() => fixtureLogs.find(log => log.id === 'doubao-manual-chat').manualImageImport?.assetIds.length === 1);
    assert.equal(await page.evaluate(() => fixtureContent.aiChat.messages.some(message => message.generatedImages?.length)), false);
    assert.equal(await page.evaluate(() => fixtureContent.aiChat.chatHistory.find(chat => chat.id === 'original-chat').messages.length), 2);
    assert.match(await page.evaluate(() => fixtureContent.aiChat.chatHistory.find(chat => chat.id === 'original-chat').messages[1].text), /手动导入 1 张/);
    await dialog.getByLabel('关闭请求日志').click();
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.locator('.project-card').first().dblclick();
    await page.getByRole('button', { name: '查看 AI 请求日志' }).click();
    await select('doubao-manual-asset');
    assert.match(await dialog.locator('.ai-request-log-meta').innerText(), /已手动导入 · 2 张/);
    await importButton.click();
    await page.waitForFunction(() => !document.querySelector('.ai-request-log-delete:disabled'));
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.assets.length), 2);
    assert.equal(await page.evaluate(() => fixtureCalls.filter(call => call.command === 'cache_generated_images').length), 2, 'digest avoids duplicate copies across tasks and reopening');
    assert.equal(await page.evaluate(() => fixtureCalls.some(call => call.command === 'generate_test_image')), false, 'manual import never sends a generation request');
    fs.mkdirSync('tmp', { recursive: true });
    await page.screenshot({ path: 'tmp/request-image-import.png' });
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
});


test('manual import is disabled for a running image request and absent from text requests', async () => {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react'; import { createRoot } from 'react-dom/client';
    import { AiRequestLogDialog } from './src/AiRequestLogDialog';
    const base = { source: 'running-image', command: 'generate_test_image', provider: '豆包', model: 'Seedream', baseUrl: '', createdAt: '', startedAtTick: 0, status: 'pending', request: {input: { apiFormat: 'doubao-web-image', requestId: 'running' }} };
    createRoot(document.getElementById('root')!).render(<AiRequestLogDialog entries={[{...base,id:'image'}, {...base,id:'text',source:'text-request',command:'chat_doubao_web'}]} onClose={()=>{}} onClear={()=>{}} onDeleteApi={()=>{}} onImportImages={async()=>{throw Error('pending import must not execute')}}/>);
  ` }, bundle: true, write: false, format: 'iife', jsx: 'automatic', plugins: [{ name: 'mock', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\// }, args => ({ path: args.path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const invoke=async()=>null;' }));
  } }] });
  const browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true });
  try {
    const page = await browser.newPage(); await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    assert.equal(await page.getByRole('button', { name: '导入图片', exact: true }).isEnabled(), false);
    await page.locator('[data-log-id="text"] .ai-request-log-select').click();
    assert.equal(await page.getByRole('button', { name: '导入图片', exact: true }).count(), 0);
  } finally { await browser.close(); }
});
