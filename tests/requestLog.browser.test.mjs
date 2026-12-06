import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { build } from 'esbuild';

const port = process.env.AIDY_TEST_CDP_PORT;
test('unified logs retain history, filter records, operate the selected task and update its status without duplicating it', { skip: !port }, async () => {
  const bundle = await build({ entryPoints: ['tests/requestLog.fixture.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic', plugins: [{ name: 'tauri-fixture', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\/api\/(core|event)$/ }, args => ({ path: args.path, namespace: 'tauri-fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'tauri-fixture' }, () => ({ contents: `export async function invoke(command,args) { window.calls.push({command,args}); return command==='get_doubao_task_delivery' ? window.records[args.taskId] : null; } export async function listen() {return ()=>{};}` }));
  } }] });
  const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const pending = new Map();
  socket.onmessage = event => { const response = JSON.parse(event.data); const resolve = pending.get(response.id); if (resolve) { pending.delete(response.id); resolve(response); } };
  async function call(method, params = {}) {
    const current = ++id;
    const result = new Promise(resolve => pending.set(current, resolve));
    socket.send(JSON.stringify({ id: current, method, params }));
    const response = await result; if (response.error) throw Error(JSON.stringify(response.error)); return response.result;
  }
  async function evaluate(expression) {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception.description);
    return result.result.value;
  }
  async function until(expression) {
    for (let i=0;i<60;i++) { if (await evaluate(expression)) return; await new Promise(resolve=>setTimeout(resolve,50)); }
    throw Error(`UI did not reach: ${expression}`);
  }
  async function click(label, scope = 'document') {
    await evaluate(`(() => { const button=[...${scope}.querySelectorAll('button')].find(element=>element.textContent.trim().startsWith(${JSON.stringify(label)})); if(!button||button.disabled)throw Error('Button unavailable: '+${JSON.stringify(label)});button.click(); })()`);
  }
  try {
    await call('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
    const tasks = [
      { id: 'pending-task', title: '第1章 · 灰烬残印 · 04', prompt: '# 【段落04｜38–52s｜总时长14s】\n测试原始提示词。', webUrl: 'https://www.doubao.com/chat/', ratio: '16:9', duration: '14', referenceCount: 4, createdAt: '2026-10-11T06:00:00Z' },
      { id: 'historical-task', title: '第1章 · 灰烬残印 · 03', prompt: '历史提示词', duration: '13', referenceCount: 4, createdAt: '2026-10-11T05:40:00Z', delivery: { status: 'sent', detail: '视频已生成完成', generationStatus: 'complete', referenceResendAttempted: true, requestedDuration: 13, selectedDuration: 13 } },
    ];
    const prompt = '参考图对应关系：\n图1：角色·陆青禾\n图2：场景·五灵村西侧药圃\n\n原始分镜提示词：他说“知道了”。\n保留字面量 \\n 与路径 C:\\new\\test.png';
    const entries = [{ id: 'api1', source: '分镜图片生成', provider: '示例图片服务', model: 'image-model', baseUrl: 'https://example.test', command: 'generate_test_image', createdAt: '14:02:00', createdAtIso: '2026-10-11T06:02:00Z', startedAtTick: 0, status: 'success', durationSeconds: 4, request: { command: 'generate_test_image', input: { config: { apiKey: 'secret-fixture' }, prompt, referenceImages: ['data:image/png;base64,fixture-image'] } } }];
    await evaluate(`document.body.innerHTML='<div id="root"></div>';document.head.innerHTML='<style></style>';document.querySelector('style').textContent=${JSON.stringify(fs.readFileSync('src/styles.css','utf8'))};window.tasks=${JSON.stringify(tasks)};window.entries=${JSON.stringify(entries)};window.records=Object.fromEntries(window.tasks.map(task=>[task.id,task.delivery??{status:'pending',detail:''}]));window.calls=[];`);
    await evaluate(bundle.outputFiles[0].text);
    await until(`document.querySelector('.web-video-detail-heading h3')?.textContent.includes('04')&&[...document.querySelectorAll('button')].some(button=>button.textContent==='发送到豆包'&&!button.disabled)`);
    assert.equal(await evaluate(`document.querySelectorAll('[role="dialog"]').length`), 1);
    assert.equal(await evaluate(`document.querySelector('.ai-request-log-filters .active').textContent`), '豆包任务2');
    assert.equal(await evaluate(`document.querySelectorAll('.ai-request-log-list .ai-request-log-select').length`), 2);
    await click('发送到豆包'); await until('Boolean(window.releaseSend)');
    assert.equal(await evaluate(`document.querySelector('[aria-label="关闭请求日志"]').disabled`), false);
    assert.equal(await evaluate(`document.querySelector('.ai-request-log-list .ai-request-log-select').disabled`), false);
    assert.equal(await evaluate(`[...document.querySelectorAll('.ai-request-log-delete')].some(button=>!button.disabled)`),true);
    assert.deepEqual(await evaluate('window.sent'), { id: 'pending-task', checkOnly: false });
    await evaluate('window.releaseSend()'); await until(`document.querySelector('.request-log-status').textContent==='已生成 · 待导入'`);
    assert.equal(await evaluate(`document.querySelectorAll('.ai-request-log-list .ai-request-log-select').length`), 2);
    assert.equal(await evaluate(`document.querySelector('.web-video-task-history').textContent.includes('确认补发：')`), true);
    assert.equal(await evaluate(`document.querySelector('.web-video-task-history').textContent.includes('失败重试：')`), true);
    assert.equal(await evaluate(`document.querySelector('.ai-request-log-select.active').textContent.includes('确认补发 1 次')&&document.querySelector('.ai-request-log-select.active').textContent.includes('失败重试 1 次')`),true);
    assert.equal(await evaluate(`document.querySelector('.web-video-task-timing').textContent.includes('开始时间')&&document.querySelector('.web-video-task-timing').textContent.includes('完成时间')&&document.querySelector('.web-video-task-timing').textContent.includes('305 秒')`),true);
    assert.equal(await evaluate(`document.querySelector('.ai-request-log-select.active').textContent.includes('生成耗时 305 秒')`),true);
    await click('全部', 'document.querySelector(".ai-request-log-filters")');
    await until(`document.querySelectorAll('.ai-request-log-list .ai-request-log-select').length===3`);
    await click('分镜图片生成'); await until(`document.querySelector('.ai-request-log-raw .ai-request-log-json')?.textContent.includes('[已隐藏]')`);
    assert.equal(await evaluate(`document.querySelector('.ai-request-log-prompt').textContent`), prompt);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.ai-request-log-prompt')).whiteSpace`), 'pre-wrap');
    assert.equal(await evaluate(`document.querySelector('.ai-request-log-raw').open`), false);
    assert.equal(await evaluate(`document.querySelector('.ai-request-log-raw .ai-request-log-json').checkVisibility()`), false);
    assert.equal(await evaluate(`document.querySelector('.ai-request-log-detail').textContent.includes('secret-fixture')`), false);
    await evaluate(`Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copiedContent=text}}})`);
    await click('复制提示词'); await until(`document.querySelector('.ai-request-log-detail').textContent.includes('已复制提示词')`);
    assert.equal(await evaluate('window.copiedContent'), prompt);
    await evaluate(`document.querySelector('.ai-request-log-raw summary').click()`);
    const redacted = await evaluate(`JSON.parse(document.querySelector('.ai-request-log-raw .ai-request-log-json').textContent)`);
    assert.equal(redacted.input.prompt, prompt);
    assert.equal(redacted.input.config.apiKey, '[已隐藏]');
    assert.match(redacted.input.referenceImages[0], /图片附件/);
    await click('复制 JSON'); await until(`document.querySelector('.ai-request-log-detail').textContent.includes('已复制 JSON')`);
    assert.deepEqual(JSON.parse(await evaluate('window.copiedContent')), redacted);
    await evaluate(`window.addApi({...window.entries[0],id:'prompt-root',source:'顶层提示词',createdAtIso:'2026-10-11T07:00:00Z',request:{prompt:${JSON.stringify('第一行\n第二行')}}})`);
    await click('顶层提示词'); await until(`document.querySelector('.ai-request-log-prompt')?.textContent===${JSON.stringify('第一行\n第二行')}`);
    assert.equal(await evaluate(`document.querySelector('.ai-request-log-raw').open`), false);
    await evaluate(`window.addApi({...window.entries[0],id:'no-prompt',source:'无提示词请求',createdAtIso:'2026-10-11T07:01:00Z',request:{input:{config:{apiKey:'another-secret'},messages:[{role:'user',text:'对话内容'}]}}})`);
    await click('无提示词请求'); await until(`document.querySelector('.ai-request-log-raw')?.open`);
    assert.equal(await evaluate(`Boolean(document.querySelector('.ai-request-log-prompt'))`), false);
    assert.equal(await evaluate(`document.querySelector('.ai-request-log-raw .ai-request-log-json').textContent.includes('another-secret')`), false);
    await evaluate(`window.addApi({...window.entries[0],id:'doubao-image-recover',source:'豆包图片中断任务',status:'interrupted',error:'应用重启，生成结果待查询。',progress:'正在等待图片生成',createdAtIso:'2026-10-11T07:02:00Z',request:{input:{apiFormat:'doubao-web-image',requestId:'doubao-image-test-recovery',prompt:'恢复测试'}}})`);
    await click('豆包图片中断任务');await until(`document.querySelector('.ai-request-log-detail [role="status"]')?.textContent==='正在等待图片生成'`);
    await click('继续查询并下载任务 doubao-image-test-recovery');await until(`window.recoveredEntry?.id==='doubao-image-recover'`);
    assert.equal(await evaluate(`window.recoveredEntry.request.input.requestId`),'doubao-image-test-recovery');
    await evaluate('window.confirm=()=>true');
    await click('API 请求', 'document.querySelector(".ai-request-log-filters")');
    await click('清空 API 日志'); await until(`Boolean(document.querySelector('.ai-request-log-empty'))`);
    await click('全部', 'document.querySelector(".ai-request-log-filters")');
    await until(`document.querySelectorAll('.ai-request-log-list .ai-request-log-select').length===2`);
    await click('第1章 · 灰烬残印 · 03'); await until(`document.querySelector('.web-video-detail-heading h3')?.textContent.includes('03')`);
    await click('导入下载的视频'); await until(`document.querySelector('.request-log-status').textContent==='已导入'`);
    assert.equal(await evaluate('window.imported'), 'historical-task');
    assert.equal(await evaluate(`document.querySelectorAll('.ai-request-log-list .ai-request-log-select').length`), 2);
    await evaluate(`window.addTask({...window.tasks[0],id:'new-task',title:'第1章 · 灰烬残印 · 05'})`);
    await until(`document.querySelector('.web-video-detail-heading h3')?.textContent.includes('05')`);
    assert.equal(await evaluate(`document.querySelector('.ai-request-log-filters .active').textContent`), '豆包任务3');
    await evaluate(`window.addTask({...window.tasks[1],id:'failed-import-task',title:'第1章 · 自动导入失败',autoImportStatus:'failed',autoImportError:'下载地址过期'})`);
    await until(`document.querySelector('.web-video-detail-heading h3')?.textContent.includes('自动导入失败')`);
    assert.equal(await evaluate(`document.querySelector('.web-video-status').textContent.includes('下载地址过期')`), true);
    await click('重试自动导入'); await until('Boolean(window.releaseImport)');
    assert.equal(await evaluate(`document.querySelector('.request-log-status').textContent`), '下载中');
    assert.equal(await evaluate(`document.querySelector('[data-log-id="web:failed-import-task"] .ai-request-log-stop').disabled`),false);
    assert.equal(await evaluate(`[...document.querySelectorAll('.ai-request-log-delete')].some(button=>!button.disabled)`),true);
    assert.equal(await evaluate(`document.querySelector('[aria-label="关闭请求日志"]').disabled`), false);
    await evaluate('window.releaseImport()');
    await until(`document.querySelector('.request-log-status').textContent==='已导入'`);
    assert.equal(await evaluate('window.autoImported'), 'failed-import-task');
    assert.equal(await evaluate(`document.querySelector('.web-video-task-stages li:last-child').className`), 'done');
    if (process.env.AIDY_LOG_SCREENSHOT) {
      const screenshot = await call('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(process.env.AIDY_LOG_SCREENSHOT, Buffer.from(screenshot.data, 'base64'));
      await evaluate(`document.documentElement.dataset.theme='light'`);
      const light = await call('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(process.env.AIDY_LOG_SCREENSHOT.replace(/\.png$/, '-light.png'), Buffer.from(light.data, 'base64'));
    }
    await click('API 请求', 'document.querySelector(".ai-request-log-filters")');
    await until(`document.querySelector('.ai-request-log-empty')?.textContent.includes('暂无API 请求')`);
    assert.equal(await evaluate('window.tasks.length'), 2); // Original fixture input is not mutated.
    assert.equal(await evaluate('window.sent.id'), 'pending-task');
    await click('豆包任务', 'document.querySelector(".ai-request-log-filters")');
    await until(`document.querySelectorAll('.ai-request-log-row').length===4`);
    await evaluate(`window.confirmations=[];window.confirm=message=>{window.confirmations.push(message);return false};document.querySelector('[data-log-id="web:historical-task"] .ai-request-log-delete').click()`);
    assert.equal(await evaluate('Boolean(window.deletedTask)'),false);
    assert.equal(await evaluate(`window.confirmations[0].includes('分镜关联和网页对话会保留')`),true);
    await click('第1章 · 灰烬残印 · 03');
    await evaluate(`window.confirm=()=>true;window.deleteError=true;window.alert=message=>window.lastAlert=message;document.querySelector('[data-log-id="web:historical-task"] .ai-request-log-delete').click()`);
    await until(`window.lastAlert?.includes('保存失败')`);
    assert.equal(await evaluate(`document.querySelectorAll('.ai-request-log-row').length`),4);
    const adjacentId = await evaluate(`(()=>{const row=document.querySelector('[data-log-id="web:historical-task"]');return (row.nextElementSibling??row.previousElementSibling).dataset.logId})()`);
    await evaluate(`window.deleteError=false;document.querySelector('[data-log-id="web:historical-task"] .ai-request-log-delete').click()`);
    await until(`document.querySelectorAll('.ai-request-log-row').length===3`);
    assert.equal(await evaluate(`document.querySelector('.ai-request-log-select.active').parentElement.dataset.logId`),adjacentId);
    await evaluate(`window.addTask({...window.tasks[0],id:'busy-delete-task',delivery:{status:'sending'},autoImportStatus:'downloading'})`);
    await until(`document.querySelector('[data-log-id="web:busy-delete-task"] .ai-request-log-delete')?.disabled===false`);
    await evaluate(`window.addApi({...window.entries[0],id:'api-delete',status:'error'})`);
    await click('全部', 'document.querySelector(".ai-request-log-filters")');
    await until(`Boolean(document.querySelector('[data-log-id="api-delete"]'))`);
    await evaluate(`document.querySelector('[data-log-id="api-delete"] .ai-request-log-delete').click()`);
    await until(`!document.querySelector('[data-log-id="api-delete"]')`);
    assert.equal(await evaluate('window.deletedApi'),'api-delete');
    await evaluate(`window.addApi({...window.entries[0],id:'api-pending',status:'pending'})`);
    await until(`document.querySelector('[data-log-id="api-pending"] .ai-request-log-delete')?.disabled===false`);
    await evaluate(`window.fixtureNow=Date.now();Date.now=()=>window.fixtureNow;window.timingStart=new Date(window.fixtureNow-5000).toISOString();window.timingTask={id:'timing-task',title:'生成时间验证',prompt:'测试提示词',webUrl:'https://www.doubao.com/chat/',duration:'14',referenceCount:2,createdAt:new Date(window.fixtureNow).toISOString(),delivery:{status:'sent',detail:'生成中',generationStatus:'generating',startedAt:window.timingStart,sentAt:window.timingStart}};window.addTask(window.timingTask)`);
    await until(`document.querySelector('.web-video-task-timing')?.textContent.includes('5 秒')&&document.querySelector('.ai-request-log-select.active')?.textContent.includes('已耗时 5 秒')`);
    await evaluate('window.fixtureNow+=4000');
    await until(`document.querySelector('.web-video-task-timing')?.textContent.includes('9 秒')&&document.querySelector('.ai-request-log-select.active')?.textContent.includes('已耗时 9 秒')`);
    await evaluate(`window.setTasks([{...window.timingTask,resultAssetId:'timing-video',delivery:{...window.timingTask.delivery,generationStatus:'complete',completedAt:new Date(window.fixtureNow).toISOString()},downloadStartedAt:new Date(window.fixtureNow+1000).toISOString(),downloadedAt:new Date(window.fixtureNow+3000).toISOString(),importStartedAt:new Date(window.fixtureNow+3000).toISOString(),importedAt:new Date(window.fixtureNow+4000).toISOString()}]);window.fixtureNow+=60000`);
    await until(`document.querySelector('.web-video-task-timing')?.textContent.includes('生成耗时')&&document.querySelector('.web-video-task-timing')?.textContent.includes('9 秒')`);
    assert.equal(await evaluate(`document.querySelector('.ai-request-log-select.active').textContent.includes('生成耗时 9 秒')`),true);
    assert.equal(await evaluate(`document.querySelector('.ai-request-log-detail').textContent.includes('下载耗时：2 秒')&&document.querySelector('.ai-request-log-detail').textContent.includes('导入耗时：1 秒')`),true);
    assert.equal(await evaluate(`[...document.querySelectorAll('.web-video-task-timing strong')].every(element=>element.scrollWidth<=element.clientWidth)`),true);
    if (process.env.AIDY_TIMING_SCREENSHOT) {
      await evaluate(`document.documentElement.dataset.theme='dark';document.querySelector('.ai-request-log-detail').scrollTop=0`);
      const screenshot=await call('Page.captureScreenshot',{format:'png'});
      fs.writeFileSync(process.env.AIDY_TIMING_SCREENSHOT,Buffer.from(screenshot.data,'base64'));
    }
    // Clearing follows the selected filter, including when API history is empty.
    await evaluate(`window.confirmations=[];window.confirm=message=>{window.confirmations.push(message);return false}`);
    await click('清空豆包任务');
    assert.equal(await evaluate(`document.querySelectorAll('.ai-request-log-row').length`),1);
    assert.equal(await evaluate(`window.confirmations[0].includes('1 条豆包任务记录')&&window.confirmations[0].includes('分镜关联和网页对话会保留')`),true);
    await evaluate(`window.confirm=()=>true;window.deleteError=true;window.lastAlert=null`);
    await click('清空豆包任务'); await until(`window.lastAlert?.includes('清空日志失败')`);
    assert.equal(await evaluate(`document.querySelectorAll('.ai-request-log-row').length`),1);
    await evaluate(`window.deleteError=false`);
    await click('清空豆包任务'); await until(`Boolean(document.querySelector('.ai-request-log-empty'))`);
    assert.deepEqual(await evaluate(`window.clearedTasks`),['timing-task']);
    await click('全部', 'document.querySelector(".ai-request-log-filters")');
    assert.equal(await evaluate(`document.querySelector('[data-log-id="api-pending"] .ai-request-log-delete').disabled`),false);
    await evaluate(`window.addApi({...window.entries[0],id:'api-bulk',status:'success'});window.addTask({...window.tasks[1],id:'web-bulk'});window.addTask({...window.tasks[0],id:'bulk-sending',delivery:{status:'sending'}});window.addTask({...window.tasks[0],id:'bulk-downloading',autoImportStatus:'downloading'});window.addTask({...window.tasks[0],id:'bulk-importing',autoImportStatus:'importing'})`);
    await until(`document.querySelector('.ai-request-log-select.active')?.parentElement.dataset.logId==='web:bulk-importing'`);
    await click('全部', 'document.querySelector(".ai-request-log-filters")');
    await click('清空全部记录');
    await until(`document.querySelectorAll('.ai-request-log-row').length===4`);
    assert.deepEqual(await evaluate(`window.clearedTasks`),['web-bulk']);
    assert.equal(await evaluate(`window.stopAttempts.length`),4);
    assert.equal(await evaluate(`window.apiStopAttempts.includes('api-pending')`),true);
    assert.equal(await evaluate(`window.lastAlert.includes('停止未确认')`),true);
    assert.equal(await evaluate(`Boolean(document.querySelector('[data-log-id="api-pending"]'))&&[...document.querySelectorAll('.ai-request-log-delete')].some(button=>!button.disabled)`),true);
    assert.equal(await evaluate(`document.querySelector('.ai-request-log-heading .outline-action').disabled`),false);
    await evaluate(`window.setTasks([{...window.tasks[1],id:'web-only'}]);window.addApi({...window.entries[0],id:'api-unrelated',status:'success'})`);
    await click('豆包任务', 'document.querySelector(".ai-request-log-filters")');
    await click('清空豆包任务'); await until(`Boolean(document.querySelector('.ai-request-log-empty'))`);
    await click('API 请求', 'document.querySelector(".ai-request-log-filters")');
    assert.equal(await evaluate(`Boolean(document.querySelector('[data-log-id="api-pending"]'))`),true);
    assert.equal(await evaluate(`Boolean(document.querySelector('[data-log-id="api-unrelated"]'))`),true);
    // The fixed stop slot works while details are busy, keeps records, and never overlaps delete.
    assert.equal(await evaluate(`document.querySelector('[data-log-id="api-unrelated"] .ai-request-log-stop').disabled`),true);
    await evaluate(`document.querySelector('[data-log-id="api-pending"] .ai-request-log-stop').click()`);
    await until(`document.querySelector('.ai-request-log-detail').textContent.includes('正在终止…')`);
    assert.equal(await evaluate(`document.querySelector('[data-log-id="api-pending"] .ai-request-log-delete').disabled`),true);
    await evaluate(`document.querySelector('[data-log-id="api-pending"] .ai-request-log-stop').click();window.releaseStop()`);
    await until(`document.querySelector('[data-log-id="api-pending"]').textContent.includes('已终止')`);
    assert.equal(await evaluate('window.apiStopCount'),1);
    assert.equal(await evaluate(`document.querySelector('[data-log-id="api-pending"] .ai-request-log-stop').disabled`),true);
    await evaluate(`window.addTask({...window.timingTask,id:'standalone-stop',title:'很长的任务名称'.repeat(12)});window.stopError=true`);
    await until(`document.querySelector('[data-log-id="web:standalone-stop"] .ai-request-log-stop')?.disabled===false`);
    assert.equal(await evaluate(`(()=>{const row=document.querySelector('[data-log-id="web:standalone-stop"]');const stop=row.querySelector('.ai-request-log-stop').getBoundingClientRect(),del=row.querySelector('.ai-request-log-delete').getBoundingClientRect();return stop.width===28&&del.width===28&&stop.right<del.left})()`),true);
    await evaluate(`document.querySelector('[data-log-id="web:standalone-stop"] .ai-request-log-stop').click()`);
    await until('window.webStopCount===1');
    await evaluate('window.releaseStop()');
    await until(`document.querySelector('[data-log-id="web:standalone-stop"]').textContent.includes('本地已停 · 网页待核对')`);
    assert.equal(await evaluate(`document.querySelector('[data-log-id="web:standalone-stop"] .ai-request-log-stop').disabled`),false);
    assert.equal(await evaluate(`[...document.querySelectorAll('.web-video-actions button')].some(button=>button.textContent==='检查并继续任务')`),false);
    await evaluate(`window.stopError=false;document.querySelector('[data-log-id="web:standalone-stop"] .ai-request-log-stop').click()`);
    await until('window.webStopCount===2');
    await evaluate('window.releaseStop()');
    await until(`document.querySelector('[data-log-id="web:standalone-stop"]').textContent.includes('已终止')`);
    await evaluate(`document.querySelector('[data-log-id="web:standalone-stop"] .ai-request-log-delete').click()`);
    await until(`!document.querySelector('[data-log-id="web:standalone-stop"]')`);
    await evaluate(`window.addTask({id:'uncertain-resend',title:'发送结果待确认的任务',prompt:'原始完整提示词',duration:'14',ratio:'16:9',referenceCount:4,createdAt:new Date().toISOString(),delivery:{status:'uncertain',detail:'尚未记录本任务的原对话'}});window.confirmations=[];window.confirm=message=>{window.confirmations.push(message);return false}`);
    await until(`[...document.querySelectorAll('button')].some(b=>b.textContent==='重新发送图片和提示词'&&!b.disabled)`);
    await click('重新发送图片和提示词');
    assert.equal(await evaluate('window.resendCount??0'), 0);
    assert.match(await evaluate('window.confirmations[0]'), /重复发送可能消耗额度/);
    assert.match(await evaluate('window.confirmations[0]'), /原账号的原对话/);
    assert.equal(await evaluate('window.confirmations[0].includes("新建对话")'), false);
    const rowsBeforeResend = await evaluate('document.querySelectorAll(".ai-request-log-row").length');
    await evaluate('window.confirm=()=>true;window.resendError=true');
    await click('重新发送图片和提示词');
    await until('window.resendCount===1');
    assert.equal(await evaluate('window.resent.referenceCount'), 4);
    assert.equal(await evaluate('window.resent.prompt'), '原始完整提示词');
    assert.equal(await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='重新发送图片和提示词').disabled`), true);
    await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='重新发送图片和提示词').click();window.releaseResend()`);
    await until(`document.querySelector('.web-video-status')?.textContent.includes('原任务参考图缺失')`);
    assert.equal(await evaluate('window.resendCount'), 1);
    await evaluate('window.resendError=false');
    await click('重新发送图片和提示词');
    await until('window.resendCount===2');
    await evaluate('window.releaseResend()');
    await until('window.resendCompleted===true');
    await until(`document.querySelector('.ai-request-log-select.active').parentElement.dataset.logId==='web:uncertain-resend'`);
    assert.equal(await evaluate('document.querySelectorAll(".ai-request-log-row").length'), rowsBeforeResend);
    assert.equal(await evaluate('window.records["uncertain-resend"].manualResendCount'), 1);
  } finally { socket.close(); await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`); }
});
