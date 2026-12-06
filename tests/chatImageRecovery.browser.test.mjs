import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('./browser-playwright.cjs');

test('recovery returns archived images to the original chat, replaces legacy errors and remains idempotent across history and restart', async () => {
  const bundle = await build({ entryPoints: ['src/main.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' }, plugins: [{ name: 'native-mock', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\// }, args => ({ path: args.path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: `export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const convertFileSrc=()=>window.fixtureImage;export const listen=async()=>()=>{};export const getCurrentWindow=()=>({onCloseRequested:async()=>()=>{},destroy:async()=>{}});export const open=async()=>null;export const save=async()=>null;` }));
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
    await page.addStyleTag({ content: fs.readFileSync('src/styles.css', 'utf8') + fs.readFileSync('src/imageEditing.css', 'utf8') });
    await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 320; c.height = 180; c.getContext('2d').fillRect(0, 0, 320, 180); window.fixtureImage = c.toDataURL();
      window.__TAURI_INTERNALS__ = {}; window.fixtureCalls = []; window.confirm = () => true; window.alert = message => { throw Error(message); };
      localStorage.setItem('ai-director-settings', JSON.stringify({ autoSave: false, chatProviderCategory: 'image', chatImageApiServiceId: 'image-doubao-web' }));
      window.fixtureContent = { outline: [{ id: 'chapter', title: '测试章节', description: '' }], aiChat: { activeChatId: 'original-chat', messages: [
        { role: 'user', text: '更换衣服，' }, { role: 'assistant', text: '请求失败：原对话尚未核验到完整提示词。豆包图片任务号：doubao-image-legacy。请继续原任务。' }
      ], chatHistory: [] }, mediaLibrary: { assets: [] } };
      window.fixtureLogs = [{ id: 'original-log', source: '右侧图片生成', command: 'generate_test_image', provider: '豆包网页版', model: 'Seedream 5.0 Flash', baseUrl: 'https://www.doubao.com/chat/', status: 'success', createdAt: '18:35:00', projectId: 'project', request: { input: { apiFormat: 'doubao-web-image', requestId: 'doubao-image-legacy', prompt: '更换衣服，' } } }];
      window.fixtureInvoke = async (command, args) => {
        fixtureCalls.push({ command, args: structuredClone(args) });
        if (command === 'load_projects') return [{ id: 'project', name: '图片恢复测试', ratio: '16:9', resolution: '1920 × 1080', path: 'D:/fixture', state: '制作中', createdAt: '2026-10-20', updatedAt: '2026-10-20', format: '', duration: '', color: 'blue' }];
        if (command === 'load_api_keys') return {};
        if (command === 'load_ai_request_logs') return structuredClone(fixtureLogs);
        if (command === 'save_ai_request_log') { fixtureLogs = [structuredClone(args.entry), ...fixtureLogs.filter(item => item.id !== args.entry.id)]; return; }
        if (command === 'load_project_content') return structuredClone(fixtureContent);
        if (command === 'plan_project_images') return [];
        if (command === 'save_project_content') { fixtureContent = structuredClone(args.content); return; }
        if (command.startsWith('get_default_')) return 'D:/fixture';
        if (command === 'validate_edit_preview_cache_directory') return args.directory;
        if (command === 'read_image_attachment') return { dataUrl: fixtureImage, name: '原图', path: args.path };
        if (command === 'cache_generated_images') return [{ id: 'cached-original', originalPath: 'D:/fixture/assets/original.png', thumbnailPath: 'D:/fixture/assets/thumb.jpg', byteSize: 2048 }];
        if (command === 'generate_test_image') {
          const allMessages = [...fixtureContent.aiChat.messages, ...fixtureContent.aiChat.chatHistory.flatMap(chat => chat.messages)];
          if (args.input.requestId !== 'doubao-image-legacy' && !allMessages.some(message => message.doubaoImageRequestId === args.input.requestId && message.role === 'assistant')) throw Error(`发送结果尚未确认。豆包图片任务号：${args.input.requestId}。请继续查询原任务。`);
          if (window.holdRecovery) await new Promise(resolve => { window.releaseRecovery = resolve; });
          return [fixtureImage];
        }
        throw Error('Unexpected native call: ' + command);
      };
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.locator('.project-card').first().dblclick();
    await page.getByRole('button', { name: '查看 AI 请求日志' }).click();
    const dialog = page.getByRole('dialog', { name: '请求日志', exact: true });
    await page.evaluate(() => { window.holdRecovery = true; });
    await dialog.getByRole('button', { name: '同步图片到原对话', exact: true }).click();
    await page.waitForFunction(() => typeof window.releaseRecovery === 'function');
    // Recovery keeps navigation usable, survives dismissal, and cannot be
    // started again through another log entry or a freshly opened dialog.
    assert.equal(await dialog.getByRole('button', { name: /^API 请求/ }).isEnabled(), true);
    await dialog.getByRole('button', { name: /^API 请求/ }).click();
    const recoveryLogId = await page.evaluate(() => fixtureLogs.find(log => log.source.startsWith('恢复')).id);
    await dialog.locator(`[data-log-id="${recoveryLogId}"] .ai-request-log-select`).click();
    await dialog.locator('[data-log-id="original-log"] .ai-request-log-select').click();
    await dialog.getByLabel('关闭请求日志').click();
    await dialog.waitFor({ state: 'detached' });
    const recoveryCompose = page.locator('.ai-compose-box textarea');
    assert.equal(await recoveryCompose.isEnabled(), true);
    await recoveryCompose.fill('恢复期间仍可编辑的草稿');
    await page.getByRole('button', { name: '查看 AI 请求日志' }).click();
    await dialog.locator('[data-log-id="original-log"] .ai-request-log-select').click();
    assert.equal(await dialog.getByRole('button', { name: '同步图片到原对话', exact: true }).isEnabled(), false);
    assert.match(await dialog.locator('[data-log-id="original-log"]').innerText(), /恢复中/);
    assert.equal(await page.evaluate(() => fixtureCalls.filter(call => call.command === 'generate_test_image').length), 1);
    await dialog.getByLabel('关闭请求日志').click();
    await page.evaluate(() => { window.holdRecovery = false; window.releaseRecovery(); });
    await page.waitForFunction(() => fixtureContent.aiChat.messages.some(message => message.doubaoImageRequestId === 'doubao-image-legacy' && message.generatedImages?.length === 1));
    assert.equal(await recoveryCompose.inputValue(), '恢复期间仍可编辑的草稿');
    assert.equal(await dialog.count(), 0);
    assert.equal(await page.evaluate(() => fixtureContent.aiChat.messages.length), 2);
    assert.equal(await page.evaluate(() => fixtureContent.aiChat.messages.some(message => message.text.startsWith('请求失败'))), false);
    await page.getByRole('button', { name: '查看 AI 请求日志' }).click();
    await dialog.locator('[data-log-id="original-log"] .ai-request-log-select').click();
    await dialog.getByRole('button', { name: '同步图片到原对话', exact: true }).click();
    await page.waitForFunction(() => fixtureLogs.filter(log => log.source.startsWith('恢复')).length === 2 && fixtureLogs[0].status === 'success');
    assert.equal(await page.evaluate(() => fixtureContent.aiChat.messages.length), 2);
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.assets.length), 1);
    await dialog.getByLabel('关闭请求日志').click();
    const image = page.locator('.ai-message-image-grid.generated img');
    await image.waitFor(); await image.dblclick();
    await page.getByRole('dialog', { name: '素材预览与编辑', exact: true }).waitFor();
    await page.getByLabel('关闭素材编辑').click();
    const compose = page.locator('.ai-compose-box textarea');
    await compose.fill('第二个图片任务'); await compose.press('Enter');
    await page.locator('.ai-message.assistant').filter({ hasText: '请求失败' }).waitFor();
    const original = await page.evaluate(() => fixtureLogs.find(log => log.source === '右侧图片生成' && log.request.input.requestId !== 'doubao-image-legacy'));
    assert.equal(original.request.input.chatSessionId, 'original-chat');
    assert.ok(original.request.input.requestId.startsWith('doubao-image-'));
    assert.equal(await page.evaluate(id => fixtureContent.aiChat.messages.filter(message => message.doubaoImageRequestId === id).length, original.request.input.requestId), 2);
    await page.getByLabel('新建对话', { exact: true }).click();
    await page.getByRole('button', { name: '查看 AI 请求日志' }).click();
    await dialog.locator(`[data-log-id="${original.id}"] .ai-request-log-select`).click();
    await dialog.getByRole('button', { name: /^继续查询并下载任务/ }).click();
    await page.waitForFunction(() => fixtureContent.aiChat.chatHistory.find(chat => chat.id === 'original-chat')?.messages.filter(message => message.generatedImages?.length).length === 2);
    assert.equal(await page.evaluate(() => fixtureContent.aiChat.messages.length), 1);
    assert.equal(await page.evaluate(() => fixtureContent.aiChat.messages.some(message => message.generatedImages)), false);
    assert.equal(await page.evaluate(() => fixtureContent.aiChat.chatHistory[0].messages.some(message => message.text.startsWith('请求失败'))), false);
    await dialog.getByLabel('关闭请求日志').click();
    await page.getByLabel('历史对话', { exact: true }).click();
    await page.locator('.ai-history-open').filter({ hasText: '更换衣服，' }).click();
    assert.equal(await page.locator('.ai-message-image-grid.generated img').count(), 2);
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.locator('.project-card').first().dblclick();
    await page.waitForFunction(() => document.querySelectorAll('.ai-message-image-grid.generated img').length === 2);
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
});
