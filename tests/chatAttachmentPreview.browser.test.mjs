import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('./browser-playwright.cjs');

test('sent attachments open shared preview and edit the original version without replacing chat history', async () => {
  const bundle = await build({ entryPoints: ['src/main.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' }, plugins: [{ name: 'native-mock', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\// }, args => ({ path: args.path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: `export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const convertFileSrc=()=>window.fixtureImage;export const listen=async()=>()=>{};export const getCurrentWindow=()=>({onCloseRequested:async()=>()=>{},destroy:async()=>{}});export const open=async options=>{window.fixtureOpenOptions=options;return window.fixtureSelected??null};export const save=async()=>null;` }));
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
      localStorage.setItem('ai-director-settings', JSON.stringify({ autoSave: false, chatProviderCategory: 'agent', chatAiServiceId: 'deepseek', chatImageApiServiceId: 'image-doubao-web' }));
      const asset = (id, kind, file) => ({ id, kind, name: id, url: `D:/fixture/${file}`, localPath: `D:/fixture/${file}`, source: 'AI 生成', prompt: '' });
      window.fixtureContent = {
        outline: [{ id: 'chapter', title: '测试章节', description: '' }],
        aiChat: { activeChatId: 'chat', messages: [
          {role:'user',text:'发送时的图片',attachments:[{name:'发送的图片',kind:'image',path:'D:/fixture/original.png',dataUrl:fixtureImage,size:2048}]}, {role:'user',text:'本地图片',attachments:[{name:'本地图片',kind:'image',path:'D:/fixture/local.png',dataUrl:fixtureImage,size:2048}]}, {role:'user',text:'丢失图片',attachments:[{name:'丢失图片',kind:'image',path:'D:/fixture/missing.png',size:10}]}, { role: 'assistant', text: '生成的素材', generatedImages: ['https://example.com/original.png'], generatedAudio: { id: 'music', path: 'D:/fixture/music.mp3', name: '配乐', byteSize: 512, style: '', lyrics: '' }, generatedVideos: [{ localPath: 'D:/fixture/video.mp4', sourceUrl: 'https://example.com/video.mp4', contentType: 'video/mp4' }] }
        ], chatHistory: [] },
        mediaLibrary: { visualAssets: [{ id: 'character', name: '测试角色', category: 'character', description: '', createdAt: '2026-10-20' }], assets: [
          { ...asset('原图', 'image', 'thumbnail.jpg'), imageEdit:{sourceId:'原图',copyId:'previous-copy',operations:[{kind:'rotate'}],cursor:1}, originalPath: 'D:/fixture/original.png', originUrl: 'https://example.com/original.png', thumbnailPath: 'D:/fixture/thumbnail.jpg' },
          asset('配乐', 'audio', 'music.mp3'), asset('视频', 'video', 'video.mp4'), asset('第二张图片', 'image', 'second.png'),
          asset('另一段音频', 'audio', 'other.mp3'), asset('另一段视频', 'video', 'other.mp4')
        ] }
      };
      fixtureContent.mediaLibrary.assets[0].name = '同名角色';
      fixtureContent.mediaLibrary.assets.find(a=>a.id==='第二张图片').name = '同名角色';
      Object.assign(fixtureContent.mediaLibrary.visualAssets[0], {imageAssetId:'第二张图片',imageVersionIds:['原图','第二张图片']});
      window.fixtureInvoke = async (command, args) => {
        fixtureCalls.push({ command, args: structuredClone(args) });
        if (command === 'load_projects') return [{ id: 'project', name: '附件拖动测试', ratio: '16:9', resolution: '1920 × 1080', path: 'D:/fixture', state: '制作中', createdAt: '2026-10-20', updatedAt: '2026-10-20', format: '', duration: '', color: 'blue' }];
        if (command === 'load_api_keys') return {};
        if (command === 'load_ai_request_logs' || command === 'plan_project_images') return [];
        if (command === 'load_project_content') return structuredClone(fixtureContent);
        if (command === 'save_project_content') { fixtureContent = structuredClone(args.content); return; }
        if (command.startsWith('get_default_')) return 'D:/fixture';
        if (command === 'validate_edit_preview_cache_directory') return args.directory;
        if (command === 'read_image_attachment') { if(args.path==='D:/fixture/missing.png') throw Error('missing'); return { dataUrl: fixtureImage, byteSize: 2048 }; }
        if(command==='save_edit_screenshot') return {id:args.input.fileId,originalPath:'D:/fixture/edited.png',thumbnailPath:'D:/fixture/edited-thumb.png',byteSize:1024};
        if (command === 'read_chat_image_attachment') {
          if (args.path === 'D:/fixture/missing.png') throw Error('missing');
          if (window.holdImageRead) await new Promise(resolve => window.releaseImageRead = resolve);
          return { dataUrl: fixtureImage, byteSize: 2048 };
        }
        if (command === 'read_media_file_metadata' || command === 'read_video_attachment_metadata') {
          if (args.path.endsWith('无名.docx')) throw '无法读取文档：文件不存在';
          return { byteSize: 512 };
        }
        if (command === 'read_document_attachment') {
          if (args.path.endsWith('无名.docx')) throw '文档中没有可读取的文字。';
          return { byteSize: 128, text: '文档正文测试内容' };
        }
        throw Error('Unexpected native call: ' + command);
      };
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.locator('.project-card').first().dblclick();
    const composer=page.locator('.ai-compose-box textarea');
    await composer.fill('关闭弹窗后保留草稿');
    const sent=page.getByRole('img',{name:'发送的图片',exact:true});
    await sent.scrollIntoViewIfNeeded();
    const scroll=await page.locator('.ai-messages').evaluate(el=>el.scrollTop);
    const dialog=page.getByRole('dialog',{name:'素材预览与编辑',exact:true});
    await sent.dblclick();
    await dialog.waitFor();
    assert.equal(await dialog.locator('.image-workbench-title strong').innerText(),'发送的图片');
    assert.equal(await dialog.locator('.image-workbench-body.preview').count(),1);
    await page.waitForFunction(()=>document.querySelector('.image-workbench canvas')?.width===320);
    assert.equal(await dialog.locator('canvas').first().evaluate(el=>el.height),180,'existing edit rotation must not replace the sent original');
    assert.equal(await page.getByRole('dialog',{name:'图片预览',exact:true}).count(),0);
    assert.equal(await page.evaluate(()=>fixtureCalls.filter(c=>c.command==='read_image_attachment').at(-1).args.path),'D:/fixture/original.png');
    await dialog.getByRole('button',{name:'旋转',exact:true}).click();
    await page.waitForFunction(()=>fixtureContent.mediaLibrary.assets.some(a=>a.sourceAssetId==='原图'&&a.originalPath==='D:/fixture/edited.png'));
    assert.equal(await page.evaluate(()=>fixtureContent.mediaLibrary.assets.find(a=>a.id==='原图').originalPath),'D:/fixture/original.png');
    assert.equal(await page.evaluate(()=>fixtureContent.aiChat.messages[0].attachments[0].path),'D:/fixture/original.png');
    assert.equal(await page.evaluate(()=>fixtureContent.mediaLibrary.visualAssets[0].imageAssetId),'第二张图片');
    // Reopening the same attachment from the dock must reset to its raw image.
    await sent.dblclick();
    await page.waitForFunction(()=>document.querySelector('.image-workbench canvas')?.width===320);
    await dialog.getByLabel('关闭素材编辑').click();
    await sent.waitFor();
    assert.equal(await composer.inputValue(),'关闭弹窗后保留草稿');
    assert.ok(Math.abs(await page.locator('.ai-messages').evaluate(el=>el.scrollTop)-scroll)<4);
    await sent.dblclick();
    await dialog.waitFor();
    await page.waitForFunction(()=>document.querySelector('.image-workbench canvas')?.width===320);
    await dialog.getByLabel('关闭素材编辑').click();
    await page.getByRole('img',{name:'本地图片',exact:true}).dblclick();
    await dialog.waitFor();
    await page.waitForFunction(()=>document.querySelector('.image-workbench canvas')?.width===320);
    assert.equal(await dialog.locator('.image-workbench-title strong').innerText(),'本地图片');
    await dialog.getByRole('button',{name:'旋转',exact:true}).click();
    await page.waitForFunction(()=>fixtureContent.mediaLibrary.assets.some(a=>a.sourceAssetId==='image-D:/fixture/local.png'));
    await dialog.getByLabel('关闭素材编辑').click();
    await page.getByRole('img',{name:'丢失图片',exact:true}).dblclick();
    await page.waitForFunction(()=>fixtureAlerts.some(t=>t.includes('原文件已丢失')));
    assert.equal(await dialog.count(),0);
    assert.equal(await page.evaluate(()=>fixtureCalls.some(c=>/chat_with_model|generate_test_image|upload_ai_file/.test(c.command))),false);
    assert.equal(await page.locator('.ai-message').count(),4);
    assert.deepEqual(errors,[]);
    await sent.dblclick();
    await dialog.waitFor();
    await page.waitForFunction(()=>document.querySelector('.image-workbench canvas')?.width===320);
    await dialog.getByLabel('关闭素材编辑').click();
    await page.evaluate(() => { fixtureSelected = 'D:/fixture/笔记.docx'; });
    await page.getByRole('button', { name: /添加附件/ }).click();
    const filters = await page.evaluate(() => fixtureOpenOptions.filters);
    assert.ok(filters.some(filter => filter.name === '文档' && filter.extensions.includes('docx') && filter.extensions.includes('pdf')));
    assert.ok(filters[0].extensions.includes('png') && filters[0].extensions.includes('mp4') && filters[0].extensions.includes('mp3'));
    await page.getByText('笔记.docx', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => fixtureCalls.some(call => call.command === 'read_media_file_metadata' && call.args.path === 'D:/fixture/笔记.docx')), true);
    const count = await page.locator('.ai-attachment-chips > span').count();
    await page.evaluate(() => { fixtureSelected = 'D:/fixture/无名.docx'; });
    await page.locator('.ai-attachment-tool').click();
    await page.getByRole('alert').filter({ hasText: '无名.docx' }).waitFor();
    assert.match(await page.getByRole('alert').innerText(), /文件不存在/);
    assert.equal(await page.locator('.ai-attachment-chips > span').count(), count);
    await page.getByLabel('关闭附件提示').click();
    assert.equal(await page.getByRole('alert').count(), 0);
    await page.screenshot({path:'tmp/chat-attachment-shared-preview.png'});
  } finally { await browser?.close(); await new Promise(resolve=>server.close(resolve)); }
});
