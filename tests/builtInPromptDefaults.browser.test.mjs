import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const { chromium } = require('./browser-playwright.cjs');
const empty = () => ({ version: 1, categories: { 故事表达: [], 仿古创新: [] } });

async function bundle(dev, defaults) {
  const result = await build({ entryPoints: ['src/main.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' }, define: { 'import.meta.env.DEV': String(dev) }, plugins: [{ name: 'prompt-default-fixture', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\// }, args => ({ path: args.path, namespace: 'native-mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'native-mock' }, () => ({ contents: `export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const convertFileSrc=path=>path;export const listen=async()=>()=>{};export const getCurrentWindow=()=>({onCloseRequested:async()=>()=>{}});export const open=async()=>null;export const save=async()=>null;` }));
    builder.onLoad({ filter: /builtInPromptDefaults\.json$/ }, () => ({ contents: JSON.stringify(defaults), loader: 'json' }));
    builder.onResolve({ filter: /\.txt\?raw$/ }, args => ({ path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')), namespace: 'raw' }));
    builder.onLoad({ filter: /.*/, namespace: 'raw' }, args => ({ contents: fs.readFileSync(args.path, 'utf8'), loader: 'text' }));
  } }] });
  return result.outputFiles[0].text;
}

test('desktop development saves and restores one template, preserves drafts, reports failures and ships saved defaults', { timeout: 120000 }, async () => {
  const browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.route('https://fixture.test/**', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
  async function mount(dev, defaults, stored = {}) {
    await page.goto('https://fixture.test/');
    await page.addStyleTag({ content: fs.readFileSync('src/styles.css', 'utf8') });
    await page.evaluate(({ defaults, stored }) => {
      localStorage.clear(); localStorage.setItem('ai-director-settings', JSON.stringify(stored));
      window.__TAURI_INTERNALS__ = {};
      window.fixtureDefaults = structuredClone(defaults); window.fixtureCalls = []; window.fixtureFail = false;
      window.fixtureInvoke = async (command, args) => {
        fixtureCalls.push({ command, args: structuredClone(args) });
        if (command === 'can_save_built_in_prompt_defaults') return true;
        if (command === 'save_built_in_prompt_default') {
          if (fixtureFail) throw Error('模拟只读文件');
          const templates = fixtureDefaults.categories[args.category];
          const template = { ...args.template, builtIn: true, defaultContent: args.template.content };
          const index = templates.findIndex(item => item.id === template.id);
          if (template.enabled) for (const item of templates) if (item.scopeId === template.scopeId) item.enabled = false;
          if (index < 0) templates.push(template); else templates[index] = template;
          return structuredClone(fixtureDefaults);
        }
        if (command === 'load_projects' || command === 'load_ai_request_logs') return [];
        if (command === 'load_api_keys') return {};
        if (/accounts$/.test(command)) return { accounts: [] };
        if (command.startsWith('get_default_')) return 'fixture';
        if (command === 'validate_edit_preview_cache_directory') return args.directory;
      };
    }, { defaults, stored });
    await page.addScriptTag({ content: await bundle(dev, defaults) });
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '工作流提示词', exact: true }).click();
  }
  const saveDefault = () => page.getByRole('button', { name: '保存为内置默认', exact: true });
  const text = () => page.getByRole('textbox', { name: '系统提示词内容', exact: true });
  const stage = name => page.locator('.prompt-category-tabs').getByRole('button', { name, exact: true }).click();
  const category = name => page.getByRole('button', { name, exact: true }).click();
  try {
    await mount(true, empty());
    await saveDefault().waitFor();
    await stage('故事框架'); await text().fill('其他未保存的框架'); await stage('对话');
    await text().fill('新的小说对话默认');
    const editorBeforeSave = await text().boundingBox();
    await saveDefault().click();
    await page.getByRole('status').filter({ hasText: '保存成功' }).waitFor();
    const editorAfterSave = await text().boundingBox();
    assert.equal(editorAfterSave.y, editorBeforeSave.y);
    assert.equal(editorAfterSave.height, editorBeforeSave.height);
    assert.equal(await page.locator('.prompt-template-content-title [role="status"]').innerText(), '保存成功');
    assert.equal(await page.getByRole('button', { name: '恢复默认', exact: true }).isDisabled(), true);
    await text().fill('临时修改');
    await page.getByRole('button', { name: '恢复默认', exact: true }).click();
    assert.equal(await text().inputValue(), '新的小说对话默认');
    await stage('故事框架'); assert.equal(await text().inputValue(), '其他未保存的框架');
    await stage('对话'); await category('学习与复刻'); await text().fill('新的学习默认'); await saveDefault().click();
    await page.getByRole('status').filter({ hasText: '保存成功' }).waitFor();
    await category('小说与影视'); assert.equal(await text().inputValue(), '新的小说对话默认');
    await page.evaluate(() => { window.fixtureFail = true; });
    await text().fill('失败不能覆盖默认'); await saveDefault().click();
    await page.locator('.prompt-template-content-title').getByRole('alert').filter({ hasText: '保存失败' }).waitFor();
    assert.match(await page.getByRole('alert').getAttribute('title'), /模拟只读文件/);
    await page.getByRole('button', { name: '恢复默认', exact: true }).click();
    assert.equal(await text().inputValue(), '新的小说对话默认');
    await page.evaluate(() => { window.fixtureFail = false; });
    await page.getByRole('button', { name: '新建提示词模板', exact: true }).click();
    await text().fill('自定义模板的内置默认'); await saveDefault().click();
    await page.getByRole('status').filter({ hasText: '保存成功' }).waitFor();
    assert.equal(await page.locator('.prompt-template-list > button.active .prompt-template-default-badge').count(), 1);
    const defaults = await page.evaluate(() => fixtureDefaults);
    assert.equal(defaults.categories.故事表达.length, 2);
    assert.equal(defaults.categories.仿古创新.length, 1);
    assert.equal(await page.evaluate(() => fixtureCalls.filter(call => call.command === 'save_built_in_prompt_default').every(call => call.args.template.scopeId === 'chat')), true);
    const rectangles = await page.locator('.prompt-template-default-actions button').evaluateAll(buttons => buttons.map(button => { const r = button.getBoundingClientRect(); return { left: r.left, right: r.right }; }));
    assert.ok(rectangles[0].right <= rectangles[1].left);
    await mount(false, defaults);
    assert.equal(await saveDefault().count(), 0);
    assert.equal(await text().inputValue(), '新的小说对话默认');
    await page.locator('.prompt-template-list > button').filter({ hasText: '新建提示词模板' }).click();
    assert.equal(await text().inputValue(), '自定义模板的内置默认');
    await category('学习与复刻'); assert.equal(await text().inputValue(), '新的学习默认');
    const legacy = { promptTemplates: [{ id: 'chat', scopeId: 'chat', name: '右侧 AI 对话', content: '用户的个人对话', defaultContent: '旧版默认', builtIn: true, enabled: true }], activePromptTemplateIds: { chat: 'chat' } };
    await mount(false, defaults, legacy);
    assert.equal(await text().inputValue(), '用户的个人对话');
    await page.getByRole('button', { name: '恢复默认', exact: true }).click();
    assert.equal(await text().inputValue(), '新的小说对话默认');
    const published = JSON.parse(fs.readFileSync('src/builtInPromptDefaults.json', 'utf8'));
    const chapter = published.categories['故事表达'].find(item => item.name === '全自动-正文');
    const oldChapter = { ...chapter, enabled: true, content: chapter.content, defaultContent: '旧版默认' };
    await mount(false, published, { promptTemplates: [oldChapter], activePromptTemplateIds: { 'chapter-content': chapter.id } });
    await stage('正文');
    await page.locator('.prompt-template-list > button').filter({ hasText: '全自动-正文' }).click();
    const migrated = await text().inputValue();
    assert.equal(migrated, oldChapter.content);
    assert.ok(!migrated.includes('唯一返回结构示例'));
    const edited = migrated + '\n我的创作要求。';
    await text().fill(edited);
    await page.getByRole('button', { name: '保存', exact: true }).click();
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('ai-director-settings')));
    await mount(false, published, saved);
    await stage('正文');
    await page.locator('.prompt-template-list > button').filter({ hasText: '全自动-正文' }).click();
    assert.equal(await text().inputValue(), edited);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
