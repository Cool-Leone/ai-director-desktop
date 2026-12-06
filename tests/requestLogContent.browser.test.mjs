import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('./browser-playwright.cjs');

test('web generation logs separate the sent prompt, local snapshot and recovery parameters without changing the saved request', async () => {
  const bundle = await build({ entryPoints: ['tests/requestLog.fixture.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic', plugins: [{ name: 'log-content-fixture', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\/api\/(core|event)$/ }, args => ({ path: args.path, namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `export async function invoke(){return {ready:false}};export async function listen(){return ()=>{}};` }));
  } }] });
  const browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.setContent('<div id="root"></div>');
    await page.addStyleTag({ content: fs.readFileSync('src/styles.css', 'utf8') });
    const prompt = '【任务要求】\n根据主题重新生成框架。\n\n【输入内容】\n主题：寻找失落古城';
    const snapshot = { workName: '古城', framework: '旧框架：主角留在故乡', frameworkSections: { coreSeed: '旧核心种子' } };
    const entries = ['doubao', 'deepseek'].map(provider => ({
      id: provider, source: `${provider}故事框架生成`, provider, command: `chat_${provider}_web`, model: '网页对话',
      baseUrl: provider === 'doubao' ? 'https://www.doubao.com/chat/' : 'https://chat.deepseek.com/',
      createdAt: '12:00:00', startedAtTick: 0, status: 'success',
      request: { input: { requestId: `request-${provider}`, prompt, generation: {
        command: 'generate_framework', source: '故事框架生成', input: { coreIdea: '寻找失落古城', config: { apiKey: 'secret-fixture' } }, snapshot: JSON.stringify(snapshot),
      } } },
    }));
    await page.evaluate(entries => {
      window.entries = entries; window.tasks = []; window.records = {};
      window.originalEntries = JSON.stringify(entries);
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.copiedContent = text; } } });
    }, entries);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.getByRole('button', { name: /API 请求/ }).click();
    for (const provider of ['doubao', 'deepseek']) {
      await page.locator(`[data-log-id="${provider}"] .ai-request-log-select`).click();
      const actual = page.getByRole('region', { name: '实际发送的提示词', exact: true });
      assert.match(await actual.innerText(), /实际发送内容/);
      assert.equal(await actual.locator('pre').innerText(), prompt);
      assert.doesNotMatch(await actual.innerText(), /旧框架|旧核心种子|snapshot/);
      await actual.getByRole('button', { name: '复制提示词', exact: true }).click();
      assert.equal(await page.evaluate(() => copiedContent), prompt);

      const local = page.getByRole('region', { name: '本地校验快照', exact: true });
      assert.match(await local.innerText(), /仅保存在本地 · 不发送给模型/);
      assert.match(await local.innerText(), /避免返回结果覆盖你的修改/);
      assert.equal(await local.locator('details').getAttribute('open'), null);
      assert.equal(await local.locator('pre').isVisible(), false);
      await local.locator('summary').click();
      assert.deepEqual(JSON.parse(await local.locator('pre').innerText()), snapshot);
      await local.getByRole('button', { name: '复制快照', exact: true }).click();
      assert.deepEqual(JSON.parse(await page.evaluate(() => copiedContent)), snapshot);

      const record = page.locator('details').filter({ has: page.locator('summary', { hasText: /^本地任务记录 JSON$/ }) });
      await record.locator('summary').click();
      const displayed = JSON.parse(await record.locator('pre').innerText());
      assert.equal(displayed.input.generation.snapshot, undefined);
      assert.equal(displayed.input.generation.input.config.apiKey, '[已隐藏]');
      assert.doesNotMatch(await record.innerText(), /旧框架|secret-fixture/);
      await record.getByRole('button', { name: '复制 JSON', exact: true }).click();
      assert.deepEqual(JSON.parse(await page.evaluate(() => copiedContent)), displayed);
      assert.equal(await page.evaluate(() => JSON.stringify(entries) === originalEntries), true);
    }
    await page.locator('details[open]').evaluateAll(elements => elements.forEach(element => element.removeAttribute('open')));
    await page.locator('.ai-request-log-detail').evaluate(element => element.scrollTop = 0);
    fs.mkdirSync('tmp', { recursive: true });
    await page.screenshot({ path: 'tmp/request-log-content-dark.png' });
    await page.evaluate(() => document.documentElement.dataset.theme = 'light');
    await page.screenshot({ path: 'tmp/request-log-content-light.png' });

    // Legacy snapshots can be plain text, or absent; switching entries must reset their disclosure.
    for (const [id, snapshotValue] of [['legacy-snapshot', '旧版纯文本快照'], ['no-snapshot', undefined]]) {
      const entry = structuredClone(entries[0]); entry.id = id; entry.source = id; entry.request.input.generation.snapshot = snapshotValue;
      await page.evaluate(entry => addApi(entry), entry);
      await page.locator(`[data-log-id="${id}"] .ai-request-log-select`).click();
      if (snapshotValue !== undefined) {
        const local = page.getByRole('region', { name: '本地校验快照', exact: true });
        assert.equal(await local.locator('pre').isVisible(), false);
        await local.locator('summary').click();
        assert.equal(await local.locator('pre').innerText(), snapshotValue);
      } else assert.equal(await page.getByRole('region', { name: '本地校验快照', exact: true }).count(), 0);
    }
    const generic = { ...entries[0], id: 'generic', source: '普通 API 请求', command: 'generate_test_image', request: { input: { prompt: '原始图片提示词', config: { apiKey: 'generic-secret' } } } };
    await page.evaluate(entry => addApi(entry), generic);
    await page.locator('[data-log-id="generic"] .ai-request-log-select').click();
    assert.equal(await page.getByRole('region', { name: '本地校验快照', exact: true }).count(), 0);
    await page.locator('summary', { hasText: /^原始 JSON$/ }).click();
    assert.doesNotMatch(await page.locator('.ai-request-log-detail').innerText(), /generic-secret/);
    assert.equal(await page.locator('.ai-request-log-prompt').innerText(), '原始图片提示词');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
