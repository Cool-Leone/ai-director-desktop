import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const { chromium } = require('./browser-playwright.cjs');

test('request logs close during running, recovery, sending, downloading, stopping, deleting and clearing without cancelling operations', { timeout: 90000 }, async () => {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), sourcefile: 'request-log-dismiss-fixture.tsx', loader: 'tsx', contents: `
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {AiRequestLogDialog} from './src/AiRequestLogDialog';
    import {WebVideoTaskDetails} from './src/WebVideoTaskDetails';
    const fixture = window as any;
    function Harness() {
      const [open, setOpen] = useState(true);
      const [entries, setEntries] = useState(fixture.mode.startsWith('web-') ? [] : [{
        id: 'api', source: '测试任务', provider: '测试供应商', model: '测试模型', baseUrl: 'https://example.test',
        command: 'generate_test_video', createdAt: '10:00:00', createdAtIso: new Date().toISOString(), startedAtTick: performance.now(),
        status: fixture.mode === 'recover' ? 'interrupted' : 'pending', error: fixture.mode === 'recover' ? '请求已中断' : undefined,
        request: {input: {apiFormat: 'manju', requestId: 'original-request', prompt: '测试提示词'}}
      }]);
      const [tasks, setTasks] = useState(fixture.mode.startsWith('web-') ? [{
        id: 'web', title: '网页测试任务', prompt: '测试提示词', webUrl: 'https://www.doubao.com/chat/', duration: '5',
        referenceCount: 0, createdAt: new Date().toISOString(),
        delivery: fixture.delivery,
        autoImportStatus: fixture.mode === 'web-download' ? 'failed' : undefined,
        autoImportError: fixture.mode === 'web-download' ? '下载中断' : undefined
      }] : []);
      fixture.snapshot = {entries, tasks};
      const completeApi = () => setEntries(items => items.map(item => ({...item, status: 'success'})));
      fixture.completeRunning = () => { completeApi(); fixture.completed = true; };
      const hold = async (complete: () => void) => {
        fixture.operationCount = (fixture.operationCount ?? 0) + 1;
        await new Promise(resolve => {fixture.release = resolve;});
        complete(); fixture.completed = true;
      };
      return <><button onClick={() => setOpen(true)}>重新打开日志</button>{open && <AiRequestLogDialog
        entries={entries} webTasks={tasks} initialTaskId={tasks.length ? 'web' : undefined}
        onClose={() => {fixture.closeCount = (fixture.closeCount ?? 0) + 1; setOpen(false);}}
        onStopApi={() => hold(() => setEntries(items => items.map(item => ({...item, status: 'stopped'}))))}
        onDeleteApi={() => hold(() => setEntries([]))} onClear={() => hold(() => setEntries([]))}
        onRecoverVideoTask={() => hold(completeApi)}
        renderWebTask={(task, onBusyChange) => <WebVideoTaskDetails key={task.id} projectId="project" projectName="测试项目" task={task}
          onBusyChange={onBusyChange} onSync={async (id, delivery) => setTasks(items => items.map(item => ({...item, delivery})))}
          onSave={async () => {}} onView={() => {}} onImport={async () => {}}
          onSend={() => hold(() => {
            fixture.delivery = {status: 'sent', generationStatus: 'generating'};
            setTasks(items => items.map(item => ({...item, delivery: fixture.delivery})));
          })}
          onAutoImport={async () => {
            setTasks(items => items.map(item => ({...item, autoImportStatus: 'downloading'})));
            await hold(() => setTasks(items => items.map(item => ({...item, autoImportStatus: undefined, resultAssetId: 'downloaded-video'}))));
          }} />}
      />}</>;
    }
    createRoot(document.getElementById('root')!).render(<Harness />);
  ` }, bundle: true, write: false, format: 'iife', jsx: 'automatic', plugins: [{ name: 'mock-native', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\/api\/(core|event)$/ }, args => ({ path: args.path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const invoke=async()=>window.delivery;export const listen=async()=>()=>{};' }));
  } }] });
  const server = http.createServer((_, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<div id="root"></div>'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true });
    for (const mode of ['running', 'recover', 'web-send', 'web-download', 'stop', 'delete', 'clear']) {
      for (const dismiss of ['close', 'escape', 'backdrop']) {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        try {
          const errors = [];
          page.on('pageerror', error => errors.push(error.message));
          await page.goto(`http://127.0.0.1:${server.address().port}`);
          await page.addStyleTag({ content: fs.readFileSync('src/styles.css', 'utf8') });
          await page.evaluate(mode => {
            window.mode = mode;
            window.delivery = mode === 'web-download' ? {status: 'sent', generationStatus: 'complete'} : {status: 'pending'};
            window.confirm = () => true;
          }, mode);
          await page.addScriptTag({ content: bundle.outputFiles[0].text });
          const dialog = page.getByRole('dialog', { name: '请求日志', exact: true });
          await dialog.waitFor();
          if (mode === 'recover') await dialog.getByRole('button', { name: /继续查询并下载任务/ }).click();
          if (mode === 'web-send') await dialog.getByRole('button', { name: '发送到豆包', exact: true }).click();
          if (mode === 'web-download') await dialog.getByRole('button', { name: '重试自动导入', exact: true }).click();
          if (mode === 'stop') await dialog.getByRole('button', { name: '终止任务：测试任务', exact: true }).click();
          if (mode === 'delete') await dialog.getByRole('button', { name: '停止并删除：测试任务', exact: true }).click();
          if (mode === 'clear') await dialog.getByRole('button', { name: '清空 API 日志', exact: true }).click();
          if (mode !== 'running') await page.waitForFunction(() => typeof window.release === 'function');
          assert.equal(await dialog.getByRole('button', { name: '关闭请求日志', exact: true }).isEnabled(), true, `${mode}: close remains available`);
          if (dismiss === 'close') await dialog.getByRole('button', { name: '关闭请求日志', exact: true }).click();
          if (dismiss === 'escape') await dialog.press('Escape');
          if (dismiss === 'backdrop') await page.locator('.ai-request-log-backdrop').click({ position: { x: 2, y: 2 } });
          await dialog.waitFor({ state: 'detached' });
          assert.equal(await page.evaluate(() => window.closeCount), 1);
          assert.equal(await page.evaluate(() => Boolean(window.completed)), false, 'dismissal does not complete or cancel the operation');
          await page.evaluate(() => window.mode === 'running' ? window.completeRunning() : window.release());
          await page.waitForFunction(() => window.completed);
          assert.equal(await dialog.count(), 0, 'completion does not reopen the dialog');
          await page.getByRole('button', { name: '重新打开日志', exact: true }).click();
          await dialog.waitFor();
          if (mode === 'clear' || mode === 'delete') assert.equal(await dialog.locator('.ai-request-log-row').count(), 0);
          else if (mode === 'web-download') assert.equal(await page.evaluate(() => window.snapshot.tasks[0].resultAssetId), 'downloaded-video');
          else if (mode === 'web-send') assert.equal(await page.evaluate(() => window.snapshot.tasks[0].delivery.status), 'sent');
          else assert.equal(await page.evaluate(() => window.snapshot.entries[0].status), mode === 'stop' ? 'stopped' : 'success');
          assert.equal(await page.evaluate(() => window.operationCount ?? 0), mode === 'running' ? 0 : 1);
          assert.deepEqual(errors, []);
        } finally { await page.close(); }
      }
    }
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
});
