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
  builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const convertFileSrc=path=>path;export const listen=async()=>()=>{};export const getCurrentWindow=()=>({onCloseRequested:async()=>()=>{},destroy:async()=>{}});export const open=async()=>null;export const save=async()=>null;' }));
  builder.onResolve({ filter: /\.txt\?raw$/ }, args => ({ path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')), namespace: 'raw' }));
  builder.onLoad({ filter: /.*/, namespace: 'raw' }, args => ({ contents: fs.readFileSync(args.path, 'utf8'), loader: 'text' }));
} }] });

test('chapter search filters without switching drafts, preserves selection on clear, and locates the original overview chapter', { timeout: 120000 }, async () => {
  const browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.route('https://fixture.test/**', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
    await page.goto('https://fixture.test/');
    await page.addStyleTag({ content: fs.readFileSync('src/styles.css', 'utf8') });
    await page.evaluate(() => {
      window.__TAURI_INTERNALS__ = {};
      window.fixtureContent = { creationCategory: '故事表达', outline: [
        { id: 'first', title: '第 121 章 - 第一次谈判', description: '谈判大纲', content: '谈判正文', script: '谈判脚本' },
        { id: 'selected', title: '第 129 章 - 不挂的匾', description: '牌匾大纲', content: '牌匾正文', script: '牌匾脚本' },
        { id: 'last', title: '第 130 章 - 他在查我们', description: '调查大纲', content: '调查正文', script: '调查脚本' },
      ] };
      window.fixtureInvoke = async (command, args) => {
        if (command === 'load_projects') return [{ id: 'project', name: '章节搜索测试', creationCategory: '故事表达', ratio: '16:9', resolution: '1920 × 1080', path: 'fixture', state: '草稿', createdAt: '2026-11-13', updatedAt: '2026-11-13', format: '', duration: '', color: 'blue' }];
        if (command === 'load_project_content') return structuredClone(fixtureContent);
        if (command === 'save_project_content') { fixtureContent = structuredClone(args.content); return; }
        if (command === 'plan_project_images' || command === 'load_ai_request_logs') return [];
        if (command === 'load_api_keys') return {};
        if (command.startsWith('get_default_')) return 'fixture';
        if (/^(get|refresh)_(doubao|deepseek)_accounts$/.test(command)) return { accounts: [] };
        return null;
      };
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.locator('.project-card').first().dblclick();
    const tabs = page.getByRole('navigation', { name: '创作阶段' });
    await tabs.getByRole('button', { name: '正文', exact: true }).click();
    const rows = page.locator('.chapter-outline-list .creative-outline-node');
    await rows.nth(1).click();
    const editor = page.getByRole('textbox', { name: '章节正文编辑器' });
    await editor.fill('刚刚编辑的牌匾正文');
    const search = page.getByRole('searchbox', { name: '搜索章节', exact: true });
    await search.fill('130');
    assert.equal(await rows.count(), 1);
    assert.match(await rows.first().innerText(), /他在查我们/);
    assert.equal(await editor.inputValue(), '刚刚编辑的牌匾正文');
    await search.fill('无匹配标题');
    assert.equal(await rows.count(), 0);
    await page.getByRole('status').filter({ hasText: '未找到匹配章节' }).waitFor();
    assert.equal(await editor.inputValue(), '刚刚编辑的牌匾正文');
    await page.getByRole('button', { name: '清空章节搜索' }).click();
    assert.equal(await rows.count(), 3);
    assert.match(await page.locator('.chapter-outline-list .creative-outline-node.active').innerText(), /129/);
    assert.equal(await search.evaluate(el => el === document.activeElement), true);
    await search.fill(' １２９ 匾 ');
    assert.equal(await rows.count(), 1);
    assert.match(await rows.innerText(), /不挂的匾/);
    await search.press('Escape');
    assert.equal(await rows.count(), 3);
    await search.fill('他在查');
    await rows.first().click();
    assert.equal(await editor.inputValue(), '调查正文');
    await tabs.getByRole('button', { name: '脚本', exact: true }).click();
    assert.equal(await search.inputValue(), '他在查');
    assert.equal(await rows.count(), 1);
    assert.equal(await page.getByRole('textbox', { name: '章节脚本编辑器' }).inputValue(), '调查脚本');
    await tabs.getByRole('button', { name: '大纲', exact: true }).click();
    await page.getByRole('button', { name: '汇总全部章节' }).click();
    await rows.first().click();
    const overview = page.getByRole('textbox', { name: '全部章节大纲编辑器' });
    assert.equal(await overview.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), '【章节 3｜');
    await page.getByRole('button', { name: '返回单章', exact: true }).click();
    await tabs.getByRole('button', { name: '正文', exact: true }).click();
    await page.getByRole('button', { name: '清空章节搜索' }).click();
    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      const layout = await page.locator('.chapter-outline-heading').evaluate(el => {
        const search = el.querySelector('.chapter-search').getBoundingClientRect();
        return { searchWidth: search.width, childCount: el.children.length, overflow: el.scrollWidth > el.clientWidth };
      });
      assert.ok(layout.searchWidth >= 100, JSON.stringify(layout));
      assert.equal(layout.childCount, 1);
      assert.equal(layout.overflow, false);
      const panels = await page.locator('.chapter-editor').evaluate(el => {
        const [sidebar, content] = [...el.children].map(child => child.getBoundingClientRect());
        return { radius: getComputedStyle(el.children[0]).borderRadius, gap: content.left - sidebar.right };
      });
      assert.equal(panels.radius, '6px');
      assert.equal(Math.round(panels.gap), 6);
      if (process.env.AIDY_CAPTURE_CHAPTER_SEARCH) await page.screenshot({ path: `tmp/chapter-search-${theme}.png` });
    }
    await rows.first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: '重命名' }).click();
    const rename = page.getByRole('textbox', { name: '章节名称' });
    await rename.fill('已修改章节');
    await rename.press('Escape');
    assert.match(await rows.first().innerText(), /第一次谈判/);
    await rows.first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: '重命名' }).click();
    await rename.fill('已修改章节');
    await rename.press('Enter');
    assert.match(await rows.first().innerText(), /已修改章节/);
    await rows.first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: '在下方新增章节' }).click();
    await rename.fill('插入章节');
    await rename.press('Enter');
    assert.equal(await rows.count(), 4);
    assert.match(await rows.nth(1).innerText(), /插入章节/);
    await rows.first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: '删除章节' }).click();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await rows.count(), 4);
    await page.getByRole('menuitem', { name: '删除章节' }).click();
    await page.getByRole('button', { name: '确认删除' }).click();
    assert.equal(await rows.count(), 3);
    assert.match(await page.locator('.chapter-outline-list .creative-outline-node.active').innerText(), /插入章节/);
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: 'AI生成', exact: true }).click();
    const visualRows = page.locator('#visual-chapter-list .visual-chapter-node');
    await visualRows.first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: '重命名' }).click();
    await rename.fill('视觉章节');
    await rename.press('Enter');
    assert.match(await visualRows.first().innerText(), /视觉章节/);
    await visualRows.first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: '在下方新增章节' }).click();
    await rename.fill('视觉新增');
    await rename.press('Enter');
    assert.match(await visualRows.nth(1).innerText(), /视觉新增/);
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: '剧本', exact: true }).click();
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('visual chapter list reveals the selected chapter after switching views and clearing search', { timeout: 120000 }, async () => {
  const browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.route('https://fixture.test/**', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
    await page.goto('https://fixture.test/');
    await page.addStyleTag({ content: fs.readFileSync('src/styles.css', 'utf8') });
    await page.evaluate(() => {
      window.__TAURI_INTERNALS__ = {};
      window.fixtureContent = { creationCategory: '故事表达', outline: Array.from({ length: 221 }, (_, i) => ({ id: `chapter-${i + 1}`, title: `第 ${i + 1} 章 - 章节`, description: '', content: `正文 ${i + 1}`, script: `脚本 ${i + 1}` })) };
      window.fixtureInvoke = async (command, args) => {
        if (command === 'load_projects') return [{ id: 'project', name: '章节定位测试', creationCategory: '故事表达', ratio: '16:9', resolution: '1920 × 1080', path: 'fixture', state: '草稿', createdAt: '2026-11-13', updatedAt: '2026-11-13', format: '', duration: '', color: 'blue' }];
        if (command === 'load_project_content') return structuredClone(fixtureContent);
        if (command === 'save_project_content') { fixtureContent = structuredClone(args.content); return; }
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
    await page.locator('.chapter-outline-list .creative-outline-node').last().click();
    const workflow = page.getByRole('navigation', { name: '项目工作流' });
    await workflow.getByRole('button', { name: 'AI生成', exact: true }).click();
    const list = page.locator('#visual-chapter-list');
    const active = list.locator('.visual-chapter-node.active');
    const assertVisible = async () => {
      assert.match(await active.innerText(), /第 221 章/);
      const bounds = await active.evaluate(el => {
        const item = el.getBoundingClientRect(), list = el.parentElement.getBoundingClientRect();
        return { top: item.top - list.top, bottom: list.bottom - item.bottom };
      });
      assert.ok(bounds.top >= -1 && bounds.bottom >= -1, JSON.stringify(bounds));
    };
    await assertVisible();
    assert.equal(await page.getByRole('textbox', { name: '章节脚本编辑器' }).inputValue(), '脚本 221');
    const editor = page.locator('.visual-prompt-editor');
    const paddingBefore = await editor.evaluate(el => parseFloat(el.style.getPropertyValue('--visual-chapter-list-padding')) || 0);
    await editor.evaluate(el => el.classList.add('chapter-measure-test'));
    await page.waitForTimeout(200);
    const paddingAfter = await editor.evaluate(el => parseFloat(el.style.getPropertyValue('--visual-chapter-list-padding')) || 0);
    assert.ok(Math.abs(paddingAfter - paddingBefore) < 2, `padding changed from ${paddingBefore} to ${paddingAfter}`);
    await assertVisible();
    const search = page.getByRole('searchbox', { name: '搜索章节', exact: true });
    await search.fill('28');
    assert.equal(await active.count(), 0);
    await search.fill('');
    await assertVisible();
    await list.evaluate(el => { el.scrollTop = 0; });
    await page.getByRole('group', { name: '面板显示' }).getByRole('button', { name: '章节', exact: true }).click();
    await page.getByRole('group', { name: '面板显示' }).getByRole('button', { name: '章节', exact: true }).click();
    await assertVisible();
  } finally { await browser.close(); }
});
