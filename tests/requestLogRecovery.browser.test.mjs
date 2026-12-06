import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const { chromium } = require('./browser-playwright.cjs');

test('recoveries allow navigation and parallel tasks, share request identity across logs and survive reopening and background failure', async () => {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {AiRequestLogDialog} from './src/AiRequestLogDialog';
    const fixture = window as any;
    const entries = ['first', 'alias', 'second'].map((id, index) => ({
      id, source: id, command: 'generate_test_image', provider: '豆包网页版', model: 'Seedream 5.5',
      baseUrl: 'https://www.doubao.com/chat/', projectId: 'project', createdAt: '10:00:00',
      createdAtIso: new Date(Date.now() - index * 1000).toISOString(), startedAtTick: 0,
      status: 'interrupted', error: '请求已中断',
      request: {input: {apiFormat: 'manju', requestId: id === 'alias' ? 'first' : id, prompt: id}}
    }));
    function Harness() {
      const [open, setOpen] = useState(true);
      return <><button onClick={() => setOpen(true)}>打开日志</button><input aria-label="其他内容"/>{open &&
        <AiRequestLogDialog entries={entries} onClose={() => setOpen(false)} onClear={async()=>{}} onDeleteApi={async()=>{}}
          onRecoverVideoTask={async entry => {
            const id = entry.request.input.requestId;
            fixture.calls.push(id);
            await new Promise((resolve, reject) => { fixture.pending[id] = {resolve, reject}; });
            fixture.completed.push(id);
          }}/>}</>;
    }
    createRoot(document.getElementById('root')!).render(<Harness/>);
  ` }, bundle: true, write: false, format: 'iife', jsx: 'automatic', plugins: [{ name: 'mock', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\// }, args => ({ path: args.path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const invoke=async command=>command==="get_doubao_image_downloads"?null:{ready:false};' }));
  } }] });
  const server = http.createServer((_, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<div id="root"></div>'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.addStyleTag({ content: fs.readFileSync('src/styles.css', 'utf8') });
    await page.evaluate(() => { window.calls = []; window.completed = []; window.pending = {}; window.alerts = []; window.alert = message => window.alerts.push(message); });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const dialog = page.getByRole('dialog', { name: '请求日志', exact: true });
    const recover = dialog.getByRole('button', { name: /^继续查询并下载任务/ });
    await recover.click();
    await page.waitForFunction(() => Boolean(window.pending.first));
    await dialog.locator('[data-log-id="alias"] .ai-request-log-select').click();
    assert.equal(await recover.isEnabled(), false, 'same request in another log shares recovery');
    await dialog.locator('[data-log-id="second"] .ai-request-log-select').click();
    assert.equal(await recover.isEnabled(), true, 'another request can recover concurrently');
    await recover.click();
    await page.waitForFunction(() => Boolean(window.pending.second));
    await dialog.getByLabel('关闭请求日志').click();
    await page.getByLabel('其他内容').fill('后台恢复时仍可编辑');
    await page.getByRole('button', { name: '打开日志', exact: true }).click();
    assert.equal(await recover.isEnabled(), false, 'reopening does not lose running request state');
    await dialog.locator('[data-log-id="second"] .ai-request-log-select').click();
    assert.equal(await recover.isEnabled(), false);
    await dialog.press('Escape');
    await page.evaluate(() => { window.pending.first.resolve(); window.pending.second.reject(Error('模拟后台恢复失败')); });
    await page.waitForFunction(() => window.completed.includes('first'));
    await page.getByRole('button', { name: '打开日志', exact: true }).click();
    await dialog.locator('[data-log-id="second"] .ai-request-log-select').click();
    await page.waitForFunction(() => !document.querySelector('.ai-request-log-error button').disabled);
    assert.match(await dialog.locator('.ai-request-log-detail').innerText(), /模拟后台恢复失败/);
    assert.deepEqual(await page.evaluate(() => window.calls), ['first', 'second']);
    assert.deepEqual(await page.evaluate(() => window.alerts), [], 'a background failure never opens a blocking alert');
    assert.equal(await page.getByLabel('其他内容').inputValue(), '后台恢复时仍可编辑');
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
});
