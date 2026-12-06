import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { build } from 'esbuild';

const port = process.env.AIDY_TEST_CDP_PORT;
test('preview mode shows edit toolbar and tool clicks enter edit mode', { skip: !port }, async () => {
  const bundle = await build({ stdin: { contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { ImageEditingDialog } from './src/ImageEditingDialog';
    const canvas = document.createElement('canvas'); canvas.width=400; canvas.height=300;
    canvas.getContext('2d').fillStyle = 'white'; canvas.getContext('2d').fillRect(0,0,400,300);
    const url = canvas.toDataURL();
    const image = { id: 'image', name: '测试角色', url, category: 'character' };
    window.saved = [];
    createRoot(document.getElementById('root')).render(<ImageEditingDialog initial={image} images={[image]} loadImage={async () => url} saveEdit={async (_source, doc) => window.saved.push(doc)} onChatDock={() => {}} onSelectionChange={() => {}} onAttachReference={async () => {}} setCurrent={async () => {}} download={async () => {}} onClose={() => {}} />);
  `, resolveDir: process.cwd(), loader: 'tsx' }, bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' } });
  const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0; const pending = new Map();
  socket.onmessage = event => { const response = JSON.parse(event.data); if (pending.has(response.id)) { pending.get(response.id)(response); pending.delete(response.id); } };
  async function call(method, params = {}) { const current = ++id; const result = new Promise(resolve => pending.set(current, resolve)); socket.send(JSON.stringify({ id: current, method, params })); const response = await result; if (response.error) throw Error(JSON.stringify(response.error)); return response.result; }
  async function evaluate(expression) { const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception.description); return result.result.value; }
  async function until(expression) { for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await new Promise(resolve => setTimeout(resolve, 30)); } throw Error('Missing ' + expression); }
  try {
    await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await evaluate(`document.body.innerHTML='<div id="root"></div>';const style=document.createElement('style');style.textContent=${JSON.stringify(fs.readFileSync('src/styles.css', 'utf8') + fs.readFileSync('src/imageEditing.css', 'utf8'))};document.head.appendChild(style)`);
    await evaluate(bundle.outputFiles[0].text);
    await until('document.querySelector("canvas")?.width===400');

    // Preview mode is the default and the edit toolbar is visible above the image.
    assert.equal(await evaluate(`document.querySelector('.image-workbench-title span').textContent`), '素材预览');
    assert.equal(await evaluate(`(()=>{const bar=document.querySelector('.image-edit-tools');return !!bar && bar.getBoundingClientRect().height>0 && getComputedStyle(bar).display!=='none'})()`), true);
    assert.equal(await evaluate(`(()=>{const bar=document.querySelector('.image-edit-tools').getBoundingClientRect(),stage=document.querySelector('.image-edit-stage').getBoundingClientRect();return bar.bottom<=stage.top+1})()`), true);

    // Clicking a tool selects it directly; there is no separate edit mode any more.
    await evaluate(`[...document.querySelectorAll('.image-edit-tools button')].find(b=>b.textContent==='画笔').click()`);
    assert.equal(await evaluate(`document.querySelector('.image-workbench-title span').textContent`), '素材预览');
    assert.equal(await evaluate(`[...document.querySelectorAll('.image-edit-tools button')].find(b=>b.textContent==='画笔').classList.contains('active')`), true);
    assert.equal(await evaluate(`document.querySelector('.image-workbench-shared-chat').hasAttribute('hidden')`), true);
    assert.equal(await evaluate(`!!document.querySelector('.image-preview-prompt')`), true);
  } finally {
    await call('Page.close').catch(() => {});
    socket.close();
  }
});
