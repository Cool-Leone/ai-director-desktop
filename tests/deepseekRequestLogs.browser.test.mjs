import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('./browser-playwright.cjs');

test('DeepSeek logs show the dedicated account, open its original conversation and recover without using Doubao commands', async () => {
  const bundle = await build({ entryPoints: ['tests/requestLog.fixture.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic', plugins: [{ name: 'deepseek-log-fixture', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\/api\/(core|event)$/ }, args => ({ path: args.path, namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `export async function invoke(command,args){window.calls.push({command,args});if(command==='get_deepseek_request_conversation')return {ready:true,account:{accountId:'deepseek-account',accountName:'DeepSeek 测试账号',conversationUrl:'https://chat.deepseek.com/a/chat/s/original'}};if(command==='open_deepseek_web')return;throw Error('Unexpected '+command)}export async function listen(){return ()=>{}}` }));
  } }] });
  const browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<div id="root"></div>');
    await page.evaluate(() => { window.tasks = []; window.calls = []; window.entries = [{ id: 'deepseek-log', command: 'chat_deepseek_web', projectId: 'project', source: '右侧 DeepSeek 对话', provider: 'DeepSeek 网页版', model: 'DeepSeek 网页对话', baseUrl: 'https://chat.deepseek.com/', createdAt: '12:00:00', startedAtTick: 0, status: 'uncertain', error: 'DeepSeek 发送结果待核对：网络中断', request: { input: { requestId: 'deepseek-original-request', projectId: 'project', sessionId: 'session', serviceId: 'agent-deepseek-web', prompt: '原始提示词' } } }]; });
    await page.evaluate(bundle.outputFiles[0].text);
    await page.getByRole('button', { name: /API 请求/ }).click();
    await page.getByRole('button', { name: '打开DeepSeek对话', exact: true }).waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some(el => el.textContent === '打开DeepSeek对话' && !el.disabled));
    assert.match(await page.locator('[aria-label="调用账号"]').innerText(), /DeepSeek 测试账号/);
    assert.match(await page.locator('.ai-request-log-error').innerText(), /不会重复发送消息/);
    assert.doesNotMatch(await page.locator('.ai-request-log-error').innerText(), /图片/);
    await page.getByRole('button', { name: '打开DeepSeek对话', exact: true }).click();
    const call = await page.evaluate(() => calls.find(call => call.command === 'open_deepseek_web'));
    assert.equal(call.args.requestId, 'deepseek-original-request'); assert.equal(call.args.projectId, 'project');
    await page.getByRole('button', { name: /继续读取原回复/ }).click();
    await page.waitForFunction(() => window.recoveredEntry?.id === 'deepseek-log');
    assert.equal(await page.evaluate(() => calls.some(call => /doubao/.test(call.command))), false);
  } finally { await browser.close(); }
});
