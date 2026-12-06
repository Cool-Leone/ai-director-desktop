import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const { chromium } = require('./browser-playwright.cjs');

test('interrupted MiniMax API logs delete individually and in bulk, persist across restart and keep active requests', async () => {
  const bundle = await build({ entryPoints: ['tests/requestLogPersistence.fixture.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic' });
  const server = http.createServer((_, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<div id="root"></div>'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.evaluate(() => {
      const input = { source: '分镜视频 · 雪山咕嘎.mp4 · 02 · H3', command: 'generate_test_video', provider: '本地 MiniMax-H3', model: 'minimax-h3', baseUrl: 'http://127.0.0.1:7861', request: { input: { apiFormat: 'gradio', prompt: '原提示词' } } };
      window.input = input;
      localStorage.setItem('ai-director-request-logs-v1', JSON.stringify([{ ...input, id: 'interrupted-minimax', createdAt: '22:40:40', startedAtTick: 0, status: 'pending' }]));
      window.alert = message => window.lastAlert = message;
      window.confirm = message => { window.confirmation = message; return false; };
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const row = page.locator('[data-log-id="interrupted-minimax"]');
    await page.waitForFunction(() => window.logActions?.entries[0]?.status === 'interrupted');
    assert.equal(await row.locator('.ai-request-log-delete').getAttribute('title'), '删除记录');
    assert.equal(await row.locator('.ai-request-log-stop').isDisabled(), true);
    await row.locator('.ai-request-log-delete').click();
    assert.match(await page.evaluate(() => window.confirmation), /只删除本地日志，不会自动取消服务端任务/);
    assert.equal(await row.count(), 1);
    await page.evaluate(() => { window.confirm = () => true; });
    await row.locator('.ai-request-log-delete').click();
    await page.waitForFunction(() => window.logActions.entries.length === 0);
    await page.evaluate(async () => { await logActions.finish('interrupted-minimax', 'success'); window.restart(); });
    await page.waitForFunction(() => window.logActions.entries.length === 0);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ai-director-request-logs-v1')).length), 0);
    await page.evaluate(async () => { await logActions.start(input); window.restart(); });
    await page.waitForFunction(() => window.logActions.entries[0]?.status === 'interrupted');
    await page.evaluate(async () => { window.active = await logActions.start(input); });
    await page.getByRole('button', { name: '清空 API 日志' }).click();
    await page.waitForFunction(() => window.logActions.entries.length === 1 && window.lastAlert?.includes('无法停止后台任务'));
    assert.equal(await page.evaluate(() => window.logActions.entries[0].id === window.active), true);
    assert.equal(await page.evaluate(() => window.logActions.entries[0].status), 'pending');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ai-director-request-logs-v1')).length), 1);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
