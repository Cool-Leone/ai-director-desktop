import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const require = createRequire(import.meta.url);
const { chromium } = require('./browser-playwright.cjs');
const bundle = await build({ entryPoints: ['src/main.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' }, plugins: [{ name: 'native-mock', setup(builder) {
  builder.onResolve({ filter: /^@tauri-apps\// }, args => ({ path: args.path, namespace: 'mock' }));
  builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: `export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const convertFileSrc=path=>path;export const listen=async()=>()=>{};export const getCurrentWindow=()=>({onCloseRequested:async()=>()=>{},destroy:async()=>{}});export const open=async()=>null;export const save=async(options)=>{window.saveOptions=options;window.saveCount++;return window.savePath;};` }));
  builder.onResolve({ filter: /\.txt\?raw$/ }, args => ({ path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')), namespace: 'raw' }));
  builder.onLoad({ filter: /.*/, namespace: 'raw' }, args => ({ contents: fs.readFileSync(args.path, 'utf8'), loader: 'text' }));
} }] });

test('chapter menus export latest chapters, respect cancellation and keep project export on home cards', { timeout: 120000 }, async () => {
  const browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.route('https://fixture.test/**', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
    await page.goto('https://fixture.test/');
    await page.addStyleTag({ content: fs.readFileSync('src/styles.css', 'utf8') });
    await page.evaluate(() => {
      window.__TAURI_INTERNALS__ = {}; window.calls = []; window.alerts = []; window.saveCount = 0; window.savePath = 'C:/exports/test.docx';
      window.alert = message => alerts.push(message);
      window.fixtureContent = { creationCategory: '故事表达', outline: [
        { id: 'last', title: '第九章 尾声', description: '', content: '正文九', script: '脚本九' },
        { id: 'empty', title: '空章节', description: '', content: '', script: '脚本中间' },
        { id: 'first', title: '第二章 初遇', description: '', content: '正文二', script: '' },
      ] };
      localStorage.setItem('ai-director-settings', JSON.stringify({ autoSave: true }));
      window.fixtureInvoke = async (command, args) => {
        calls.push({ command, args: structuredClone(args) });
        if (command === 'load_projects') return [{ id: 'project', name: '示例项目', creationCategory: '故事表达', ratio: '16:9', resolution: '1920 × 1080', path: 'fixture', state: '制作中', createdAt: '2026-10-26', updatedAt: '2026-10-26', format: '', duration: '', color: 'blue' }];
        if (command === 'load_project_content') return structuredClone(fixtureContent);
        if (command === 'save_project_content') { if (window.blockSave) await new Promise(resolve => { window.finishSave = resolve; }); fixtureContent = structuredClone(args.content); return; }
        if (command === 'export_chapter_document') { if (window.exportFail) throw Error('文件被占用'); return; }
        if (command === 'export_project') return { bundledFiles: 0, missingFiles: [] };
        if (command === 'plan_project_images' || command === 'load_ai_request_logs') return [];
        if (command === 'load_api_keys') return {};
        if (command.startsWith('get_default_')) return 'fixture';
        if (/^(get|refresh)_(doubao|deepseek)_accounts$/.test(command)) return { accounts: [] };
        return null;
      };
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.locator('.project-card').first().waitFor();
    assert.deepEqual(await page.evaluate(() => {
      const fire = element => {
        const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
        element.dispatchEvent(event);
        return event.defaultPrevented;
      };
      const editable = document.createElement('div');
      editable.contentEditable = 'true';
      editable.innerHTML = '<span>text</span>';
      document.body.append(editable);
      const result = [fire(document.body), fire(document.querySelector('.project-card')), fire(document.querySelector('.toolbar-search input')), fire(editable.firstElementChild)];
      editable.remove();
      return result;
    }), [true, true, false, false]);
    await page.locator('.project-card').first().dblclick();
    const tabs = page.getByRole('navigation', { name: '创作阶段' });
    const bodyTab = tabs.getByRole('button', { name: '正文', exact: true });
    const scriptTab = tabs.getByRole('button', { name: '脚本', exact: true });
    assert.equal(await page.locator('.workspace-topbar').getByRole('button', { name: '导出项目', exact: true }).count(), 0);
    await bodyTab.click();
    await page.locator('.chapter-outline-list .creative-outline-node').first().click();
    const editor = page.getByRole('textbox', { name: '章节正文编辑器' });
    await editor.fill('最新正文，尚未完成自动保存\n\n**重点**');
    await page.evaluate(() => { window.blockSave = true; });
    await scriptTab.click({ button: 'right' });
    assert.match(await bodyTab.getAttribute('class'), /active/);
    await page.keyboard.press('Escape');
    await bodyTab.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '导出全部正文（Word）', exact: true }).click();
    await page.waitForFunction(() => alerts.some(message => message.includes('正文已导出')));
    const body = await page.evaluate(() => calls.find(call => call.command === 'export_chapter_document').args);
    assert.ok(body.documentXml.includes('最新正文，尚未完成自动保存'));
    assert.ok(body.documentXml.indexOf('第九章 尾声') < body.documentXml.indexOf('第二章 初遇'));
    assert.ok(!body.documentXml.includes('脚本九'));
    assert.ok(await page.evaluate(() => alerts.some(message => message.includes('已导出 2 章，跳过 1 个空章节'))));
    assert.equal(await page.evaluate(() => saveOptions.defaultPath), '示例项目_正文.docx');

    await scriptTab.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '导出全部脚本（Word）', exact: true }).click();
    await page.waitForFunction(() => calls.filter(call => call.command === 'export_chapter_document').length === 2);
    const script = await page.evaluate(() => calls.filter(call => call.command === 'export_chapter_document')[1].args);
    assert.ok(script.documentXml.includes('脚本九')); assert.ok(script.documentXml.includes('脚本中间'));
    assert.ok(!script.documentXml.includes('最新正文'));
    assert.equal(await page.evaluate(() => saveOptions.defaultPath), '示例项目_脚本.docx');

    await page.evaluate(() => { window.savePath = null; });
    await bodyTab.focus(); await page.keyboard.press('Shift+F10');
    await page.getByRole('menuitem', { name: '导出全部正文（Word）', exact: true }).click();
    assert.equal(await page.evaluate(() => calls.filter(call => call.command === 'export_chapter_document').length), 2);

    await page.evaluate(() => { window.savePath = 'C:/exports/failed.docx'; window.exportFail = true; });
    await bodyTab.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '导出全部正文（Word）', exact: true }).click();
    await page.waitForFunction(() => alerts.some(message => message.includes('导出正文失败：Error: 文件被占用')));
    await page.evaluate(() => { window.blockSave = false; window.finishSave?.(); });

    for (const index of [0, 2]) {
      await page.locator('.chapter-outline-list .creative-outline-node').nth(index).click();
      await editor.fill('');
    }
    const dialogsBefore = await page.evaluate(() => saveCount);
    await bodyTab.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '导出全部正文（Word）', exact: true }).click();
    await page.waitForFunction(() => alerts.includes('暂无可导出的正文内容。'));
    assert.equal(await page.evaluate(() => saveCount), dialogsBefore);
    // The native text editor menu remains available.
    assert.equal(await editor.evaluate(element => {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      element.dispatchEvent(event); return event.defaultPrevented;
    }), false);
    await page.evaluate(() => { window.savePath = 'C:/exports/project.aidy'; });
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.locator('.project-card').first().getByRole('button', { name: '导出项目', exact: true }).click();
    await page.waitForFunction(() => calls.some(call => call.command === 'export_project'));
    assert.equal(await page.evaluate(() => saveOptions.defaultPath), '示例项目.aidy');
    assert.ok(await page.evaluate(() => fixtureContent.outline.every(node => !node.content)));
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
