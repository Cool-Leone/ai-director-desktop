import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { build } from 'esbuild';

const port = process.env.AIDY_TEST_CDP_PORT;
test('API logs survive restart without trimming, preserve metadata and persist manual deletions', { skip: !port }, async () => {
  const bundle = await build({ entryPoints: ['tests/requestLogPersistence.fixture.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic', plugins: [{ name: 'log-storage-fixture', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\/api\/(core|event)$/ }, args => ({ path: args.path, namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const listen=async()=>()=>{};' }));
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
    for (let attempt = 0; attempt < 100; attempt++) { if (await evaluate(expression)) return; await new Promise(resolve => setTimeout(resolve, 50)); }
    throw Error(`UI did not reach: ${expression}`);
  }
  try {
    await call('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
    await evaluate(`document.body.innerHTML='<div id="root"></div>';document.head.innerHTML='<style></style>';document.querySelector('style').textContent=${JSON.stringify(fs.readFileSync('src/styles.css', 'utf8'))};
      window.__TAURI_INTERNALS__={};window.disk=[];window.calls=[];window.confirm=()=>true;window.alert=message=>window.lastAlert=message;let sequence=0;crypto.randomUUID=()=> 'fixture-log-'+(++sequence);
      window.fixtureInvoke=async(command,args)=>{
        calls.push({command,args:structuredClone(args)});
        if(command==='load_ai_request_logs')return structuredClone(disk);
        if(command==='stop_ai_request_log'){if(window.holdStop)await new Promise(resolve=>window.releaseStop=resolve);const entry=disk.find(item=>item.id===args.id);Object.assign(entry,window.stopUncertain?{status:'uncertain',error:'停止未确认：原对话不可用',finishedAtIso:new Date().toISOString(),durationSeconds:9}:{status:'stopped',error:undefined,finishedAtIso:new Date().toISOString(),durationSeconds:9});if(window.stopUncertain)throw Error('原对话不可用');return structuredClone(entry);}
        if(command==='save_ai_request_log'){if(window.saveFailure)throw Error('模拟磁盘写入失败');disk=[structuredClone(args.entry),...disk.filter(entry=>entry.id!==args.entry.id)];return;}
        if(command==='delete_ai_request_logs'){if(window.deleteFailure)throw Error('模拟删除失败');if(window.holdDelete)await new Promise(resolve=>window.releaseDelete=resolve);const failed=disk.filter(entry=>args.ids.includes(entry.id)&&['pending','interrupted','uncertain'].includes(entry.status)&&entry.request?.input?.apiFormat!=='doubao-web-image').map(entry=>({id:entry.id,error:'停止未确认'}));const deleted=args.ids.filter(id=>!failed.some(item=>item.id===id));disk=disk.filter(entry=>!deleted.includes(entry.id));return {deleted,failed};}
        if(command==='get_doubao_request_conversation')return {ready:false};
        if(command==='get_doubao_image_downloads')return null;
        throw Error('Unexpected command '+command);
      };
      window.input={source:'分镜视频 · 测试章节 · 02',command:'generate_test_video',provider:'MiniMax-H3',model:'minimax-h3',baseUrl:'http://127.0.0.1:7861',chapterId:'chapter',shotId:'shot-two',shotNumber:2,references:[{number:1,name:'角色·陆青禾',path:'D:\\refs\\a.png'},{number:2,name:'场景·药圃',path:'D:\\refs\\b.png'}],request:{input:{config:{apiKey:'private-key'},prompt:'第一行\\n第二行',referenceImages:['data:image/png;base64,AAAA','data:image/png;base64,BBBB']}}};
    `);
    await evaluate(bundle.outputFiles[0].text);
    await until('Boolean(window.logActions)');
    await evaluate('(async()=>{window.first=await logActions.start(input);await logActions.finish(first,"success");window.pendingId=await logActions.start(input)})()');
    await until('logActions.entries.length===2');
    assert.equal(await evaluate('disk.find(entry=>entry.id===first).status'), 'success');
    assert.equal(await evaluate('JSON.stringify(disk).includes("private-key")||JSON.stringify(disk).includes("base64")'), false);
    const completedAt = await evaluate('disk.find(entry=>entry.id===first).finishedAtIso');
    await evaluate('window.restart()');
    await until('logActions.entries.find(entry=>entry.id===pendingId)?.status==="interrupted"');
    assert.equal(await evaluate('disk.find(entry=>entry.id===pendingId).status'), 'interrupted');
    assert.equal(await evaluate('disk.find(entry=>entry.id===pendingId).finishedAtIso'), undefined);
    assert.equal(await evaluate('disk.find(entry=>entry.id===first).finishedAtIso'), completedAt);
    assert.equal(await evaluate('logActions.entries.find(entry=>entry.id===first).projectId'), 'project-a');
    assert.equal(await evaluate('logActions.entries.find(entry=>entry.id===first).shotNumber'), 2);
    assert.equal(await evaluate('logActions.entries.find(entry=>entry.id===first).references[1].name'), '场景·药圃');
    assert.equal(await evaluate('document.querySelector(".ai-request-log-list").textContent.includes("运行中断 · 结果未知")'), true);
    await evaluate('(async()=>{for(let i=0;i<55;i++){const current=await logActions.start(input);await logActions.finish(current,"success")}})()');
    await until('logActions.entries.length===57');
    await evaluate('window.restart()');
    await until('logActions.entries.length===57');
    assert.equal(await evaluate('logActions.entries.some(entry=>entry.id===first)'), true);
    await evaluate('(async()=>{window.deleteFailure=true;try{await logActions.remove([first])}catch{}})()');
    assert.equal(await evaluate('logActions.entries.some(entry=>entry.id===first)&&disk.some(entry=>entry.id===first)'), true);
    assert.equal(await evaluate('logActions.storageError'), '');
    await evaluate('(async()=>{window.deleteFailure=false;await logActions.remove([first]);window.restart()})()');
    await until('logActions.entries.length===56');
    assert.equal(await evaluate('logActions.entries.some(entry=>entry.id===first)'), false);
    await evaluate('window.confirm=()=>false;[...document.querySelectorAll("button")].find(button=>button.textContent==="清空 API 日志").click()');
    assert.equal(await evaluate('disk.length'), 56);
    await evaluate('(async()=>{window.active=await logActions.start(input)})()');
    await until('logActions.entries.length===57');
    await evaluate('window.confirm=()=>true;[...document.querySelectorAll("button")].find(button=>button.textContent==="清空 API 日志").click()');
    await until('logActions.entries.length===2');
    assert.equal(await evaluate('disk.some(entry=>entry.id===active)&&disk.some(entry=>entry.id===pendingId)'), true);
    await until(`window.lastAlert?.includes('停止未确认')`);
    assert.equal(await evaluate('logActions.storageError'), '');
    await evaluate('window.restart()');
    await until('logActions.entries.length===2&&logActions.entries.every(entry=>entry.status==="interrupted")');
    await evaluate('(async()=>{window.late=await logActions.start(input);await logActions.finish(late,"success");window.holdDelete=true;window.deleting=logActions.remove([late])})()');
    await until('Boolean(window.releaseDelete)');
    await evaluate('window.lateFinish=logActions.finish(late,"success");window.holdDelete=false;window.releaseDelete()');
    await evaluate('Promise.all([window.deleting,window.lateFinish])');
    assert.equal(await evaluate('disk.some(entry=>entry.id===late)||logActions.entries.some(entry=>entry.id===late)'),false);
    // A standalone stop keeps context, freezes timing, survives restart and rejects late finish callbacks.
    await evaluate('(async()=>{window.stopId=await logActions.start(input);window.holdStop=true;window.stopping=logActions.stop(stopId)})()');
    await until('Boolean(window.releaseStop)');
    await evaluate('window.lateStoppedFinish=logActions.finish(stopId,"error","迟到的取消异常");window.holdStop=false;releaseStop()');
    await evaluate('Promise.all([stopping,lateStoppedFinish])');
    assert.equal(await evaluate('disk.find(entry=>entry.id===stopId).status'),'stopped');
    assert.equal(await evaluate('logActions.entries.find(entry=>entry.id===stopId).references[1].name'),'场景·药圃');
    const stopTime=await evaluate('disk.find(entry=>entry.id===stopId).finishedAtIso');
    await evaluate('window.restart()');
    await until('logActions.entries.some(entry=>entry.id===stopId&&entry.status==="stopped")');
    assert.equal(await evaluate('disk.find(entry=>entry.id===stopId).finishedAtIso'),stopTime);
    assert.equal(await evaluate('document.querySelector(`[data-log-id="${stopId}"] .ai-request-log-stop`).disabled'),true);
    await evaluate('logActions.remove([stopId])');
    assert.equal(await evaluate('disk.some(entry=>entry.id===stopId)'),false);
    await evaluate('(async()=>{window.unknownId=await logActions.start({...input,command:"generate_test_image",request:{input:{apiFormat:"doubao-web-image",requestId:"doubao-image-original"}}});window.stopUncertain=true;try{await logActions.stop(unknownId)}catch{}await logActions.finish(unknownId,"success")})()');
    assert.equal(await evaluate('disk.find(entry=>entry.id===unknownId).status'),'uncertain');
    assert.equal(await evaluate('logActions.storageError'),'');
    assert.match(await evaluate('document.querySelector(`[data-log-id="${unknownId}"]`).textContent'),/本地已停 · 网页待核对/);
    assert.equal(await evaluate('document.querySelector(`[data-log-id="${unknownId}"] .ai-request-log-delete`).title'), '删除记录');
    await evaluate('window.confirm=message=>{window.deleteConfirmation=message;return false};document.querySelector(`[data-log-id="${unknownId}"] .ai-request-log-delete`).click()');
    assert.match(await evaluate('window.deleteConfirmation'), /仅删除本地记录.*网页任务状态未确认/);
    assert.match(await evaluate('window.deleteConfirmation'), /释放该任务的账号占用/);
    assert.equal(await evaluate('disk.some(entry=>entry.id===unknownId)'), true);
    await evaluate('window.deleteFailure=true;window.confirm=()=>true;window.lastAlert="";document.querySelector(`[data-log-id="${unknownId}"] .ai-request-log-delete`).click()');
    await until('window.lastAlert.includes("删除记录失败")');
    assert.equal(await evaluate('logActions.storageError'), '');
    assert.equal(await evaluate('disk.some(entry=>entry.id===unknownId)'), true);
    const stopCalls = await evaluate('calls.filter(call=>call.command==="stop_ai_request_log").length');
    await evaluate('window.deleteFailure=false;document.querySelector(`[data-log-id="${unknownId}"] .ai-request-log-delete`).click()');
    await until('!logActions.entries.some(entry=>entry.id===unknownId)');
    await evaluate('logActions.finish(unknownId,"success");window.restart()');
    await until('logActions.entries.length===2');
    assert.equal(await evaluate('disk.some(entry=>entry.id===unknownId)'), false);
    assert.equal(await evaluate('calls.filter(call=>call.command==="stop_ai_request_log").length'), stopCalls);
    await evaluate('(async()=>{window.saveFailure=true;window.submitted=false;try{await logActions.start(input);window.submitted=true}catch{}})()');
    assert.equal(await evaluate('submitted'), false);
    assert.equal(await evaluate('disk.length'), 2);
    assert.equal(await evaluate('document.querySelector("[data-error]").textContent.includes("保存失败")'), true);
  } finally { socket.close(); await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`); }
});
