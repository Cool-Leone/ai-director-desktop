import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('./browser-playwright.cjs');

test('DeepSeek API becomes a removable custom provider; credentials survive upgrades and deletion survives reload', async () => {
  const bundle = await build({ entryPoints: ['src/main.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' }, plugins: [{ name: 'native-fixture', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\// }, args => ({ path: args.path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: `export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const convertFileSrc=path=>path;export const listen=async()=>()=>{};export const getCurrentWindow=()=>({onCloseRequested:async()=>()=>{},destroy:async()=>{}});export const open=async()=>null;export const save=async()=>null;` }));
    builder.onResolve({ filter: /\.txt\?raw$/ }, args => ({ path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')), namespace: 'raw' }));
    builder.onLoad({ filter: /.*/, namespace: 'raw' }, args => ({ contents: fs.readFileSync(args.path, 'utf8'), loader: 'text' }));
  } }] });
  const browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1100 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('https://fixture.test/**', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
    await page.addInitScript(() => {
      window.__TAURI_INTERNALS__ = {};
      window.fixtureCalls = [];
      window.confirm = () => true;
      window.alert = message => { throw Error(message); };
      window.fixtureInvoke = async (command, args) => {
        fixtureCalls.push({ command, args });
        if (command === 'load_api_keys') return JSON.parse(localStorage.getItem('fixture-keys') ?? '{}');
        if (command === 'save_api_keys') { localStorage.setItem('fixture-keys', JSON.stringify(args.keys)); return; }
        if (command === 'load_projects' || command === 'load_ai_request_logs') return [];
        if (command.startsWith('get_default_')) return 'fixture-only';
        if (command === 'validate_edit_preview_cache_directory') return args.directory;
        if (command === 'chat_with_model') return '连接成功';
        if (command === 'run_logged_ai_generation') { fixtureCalls.push({ command: 'chat_with_model', args: { input: args.input } }); return '连接成功'; }
        if (command === 'save_ai_request_log') return;
        if (command === 'get_deepseek_accounts' || command === 'get_doubao_accounts' || command === 'refresh_doubao_accounts') return { accounts: [] };
        throw Error('Unexpected fixture command: ' + command);
      };
    });
    const mount = async () => {
      await page.goto('https://fixture.test/');
      await page.addStyleTag({ content: fs.readFileSync('src/styles.css', 'utf8') });
      await page.evaluate(bundle.outputFiles[0].text);
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('button', { name: 'AI 服务', exact: true }).click();
    };
    const row = name => page.locator('.ai-service-list').getByRole('button', { name, exact: true });
    const save = async () => {
      await page.locator('.settings-overlay').getByRole('button', { name: '保存', exact: true }).click();
      await page.locator('.settings-overlay').waitFor({ state: 'detached' });
      return page.evaluate(() => JSON.parse(localStorage.getItem('ai-director-settings')));
    };
    await mount();
    assert.equal(await row('DeepSeek').count(), 0, 'fresh install has no API preset');
    assert.equal(await row('DeepSeek 网页版').count(), 0);
    assert.equal(await row('豆包网页版').count(), 0, 'retired doubao web agent preset is gone');
    assert.equal(await page.locator('.ai-reply-length').count(), 0);
    await save();

    await page.evaluate(() => localStorage.setItem('ai-director-settings', JSON.stringify({ aiServices: [{ id: 'agent-deepseek-web', name: 'DeepSeek web', baseUrl: 'https://chat.deepseek.com/', model: 'web', apiKey: '', agentApiFormat: 'deepseek-web-chat' }, { id: 'kept-api', name: '保留 API', baseUrl: 'https://api.example.test/v1', model: 'kept', apiKey: 'kept-key' }], activeAiServiceId: 'agent-deepseek-web', activeProviderCategory: 'agent', activeProviderId: 'agent-deepseek-web', chatProviderCategory: 'agent', chatAiServiceId: 'agent-deepseek-web' })));
    await mount();
    const migrated = await save();
    assert.equal(migrated.aiServices.some(service => service.id === 'agent-deepseek-web'), false);
    for (const field of ['activeAiServiceId', 'chatAiServiceId', 'activeProviderId']) assert.equal(migrated[field], 'kept-api');

    const legacy = { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'saved-custom-model', apiKey: '', maxTokens: 4096 };
    await page.evaluate(legacy => {
      localStorage.setItem('ai-director-settings', JSON.stringify({ aiServices: [legacy], activeAiServiceId: 'deepseek', activeProviderCategory: 'agent', activeProviderId: 'deepseek', chatProviderCategory: 'agent', chatAiServiceId: 'deepseek' }));
      localStorage.setItem('fixture-keys', JSON.stringify({ deepseek: 'saved-fixture-key' }));
    }, legacy);
    await mount();
    assert.equal(await row('DeepSeek').count(), 1, 'existing API configuration retained');
    assert.equal(await row('DeepSeek').getAttribute('class'), 'active');
    assert.equal(await page.locator('.ai-service-fields input[type=password]').inputValue(), 'saved-fixture-key');
    assert.equal(await page.getByRole('button', { name: '恢复默认', exact: true }).count(), 0, 'custom provider has no preset reset');
    assert.equal(await page.getByRole('button', { name: '删除服务商 DeepSeek', exact: true }).count(), 1);
    assert.equal(await page.locator('.ai-reply-length').count(), 0, 'cloud API has no local reply limit control');
    await page.getByRole('button', { name: '测试连接', exact: true }).click();
    await page.waitForFunction(() => fixtureCalls.some(call => call.command === 'chat_with_model'));
    assert.equal(await page.evaluate(() => Object.hasOwn(fixtureCalls.find(call => call.command === 'chat_with_model').args.input.config, 'maxTokens')), false);
    await page.locator('.ai-test-dialog').getByRole('button', { name: '关闭', exact: true }).click();
    let stored = await save();
    assert.equal(stored.aiServices.find(service => service.id === 'deepseek').model, legacy.model);
    assert.equal(stored.aiServices.find(service => service.id === 'deepseek').maxTokens, legacy.maxTokens, 'hidden legacy value remains saved');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('fixture-keys')).deepseek), 'saved-fixture-key');
    await mount();
    await page.getByRole('button', { name: '删除服务商 DeepSeek', exact: true }).click();
    stored = await save();
    assert.equal(stored.aiServices.some(service => service.id === 'deepseek'), false);
    for (const field of ['activeAiServiceId', 'chatAiServiceId', 'activeProviderId']) {
      assert.notEqual(stored[field], 'deepseek');
      assert.equal(stored[field], '');
    }
    assert.equal(await page.evaluate(() => Object.hasOwn(JSON.parse(localStorage.getItem('fixture-keys')), 'deepseek')), false);
    await mount();
    assert.equal(await row('DeepSeek').count(), 0, 'deleted API stays deleted after reload');
    await page.getByRole('button', { name: '新增服务商', exact: true }).click();
    assert.equal(await row('新建模型').count(), 1, 'manual provider creation adds a model under it');
    assert.equal(await page.locator('.ai-reply-length').count(), 0);
    await page.evaluate(() => {
      const settings = JSON.parse(localStorage.getItem('ai-director-settings') ?? '{}');
      settings.aiServices = [{ id: 'test-new-agent', name: '新建服务商', baseUrl: '', model: '', apiKey: '' }, { id: 'test-local-agent', name: '测试本地语言', baseUrl: 'http://127.0.0.1:7861/v1', model: 'qwen3.8-flash-next-q2_0', apiKey: '', localUnified: true, maxTokens: 4096 }];
      localStorage.setItem('ai-director-settings', JSON.stringify(settings));
    });
    await mount();
    await row('测试本地语言').click();
    assert.equal(await page.locator('#agent-max-reply-tokens').inputValue(), '4096');
    await page.locator('#agent-max-reply-tokens').fill('8192');
    await page.locator('.ai-provider-list').getByRole('button', { name: '新建服务商', exact: true }).click();
    await row('新建服务商').click();
    assert.equal(await page.locator('.ai-reply-length').count(), 0);
    await page.locator('.ai-provider-list').getByRole('button', { name: '本地', exact: true }).nth(0).click();
    await row('测试本地语言').click();
    assert.equal(await page.locator('#agent-max-reply-tokens').inputValue(), '8192');
    await save();
    await mount();
    assert.equal(await page.locator('#agent-max-reply-tokens').inputValue(), '8192', 'local limit survives reload');
    await page.getByRole('button', { name: '恢复默认回复长度', exact: true }).click();
    assert.equal(await page.locator('#agent-max-reply-tokens').inputValue(), '4096');
    await page.evaluate(() => {
      const settings = JSON.parse(localStorage.getItem('ai-director-settings') ?? '{}');
      settings.aiServices = ['gm-3.8-flash', '云映got-6L', '云映got-6.1T'].map((name, index) => ({ id: `yunying-${index}`, name, baseUrl: 'https://wy6688.token6688.com/v1', model: name, apiKey: '' }));
      settings.activeAiServiceId = 'yunying-0';
      localStorage.setItem('ai-director-settings', JSON.stringify(settings));
    });
    await mount();
    assert.equal(await page.locator('.ai-provider-list').getByRole('button', { name: '云映', exact: true }).count(), 1, 'provider name comes from the API address');
    assert.equal(await page.locator('.ai-service-list .ai-service-row').count(), 3, 'same connection groups three models under one provider');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
