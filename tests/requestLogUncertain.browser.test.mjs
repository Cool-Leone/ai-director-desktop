import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('./browser-playwright.cjs');

test('image receipt errors remain recoverable, migrate old logs and never hide genuine generation failures', async () => {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), sourcefile: 'request-log-uncertain-fixture.tsx', loader: 'tsx', contents: `
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import {useAiRequestLogs} from './src/useAiRequestLogs'; import {AiRequestLogDialog} from './src/AiRequestLogDialog';
    const fixture=window as any,root=createRoot(document.getElementById('root')!);
    function Harness(){const logs=useAiRequestLogs({id:'project',name:'测试项目'});fixture.logActions=logs;
      return <AiRequestLogDialog entries={logs.entries} onClose={()=>{}} onClear={logs.remove} onDeleteApi={id=>logs.remove([id])}
        onRecoverVideoTask={async entry=>{fixture.recovered=entry.request.input.requestId;await logs.finish(entry.id,'success');}}/>;}
    let generation=0;fixture.restart=()=>root.render(<Harness key={++generation}/>);fixture.restart();
  ` }, bundle: true, write: false, format: 'iife', jsx: 'automatic', plugins: [{ name: 'mock-native', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\/api\/(core|event)$/ }, args => ({ path: args.path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const listen=async()=>()=>{};' }));
  } }] });
  const server = http.createServer((_, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<div id="root"></div>'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.addStyleTag({ content: fs.readFileSync('src/styles.css', 'utf8') });
    await page.evaluate(() => {
      window.__TAURI_INTERNALS__ = {}; window.calls = []; window.confirm = () => true;
      window.input = { source: '右侧图片生成', command: 'generate_test_image', provider: '豆包网页版', model: 'Seedream 5.0 Flash', baseUrl: 'https://www.doubao.com/chat/', request: { input: { apiFormat: 'doubao-web-image', requestId: 'doubao-image-original', prompt: '原始提示词，' } } };
      window.disk = [{ ...input, id: 'legacy', createdAt: '18:35:31', createdAtIso: '2026-10-20T10:35:31Z', startedAtTick: 0, status: 'error', finishedAt: '18:36:21', error: '原对话尚未核验到完整提示词，请检查本任务网页；不会重复提交。', progress: '原对话尚未核验到完整提示词' }];
      window.fixtureInvoke = async (command, args) => {
        calls.push({ command, args: structuredClone(args) });
        if (command === 'load_ai_request_logs') return structuredClone(disk);
        if (command === 'save_ai_request_log') { disk = [structuredClone(args.entry), ...disk.filter(item => item.id !== args.entry.id)]; return; }
        if (command === 'delete_ai_request_logs') { disk = disk.filter(item => !args.ids.includes(item.id)); return; }
        throw Error('Unexpected native call: ' + command);
      };
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.waitForFunction(() => window.logActions?.entries[0]?.status === 'uncertain' && window.disk[0]?.status === 'uncertain');
    assert.equal(await page.locator('.ai-request-log-meta strong.uncertain').textContent(), '回执待确认');
    assert.match(await page.locator('.ai-request-log-select.active').textContent(), /查询结束/);
    assert.doesNotMatch(await page.locator('.ai-request-log-select.active').textContent(), /失败|完成/);
    assert.equal(await page.locator('.ai-request-log-detail .web-video-status').count(), 0);
    assert.equal(await page.locator('.ai-request-log-error.uncertain').count(), 1);
    await page.getByRole('button', { name: /^继续查询并下载任务/ }).click();
    await page.waitForFunction(() => window.disk.find(item => item.id === 'legacy')?.status === 'success');
    assert.equal(await page.evaluate(() => window.recovered), 'doubao-image-original');
    assert.equal(await page.locator('.ai-request-log-detail .web-video-status').count(), 0);
    assert.equal(await page.locator('.ai-request-log-error').count(), 0);
    await page.evaluate(async () => {
      window.receipt = await logActions.start(input);
      await logActions.finish(receipt, 'error', '发送结果尚未确认，请在日志中继续查询原任务；不会自动重复发送。');
      window.failed = await logActions.start(input);
      await logActions.finish(failed, 'error', '豆包图片生成失败：内容不符合要求');
      window.other = await logActions.start({ ...input, request: { input: { apiFormat: 'openai' } } });
      await logActions.finish(other, 'error', '发送结果尚未确认');
    });
    assert.equal(await page.evaluate(() => disk.find(item => item.id === receipt).status), 'uncertain');
    assert.equal(await page.evaluate(() => disk.find(item => item.id === failed).status), 'error');
    assert.equal(await page.evaluate(() => disk.find(item => item.id === other).status), 'error');
    await page.evaluate(() => window.restart());
    await page.waitForFunction(() => window.logActions.entries.length === 4);
    assert.equal(await page.evaluate(() => logActions.entries.find(item => item.id === receipt).status), 'uncertain');
    assert.equal(await page.evaluate(() => logActions.entries.find(item => item.id === 'legacy').status), 'success');
    await page.evaluate(() => {
      window.disk = [{ ...input, id: 'old-wait', createdAt: '18:35:31', createdAtIso: new Date(Date.now() - 70000).toISOString(), startedAtTick: 0, status: 'pending', progress: '可用账号正在生成，等待空闲的独立浏览器…', doubaoAccount: { allocationError: '未发送：账号均忙碌，请稍后手动重试。提示词和附件已保留，本次尝试已结束。' } }];
      window.restart();
    });
    await page.waitForFunction(() => window.disk[0]?.id === 'old-wait' && window.disk[0]?.status === 'error');
    assert.equal(await page.locator('.ai-request-log-meta strong.error').textContent(), '未发送 · 账号忙碌');
    assert.match(await page.locator('.ai-request-log-select.active').textContent(), /结束/);
    assert.equal(await page.locator('.doubao-conversation-open button').count(), 0);
    assert.match(await page.locator('.doubao-conversation-open').textContent(), /本次未发送/);
    const stopped = await page.evaluate(() => ({ finishedAtIso: disk[0].finishedAtIso, durationSeconds: disk[0].durationSeconds, prompt: disk[0].request.input.prompt }));
    assert.ok(stopped.durationSeconds >= 70 && stopped.durationSeconds < 80);
    assert.equal(stopped.prompt, '原始提示词，');
    await page.evaluate(() => window.restart());
    await page.waitForFunction(() => window.logActions.entries[0]?.id === 'old-wait' && window.logActions.entries[0]?.status === 'error');
    assert.deepEqual(await page.evaluate(() => ({ finishedAtIso: logActions.entries[0].finishedAtIso, durationSeconds: logActions.entries[0].durationSeconds, prompt: logActions.entries[0].request.input.prompt })), stopped);
    assert.equal(await page.evaluate(() => calls.some(item => item.command === 'generate_test_image')), false);
    await page.getByRole('button', { name: /^重试原任务/ }).click();
    await page.waitForFunction(() => window.disk[0]?.status === 'success');
    assert.equal(await page.evaluate(() => window.recovered), 'doubao-image-original');
    assert.equal(await page.evaluate(() => calls.some(item => item.command === 'generate_test_image')), false);
    // Legacy and new mode errors are proven unsent, retain the task ID and use
    // the preparation action; genuine generation failures keep their label.
    for (const error of ['豆包图片设置未就绪（mode），未发送。请检查网页。','豆包图片准备失败：等待图像生成模式就绪超过 30 秒，未发送。可重新准备并发送原任务。']) {
      await page.evaluate(error=>{window.disk=[{...input,id:'prepare-failed',createdAt:'23:16:34',createdAtIso:'2026-10-20T15:16:34Z',finishedAt:'23:16:48',status:'error',error}];window.restart();},error);
      await page.waitForFunction(()=>window.logActions.entries[0]?.id==='prepare-failed');
      assert.equal(await page.locator('.ai-request-log-meta strong.error').textContent(),'准备失败 · 未发送');
      assert.match(await page.locator('.ai-request-log-select.active').textContent(),/结束/);
      await page.getByRole('button',{name:/^重新准备并发送原任务 doubao-image-original/}).click();
      await page.waitForFunction(()=>window.disk[0]?.status==='success');
      assert.equal(await page.evaluate(()=>window.recovered),'doubao-image-original');
    }
    for (const error of ['未找到本任务原图下载按钮，请在网页下载后导入。', '已生成 · 下载失败：等待原图下载超时']) {
      await page.evaluate(error=>{
        const previous=window.fixtureInvoke;
        window.fixtureInvoke=async(command,args)=>{
          if(command==='get_doubao_image_downloads')return {directory:'C:\\saved\\originals',paths:['C:\\saved\\originals\\first.png'],total:3,generated:true};
          if(command==='open_doubao_image_download_folder'){window.openedFolder=args;return;}
          return previous(command,args);
        };
        window.disk=[{...input,id:'download-failed',status:'error',error}];window.restart();
      },error);
      await page.waitForFunction(()=>window.logActions.entries[0]?.id==='download-failed');
      assert.equal(await page.locator('.ai-request-log-meta strong.error').textContent(),'已生成 · 下载失败');
      const location=page.getByRole('region',{name:'原图保存位置'});
      const toggle=location.getByRole('button',{name:'原图已保存 1 / 3 张'});
      await toggle.waitFor();
      assert.equal(await toggle.getAttribute('aria-expanded'),'false');
      assert.equal(await location.locator('pre').isVisible(),false);
      await location.getByRole('button',{name:'打开文件夹'}).click();
      assert.match(await location.innerText(),/已保存 1 \/ 3 张/);
      assert.equal(await toggle.getAttribute('aria-expanded'),'false');
      assert.equal(await page.evaluate(()=>window.openedFolder.requestId),'doubao-image-original');
      await toggle.click();
      assert.equal(await toggle.getAttribute('aria-expanded'),'true');
      assert.equal(await location.locator('pre').isVisible(),true);
      assert.match(await location.innerText(),/first\.png/);
      await toggle.click();
      assert.equal(await location.locator('pre').isVisible(),false);
    }
    await page.evaluate(()=>{window.disk=[{...input,id:'generation-failed',status:'error',error:'豆包图片生成失败：内容不符合要求'}];window.restart();});
    await page.waitForFunction(()=>window.logActions.entries[0]?.id==='generation-failed');
    assert.equal(await page.locator('.ai-request-log-meta strong.error').textContent(),'失败');
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
});
