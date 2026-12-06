import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { build } from 'esbuild';

const port = process.env.AIDY_TEST_CDP_PORT;
test('image text input stays focused after a real canvas click', { skip: !port }, async () => {
  const bundle = await build({ stdin: { contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { ImageEditingDialog } from './src/ImageEditingDialog';
    const canvas = document.createElement('canvas'); canvas.width=800; canvas.height=500;
    canvas.getContext('2d').fillStyle='white'; canvas.getContext('2d').fillRect(0,0,800,500);
    const url=canvas.toDataURL(); const image={id:'image',name:'Image',url,category:'character'};
    window.saved=[]; window.closed=false;
    createRoot(document.getElementById('root')).render(<ImageEditingDialog initial={image} images={[image]} loadImage={async()=>url} saveEdit={async(_source,doc)=>window.saved.push(doc)} onChatDock={()=>{}} onSelectionChange={()=>{}} onAttachReference={async()=>{}} setCurrent={async()=>{}} download={async()=>{}} onClose={()=>window.closed=true}/>);
  `, resolveDir: process.cwd(), loader: 'tsx' }, bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' } });
  const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen=resolve; socket.onerror=reject; });
  let id=0; const pending=new Map();
  socket.onmessage=event=>{ const response=JSON.parse(event.data); if(pending.has(response.id)){pending.get(response.id)(response); pending.delete(response.id);} };
  async function call(method,params={}) { const current=++id; const result=new Promise(resolve=>pending.set(current,resolve)); socket.send(JSON.stringify({id:current,method,params})); const response=await result; if(response.error)throw Error(JSON.stringify(response.error)); return response.result; }
  async function evaluate(expression) { const result=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true}); if(result.exceptionDetails)throw Error(result.exceptionDetails.exception.description); return result.result.value; }
  async function until(expression) { for(let i=0;i<100;i++){if(await evaluate(expression))return; await new Promise(resolve=>setTimeout(resolve,30));} throw Error('Missing '+expression); }
  async function clickAt(x,y) { await call('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1}); await call('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1}); }
  try {
    await call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
    await evaluate(`document.body.innerHTML='<div id="root"></div>';const style=document.createElement('style');style.textContent=${JSON.stringify(fs.readFileSync('src/styles.css','utf8') + fs.readFileSync('src/imageEditing.css','utf8'))};document.head.appendChild(style)`);
    await evaluate(bundle.outputFiles[0].text);
    await until('document.querySelector("canvas")?.width===800');
    assert.equal(await evaluate(`document.querySelector('[aria-label="画笔粗细"]').value`),'10');
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.image-edit-actions button')].map(b=>b.textContent)`),['旋转','翻转','撤销','重做','恢复原图']);
    assert.equal(await evaluate(`(()=>{const n=document.querySelector('[aria-label="画笔粗细"]').getBoundingClientRect(),b=document.querySelector('.image-edit-actions').getBoundingClientRect();return b.left>=n.right&&Math.abs(b.top-n.top)<5})()`),true);
    await call('Emulation.setDeviceMetricsOverride',{width:900,height:900,deviceScaleFactor:1,mobile:false});
    await new Promise(resolve=>setTimeout(resolve,100));
    assert.equal(await evaluate(`(()=>{const t=document.querySelector('.image-edit-tools').getBoundingClientRect();return [...document.querySelectorAll('.image-edit-actions button')].every(b=>{const r=b.getBoundingClientRect();return r.width>0&&r.left>=t.left&&r.right<=t.right&&r.top>=t.top&&r.bottom<=t.bottom})})()`),true);
    await call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
    await new Promise(resolve=>setTimeout(resolve,100));
    await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='文字').click()`);
    assert.equal(await evaluate(`document.querySelector('[aria-label="标注尺寸"]').value`),'100');
    const position=await evaluate(`(()=>{const r=document.querySelector('.image-edit-canvas-wrap canvas').getBoundingClientRect();return {x:r.left+r.width*.35,y:r.top+r.height*.35}})()`);
    await clickAt(position.x,position.y);
    assert.equal(await evaluate('document.activeElement?.getAttribute("aria-label")'), '编辑图片文字');
    await call('Input.insertText',{text:'Hello'});
    await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    await until('!document.querySelector(".image-edit-inline-text")');
    await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='移动').click()`);
    await call('Input.dispatchMouseEvent',{type:'mousePressed',x:position.x+4,y:position.y+4,button:'left',buttons:1,clickCount:1});
    await call('Input.dispatchMouseEvent',{type:'mouseMoved',x:position.x+84,y:position.y+44,button:'left',buttons:1});
    await until(`(()=>{const c=document.querySelector('.image-edit-preview');const pixels=c.getContext('2d').getImageData(0,0,c.width,c.height).data;return pixels.some((value,i)=>i%4===3&&value>0)})()`);
    await call('Input.dispatchMouseEvent',{type:'mouseReleased',x:position.x+84,y:position.y+44,button:'left',buttons:0,clickCount:1});
    assert.equal(await evaluate(`(()=>{const canvas=document.querySelector('.image-edit-canvas-wrap canvas'),data=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;for(let i=0;i<data.length;i+=4){if(data[i]<250||data[i+1]<250||data[i+2]<250)return true}return false})()`),true);
    assert.equal(await evaluate(`[...document.querySelectorAll('button')].some(b=>b.textContent==='保存编辑')`),false);
    await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='文字').click()`);
    await call('Input.dispatchMouseEvent',{type:'mouseWheel',x:position.x,y:position.y,deltaX:0,deltaY:-100});
    await new Promise(resolve=>setTimeout(resolve,50));
    const scaled=await evaluate(`(()=>{const r=document.querySelector('.image-edit-canvas-wrap canvas').getBoundingClientRect();return {x:r.left+r.width*.65,y:r.top+r.height*.65}})()`);
    await clickAt(scaled.x,scaled.y);
    assert.equal(await evaluate('document.activeElement?.getAttribute("aria-label")'), '编辑图片文字');
    await call('Input.insertText',{text:'Cancelled'});
    await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await until('!document.querySelector(".image-edit-inline-text")');
    assert.equal(await evaluate('window.closed'),false);
    assert.equal(await evaluate(`[...document.querySelectorAll('button')].some(b=>b.textContent==='保存编辑')`),false);
  } finally { socket.close(); await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`); }
});
