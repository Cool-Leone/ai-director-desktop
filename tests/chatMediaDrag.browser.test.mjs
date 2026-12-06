import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('./browser-playwright.cjs');

test('generated and library media drag to attachments without sending, preserve drafts, deduplicate and enforce provider limits', async () => {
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
      const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180; canvas.getContext('2d').fillRect(0, 0, 320, 180); window.fixtureImage = canvas.toDataURL();
      window.__TAURI_INTERNALS__ = {}; window.fixtureCalls = []; window.fixtureAlerts = []; window.alert = message => fixtureAlerts.push(message);
      localStorage.setItem('ai-director-settings', JSON.stringify({ autoSave: false, chatProviderCategory: 'agent', chatAiServiceId: 'deepseek', chatImageApiServiceId: 'image-doubao-web', aiServices: [{ id: 'deepseek', name: '附件测试 API', baseUrl: 'https://fixture.test/v1', model: 'fixture', apiKey: 'fixture' }, { id: 'test-doubao-chat', name: '豆包网页版', baseUrl: 'https://www.doubao.com/chat/', model: '豆包·快速', apiKey: '', agentApiFormat: 'doubao-web-chat' }, { id: 'test-local-agent', name: '测试本地语言', baseUrl: 'http://127.0.0.1:7861/v1', model: 'qwen3.8-flash-next-q2_0', apiKey: '', localUnified: true, maxTokens: 4096 }] }));
      const asset = (id, kind, file) => ({ id, kind, name: id, url: `D:/fixture/${file}`, localPath: `D:/fixture/${file}`, source: 'AI 生成', prompt: '' });
      window.fixtureContent = {
        outline: [{ id: 'chapter', title: '测试章节', description: '' }],
        aiChat: { activeChatId: 'chat', messages: [
          { role: 'assistant', text: '生成的素材', generatedImages: ['https://example.com/original.png'], generatedAudio: { id: 'music', path: 'D:/fixture/music.mp3', name: '配乐', byteSize: 512, style: '', lyrics: '' }, generatedVideos: [{ localPath: 'D:/fixture/video.mp4', sourceUrl: 'https://example.com/video.mp4', contentType: 'video/mp4' }] }
        ], chatHistory: [] },
        mediaLibrary: { visualAssets: [{ id: 'character', name: '测试角色', category: 'character', description: '', createdAt: '2026-10-20' }], assets: [
          { ...asset('原图', 'image', 'thumbnail.jpg'), originalPath: 'D:/fixture/original.png', originUrl: 'https://example.com/original.png', thumbnailPath: 'D:/fixture/thumbnail.jpg' },
          asset('配乐', 'audio', 'music.mp3'), asset('视频', 'video', 'video.mp4'), asset('第二张图片', 'image', 'second.png'),
          asset('另一段音频', 'audio', 'other.mp3'), asset('另一段视频', 'video', 'other.mp4')
        ] }
      };
      window.fixtureInvoke = async (command, args) => {
        fixtureCalls.push({ command, args: structuredClone(args) });
        if (command === 'load_projects') return [{ id: 'project', name: '附件拖动测试', ratio: '16:9', resolution: '1920 × 1080', path: 'D:/fixture', state: '制作中', createdAt: '2026-10-20', updatedAt: '2026-10-20', format: '', duration: '', color: 'blue' }];
        if (command === 'load_api_keys') return {};
        if (command === 'load_ai_request_logs' || command === 'plan_project_images') return [];
        if (command === 'load_project_content') return structuredClone(fixtureContent);
        if (command === 'save_project_content') { fixtureContent = structuredClone(args.content); return; }
        if (command.startsWith('get_default_')) return 'D:/fixture';
        if (command === 'validate_edit_preview_cache_directory') return args.directory;
        if (command === 'read_image_attachment') return { dataUrl: fixtureImage, byteSize: 2048 };
        if (command === 'read_chat_image_attachment') {
          if (window.holdImageRead) await new Promise(resolve => window.releaseImageRead = resolve);
          return { dataUrl: fixtureImage, byteSize: 2048 };
        }
        if (command === 'read_media_file_metadata' || command === 'read_video_attachment_metadata') return { byteSize: 512 };
        throw Error('Unexpected native call: ' + command);
      };
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.locator('.project-card').first().dblclick();
    const composer = page.locator('.ai-compose-box textarea');
    const chips = page.locator('.ai-attachment-chips > span');
    const image = page.locator('.ai-generated-image-draggable');
    const audio = page.getByRole('button', { name: '拖动音频 配乐 到对话附件' });
    const video = page.getByRole('button', { name: '拖动视频 1 到对话附件' });
    await composer.fill('保留这段草稿，不要自动发送');
    async function dragToComposer(source, cancel = false) {
      await source.scrollIntoViewIfNeeded();
      const from = await source.boundingBox(); const to = await composer.boundingBox();
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down(); await page.mouse.move(to.x + 30, to.y + 30, { steps: 10 });
      assert.equal(await page.locator('.ai-input-wrap.library-pointer-drop-target').count(), 1);
      if (cancel) await page.keyboard.press('Escape');
      await page.mouse.up();
      assert.equal(await page.locator('.ai-input-wrap.library-pointer-drop-target').count(), 0);
    }
    await dragToComposer(image);
    await chips.locator('img').waitFor();
    assert.equal(await page.evaluate(() => fixtureCalls.find(call => call.command === 'read_chat_image_attachment').args.path), 'D:/fixture/original.png');
    await dragToComposer(image);
    assert.equal(await chips.count(), 1);
    await page.getByLabel('移除附件 原图', { exact: true }).click();
    await dragToComposer(image, true);
    assert.equal(await chips.count(), 0);
    await dragToComposer(audio);
    await page.locator('.attachment-audio').waitFor();
    await dragToComposer(video);
    await page.locator('.attachment-video').waitFor();
    assert.equal(await chips.count(), 2);
    assert.equal(await page.locator('.music-result audio[controls]').count(), 1);
    assert.equal(await page.locator('.ai-message-video-grid video[controls]').count(), 1);

    await page.getByRole('button', { name: '素材库', exact: true }).click();
    const categories = page.getByRole('group', { name: '素材分类筛选', exact: true });
    await categories.getByRole('button', { name: '对话', exact: true }).click();
    const card = name => page.locator('.media-library-card').filter({ has: page.locator('strong', { hasText: new RegExp(`^${name}$`) }) });
    // Same generated file through the library still deduplicates.
    await dragToComposer(card('配乐'));
    assert.equal(await chips.count(), 2);
    await categories.getByRole('button', { name: '全部', exact: true }).click();
    await card('另一段音频').click();
    await card('另一段视频').click({ modifiers: ['Control'] });
    await dragToComposer(card('另一段音频'));
    await page.waitForFunction(() => document.querySelectorAll('.ai-attachment-chips > span').length === 4);
    assert.equal(await page.locator('.attachment-audio').count(), 2);
    assert.equal(await page.locator('.attachment-video').count(), 2);
    // Queue imports while reading one image: neither rapid drop is lost.
    await page.evaluate(() => window.holdImageRead = true);
    await dragToComposer(image);
    await page.waitForFunction(() => !!window.releaseImageRead);
    await card('第二张图片').click();
    await dragToComposer(card('第二张图片'));
    await page.evaluate(() => { window.holdImageRead = false; window.releaseImageRead(); });
    await page.waitForFunction(() => document.querySelectorAll('.ai-attachment-chips > span').length === 6);
    assert.equal(await composer.inputValue(), '保留这段草稿，不要自动发送');
    assert.equal(await page.locator('.ai-message').count(), 1);
    assert.equal(await page.evaluate(() => fixtureCalls.some(call => /upload_ai_file|chat_with_model|generate_test_image|cache_generated/.test(call.command))), false);

    // The same image can still become a visual asset version using its original target.
    await page.getByRole('button', { name: 'AI生成', exact: true }).click();
    const visual = page.locator('[data-visual-asset-drop-id="character"]');
    await visual.waitFor(); await image.scrollIntoViewIfNeeded();
    const from = await image.boundingBox(); const to = await visual.boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2); await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
    assert.equal(await visual.evaluate(el => el.classList.contains('chat-image-drop-target')), true);
    await page.mouse.up();
    await page.waitForFunction(() => fixtureContent.mediaLibrary.visualAssets[0].imageVersionIds?.includes('原图'));
    assert.equal(await chips.count(), 6);

    // Existing image double-click still opens the shared editor.
    await image.dblclick();
    await page.getByRole('dialog', { name: '素材预览与编辑', exact: true }).waitFor();
    await page.getByLabel('关闭素材编辑').click();
    async function chooseAgent(name) {
      await page.getByRole('button', { name: /^对话 API，/ }).dblclick();
      await page.getByRole('menuitemradio').filter({ hasText: name }).click();
    }
    for (const name of ['豆包网页版', '测试本地语言']) {
      await chooseAgent(name);
      const before = await page.evaluate(() => fixtureAlerts.length);
      await dragToComposer(audio);
      await page.waitForFunction(count => fixtureAlerts.length > count, before);
      assert.match(await page.evaluate(() => fixtureAlerts.at(-1)), /暂不支持音视频附件/);
      assert.equal(await chips.count(), 6);
    }
    await page.getByRole('button', { name: /^图片 API，/ }).click();
    const before = await page.evaluate(() => fixtureAlerts.length);
    await dragToComposer(video);
    await page.waitForFunction(count => fixtureAlerts.length > count, before);
    assert.match(await page.evaluate(() => fixtureAlerts.at(-1)), /切换到 Agent API/);
    assert.equal(await composer.inputValue(), '保留这段草稿，不要自动发送');
    // A slow read must not add its attachment to a newly opened chat.
    await page.getByLabel('移除附件 原图', { exact: true }).click();
    await page.evaluate(() => { window.holdImageRead = true; window.releaseImageRead = null; });
    await dragToComposer(image);
    await page.waitForFunction(() => !!window.releaseImageRead);
    await page.getByLabel('新建对话', { exact: true }).click();
    await page.evaluate(() => { window.holdImageRead = false; window.releaseImageRead(); });
    await page.waitForFunction(() => document.querySelectorAll('.ai-message').length === 1 && !document.querySelector('.ai-generated-image-draggable'));
    assert.equal(await chips.count(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
});
