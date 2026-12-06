import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { build } from 'esbuild';

const port = process.env.AIDY_TEST_CDP_PORT;
test('preview dialog edits the prompt and regenerates beside the image', { skip: !port }, async () => {
  const bundle = await build({ stdin: { contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { ImageEditingDialog } from './src/ImageEditingDialog';
    const canvas = document.createElement('canvas'); canvas.width=800; canvas.height=500;
    canvas.getContext('2d').fillStyle='white'; canvas.getContext('2d').fillRect(0,0,800,500);
    const url=canvas.toDataURL();
    window.images=[
      {id:'first',name:'陆青铭',category:'character',url,source:'AI 图片生成',prompt:'古装男子，束发，粗布衣，正面立绘'},
      {id:'second',name:'雨夜屋檐',category:'scene',url,source:'AI 图片生成',prompt:'雨夜，青瓦屋檐，冷色调'},
      {id:'third',name:'未记录素材',category:'other',url,source:'导入参考图'}
    ];
    window.regeneratedImage={id:'regenerated',name:'陆青铭 · 新版本',category:'character',url,source:'AI 图片生成',prompt:'古装男子，束发，粗布衣，正面立绘，侧光'};
    window.savedPrompts=[]; window.regenerated=[]; window.copied=null;
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copied=text}}});
    createRoot(document.getElementById('root')).render(<ImageEditingDialog initial={window.images[0]} images={window.images} previewImageIds={['first','second','third']} loadImage={async()=>url} saveEdit={async()=>{}}
      onSavePrompt={async(image,prompt)=>window.savedPrompts.push({id:image.id,prompt})}
      onRegenerate={async(image,prompt,options)=>{window.regenerated.push({id:image.id,prompt,options});return window.regeneratedImage;}}
      onChatDock={()=>{}} onSelectionChange={()=>{}} onAttachReference={async()=>{}} setCurrent={async()=>{}} download={async()=>{}} onClose={()=>window.closed=true}/>);
  `, resolveDir: process.cwd(), loader: 'tsx' }, bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' } });
  const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen=resolve; socket.onerror=reject; });
  let id=0; const pending=new Map();
  socket.onmessage=event=>{ const response=JSON.parse(event.data); if(pending.has(response.id)){pending.get(response.id)(response); pending.delete(response.id);} };
  async function call(method,params={}) { const current=++id; const result=new Promise(resolve=>pending.set(current,resolve)); socket.send(JSON.stringify({id:current,method,params})); const response=await result; if(response.error)throw Error(JSON.stringify(response.error)); return response.result; }
  async function evaluate(expression) { const result=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true}); if(result.exceptionDetails)throw Error(result.exceptionDetails.exception.description); return result.result.value; }
  async function until(expression) { for(let i=0;i<100;i++){if(await evaluate(expression))return; await new Promise(resolve=>setTimeout(resolve,30));} throw Error('Missing '+expression+'\n'+await evaluate('document.body.innerText')); }
  async function click(text) { await evaluate(`(()=>{const button=[...document.querySelectorAll('.image-preview-prompt button')].find(item=>item.textContent===${JSON.stringify(text)});if(!button||button.disabled)throw Error('Unavailable '+${JSON.stringify(text)});button.click()})()`); }
  const promptValue = () => evaluate(`document.querySelector('.image-preview-prompt-body textarea').value`);
  try {
    await call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
    await evaluate(`document.body.innerHTML='<div id="root"></div>';const style=document.createElement('style');style.textContent=${JSON.stringify(fs.readFileSync('src/styles.css','utf8') + fs.readFileSync('src/imageEditing.css','utf8'))};document.head.appendChild(style)`);
    await evaluate(bundle.outputFiles[0].text);
    await until('document.querySelector("canvas")?.width===800');
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.image-workbench-body')).gridTemplateColumns.split(' ').length`),2);
    assert.equal(await evaluate(`(()=>{const image=document.querySelector('.image-workbench-center').getBoundingClientRect(),panel=document.querySelector('.image-preview-prompt').getBoundingClientRect();return panel.left>=image.right-1&&panel.width>200})()`),true);
    assert.equal(await promptValue(),'古装男子，束发，粗布衣，正面立绘');
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.image-preview-prompt-meta strong')].map(item=>item.textContent)`),['陆青铭','AI 图片生成']);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.image-preview-prompt button')].map(button=>button.textContent)`),['发送图片','重新生成','复制']);
    await click('复制');
    await until('window.copied==="古装男子，束发，粗布衣，正面立绘"');
    assert.equal(await evaluate(`[...document.querySelectorAll('.image-preview-prompt button')].find(button=>button.textContent==='已复制')!==undefined`),true);
    await evaluate(`[...document.querySelectorAll('button')].find(button=>button.textContent==='下一张').click()`);
    await until('document.querySelector(".image-preview-prompt-body textarea")?.value==="雨夜，青瓦屋檐，冷色调"');
    assert.equal(await evaluate(`document.querySelector('.image-preview-prompt-actions').textContent`),'发送图片重新生成复制');
    await evaluate(`[...document.querySelectorAll('button')].find(button=>button.textContent==='下一张').click()`);
    await until('document.querySelector(".image-preview-prompt-body textarea")?.value===""');
    assert.equal(await evaluate(`[...document.querySelectorAll('.image-preview-prompt button')].filter(button=>button.textContent!=='发送图片').every(button=>button.disabled)`),true);
    assert.equal(await evaluate(`document.querySelector('.image-preview-prompt').hasAttribute('hidden')`),false);
    assert.equal(await evaluate(`document.querySelectorAll('.image-workbench-tabs').length`),0);
    await evaluate(`[...document.querySelectorAll('button')].find(button=>button.textContent==='上一张').click()`);
    await evaluate(`[...document.querySelectorAll('button')].find(button=>button.textContent==='上一张').click()`);
    await until('document.querySelector(".image-preview-prompt-body textarea")?.value==="古装男子，束发，粗布衣，正面立绘"');
    await evaluate(`(()=>{const area=document.querySelector('.image-preview-prompt-body textarea');area.focus();area.select();})()`);
    await call('Input.insertText',{text:'古装男子，束发，粗布衣，正面立绘，侧光'});
    await until('document.querySelector(".image-preview-prompt-body textarea").value.endsWith("侧光")');
    assert.equal(await evaluate(`!!document.querySelector('.image-preview-prompt-hint')`),true);
    await evaluate(`document.querySelector('.image-preview-prompt-body textarea').blur()`);
    await until('window.savedPrompts.length===1');
    assert.deepEqual(await evaluate('window.savedPrompts[0]'),{id:'first',prompt:'古装男子，束发，粗布衣，正面立绘，侧光'});
    await click('发送图片');
    assert.equal(await evaluate(`[...document.querySelectorAll('.image-preview-prompt button')].find(button=>button.textContent==='发送图片').getAttribute('aria-pressed')`),'true');
    await click('重新生成');
    await until('window.regenerated.length===1');
    assert.equal(await evaluate('window.regenerated[0].id'),'first');
    assert.equal(await evaluate('window.regenerated[0].prompt'),'古装男子，束发，粗布衣，正面立绘，侧光');
    assert.equal(await evaluate('window.regenerated[0].options.referenceDataUrl.startsWith("data:image/png;")'),true);
    await until('document.body.textContent.includes("陆青铭 · 新版本")');
    assert.equal(await promptValue(),'古装男子，束发，粗布衣，正面立绘，侧光');
    assert.equal(await evaluate(`document.body.textContent.includes('已重新生成，新版本已加入素材库')`),true);
  } finally { socket.close(); await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`); }
});
