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
  builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: `export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const convertFileSrc=path=>path;export const listen=async()=>()=>{};export const getCurrentWindow=()=>({onCloseRequested:async handler=>{window.closeHandler=handler;return()=>{};},destroy:async()=>{window.destroyCount++;}});export const open=async()=>null;export const save=async()=>null;` }));
  builder.onResolve({ filter: /\.txt\?raw$/ }, args => ({ path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')), namespace: 'raw' }));
  builder.onLoad({ filter: /.*/, namespace: 'raw' }, args => ({ contents: fs.readFileSync(args.path, 'utf8'), loader: 'text' }));
} }] });

test('failed saves keep drafts, show return and close errors, and permit retry without losing edits', { timeout: 120000 }, async () => {
  const browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.route('https://fixture.test/**', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
    await page.goto('https://fixture.test/');
    await page.addStyleTag({ content: fs.readFileSync('src/styles.css', 'utf8') });
    await page.evaluate(() => {
      window.__TAURI_INTERNALS__ = {}; window.destroyCount = 0; window.preventedCount = 0;
      // Regression: navigation must not depend on a native alert permission.
      window.alert = () => { throw Error('Native alert unavailable'); };
      window.fixtureContent = { creationCategory: '故事表达', outline: [{ id: 'chapter', title: '第一章', description: '', content: '原正文' }] };
      localStorage.setItem('ai-director-settings', JSON.stringify({ autoSave: true }));
      window.fixtureInvoke = async (command, args) => {
        if (command === 'load_projects') return [{ id: 'project', name: '保存测试', creationCategory: '故事表达', ratio: '16:9', resolution: '1920 × 1080', path: 'fixture', state: '制作中', createdAt: '2026-11-17', updatedAt: '2026-11-17', format: '', duration: '', color: 'blue' }];
        if (command === 'load_project_content') return structuredClone(fixtureContent);
        if (command === 'save_project_content') {
          if (window.failSave) throw Error('无法创建保存临时文件 fixture/project-content.tmp：拒绝访问。(os error 5)');
          fixtureContent = structuredClone(args.content); return;
        }
        if (command === 'plan_project_images' || command === 'load_ai_request_logs') return [];
        if (command === 'load_api_keys') return {};
        if (command.startsWith('get_default_')) return 'fixture';
        if (/^(get|refresh)_(doubao|deepseek)_accounts$/.test(command)) return { accounts: [] };
        return null;
      };
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.locator('.project-card').first().dblclick();
    await page.getByRole('navigation', { name: '创作阶段' }).getByRole('button', { name: '正文', exact: true }).click();
    await page.locator('.chapter-outline-list .creative-outline-node').first().click();
    const editor = page.getByRole('textbox', { name: '章节正文编辑器' });
    await page.evaluate(() => { window.failSave = true; });
    await editor.fill('必须保留的最新正文');
    // Test from a different workspace too: the error belongs to the whole project.
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: '剪辑', exact: true }).click();
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    const alert = page.getByRole('alert').filter({ hasText: '无法返回项目' });
    await alert.waitFor();
    assert.match(await alert.innerText(), /拒绝访问/);
    assert.equal(await page.locator('.workspace-shell').count(), 1);
    assert.equal(await page.evaluate(() => fixtureContent.outline[0].content), '原正文');
    await page.evaluate(() => { window.failSave = false; });
    await page.getByRole('button', { name: '重试保存', exact: true }).click();
    await page.waitForFunction(() => fixtureContent.outline[0].content === '必须保留的最新正文');
    await alert.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.locator('.project-card').first().waitFor();
    await page.locator('.project-card').first().dblclick();
    await page.getByRole('navigation', { name: '创作阶段' }).getByRole('button', { name: '正文', exact: true }).click();
    await page.locator('.chapter-outline-list .creative-outline-node').first().click();
    assert.equal(await editor.inputValue(), '必须保留的最新正文');
    await page.evaluate(() => { window.failSave = true; });
    await editor.fill('关闭前的新编辑');
    await page.evaluate(() => closeHandler({ preventDefault() { window.preventedCount++; } }));
    await page.getByRole('alert').filter({ hasText: '窗口已保持打开' }).waitFor();
    assert.equal(await page.evaluate(() => destroyCount), 0);
    assert.equal(await editor.inputValue(), '关闭前的新编辑');
    await page.evaluate(() => { window.failSave = false; });
    await page.evaluate(() => closeHandler({ preventDefault() { window.preventedCount++; } }));
    assert.equal(await page.evaluate(() => destroyCount), 1);
    assert.equal(await page.evaluate(() => fixtureContent.outline[0].content), '关闭前的新编辑');
    assert.equal(await page.evaluate(() => preventedCount), 2);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
