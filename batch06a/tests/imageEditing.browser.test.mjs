import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { build } from 'esbuild';
import {execFileSync} from 'node:child_process';

const port = process.env.AIDY_TEST_CDP_PORT;
test('media editor switches images, audio and video while preserving the shared chat and edit history', { skip: !port }, async () => {
  fs.mkdirSync('tmp',{recursive:true});
  execFileSync('src-tauri/binaries/ffmpeg.exe',['-v','error','-y','-f','lavfi','-i','testsrc2=size=160x120:rate=20:duration=2','-f','lavfi','-i','sine=frequency=440:duration=2','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest','tmp/media-editor-fixture.mp4'],{windowsHide:true});
  execFileSync('src-tauri/binaries/ffmpeg.exe',['-v','error','-y','-f','lavfi','-i','sine=frequency=440:duration=2','tmp/media-editor-fixture.wav'],{windowsHide:true});
  const bundle = await build({ stdin: { contents: `
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import {ImageEditingDialog} from './src/ImageEditingDialog';
    import {SharedPanelDock} from './src/SharedPanelDock';
    import {AiAssistantPanel} from './src/main';
    const canvas = document.createElement('canvas'); canvas.width=120;canvas.height=80;
    canvas.getContext('2d').fillStyle='#ffffff';canvas.getContext('2d').fillRect(0,0,120,80);
    window.original=canvas.toDataURL();window.saves=[];window.calls=[];window.currents=[];
    window.mediaSaves=[];window.assetAttachments=[];window.screenshots=[];window.images=[{id:'original',category:'character',name:'原图',url:window.original},{id:'audio',kind:'audio',category:'audio',name:'测试音频',url:${JSON.stringify('data:audio/wav;base64,'+fs.readFileSync('tmp/media-editor-fixture.wav').toString('base64'))}},{id:'video',kind:'video',category:'edit',name:'测试视频',url:${JSON.stringify('data:video/mp4;base64,'+fs.readFileSync('tmp/media-editor-fixture.mp4').toString('base64'))}}];
    window.images[0].imageEdit={sourceId:'original',copyId:'legacy-copy',operations:[{kind:'rotate'}],cursor:1};
    window.references=[];window.mountCount=0;
    function Chat({dock}){const [draft,setDraft]=React.useState('草稿');const [messages,setMessages]=React.useState([]);React.useEffect(()=>{window.mountCount++;window.addReference=ref=>new Promise((resolve,reject)=>{window.references.push(ref);document.dispatchEvent(new CustomEvent('ai-director-editor-reference',{detail:{attachment:{name:ref.name,path:ref.id,kind:'image',dataUrl:ref.dataUrl,size:100},resolve,reject}}));});},[]);return <AiAssistantPanel music={{busy:false,mode:"instrumental",message:"",error:""}} musicOpen={false} audioApiServices={[]} onOpenMusic={()=>{}} onManageAudioProvider={()=>{}} onSelectAudioProvider={()=>{}} collapsed={false} onCollapse={()=>{}} onResizeStart={()=>{}} onResetWidth={()=>{}} aiBusy={false} aiError="" createAiDraft={async()=>{}} aiDrafts={[]} onDiscardDraft={()=>{}} applyDraft={()=>{}} messages={messages} draftMessage={draft} setDraftMessage={setDraft} sendMessage={async(attachments)=>{window.calls.push({draft,attachments});setDraft('');setMessages([{role:'user',text:draft,attachments},{role:'assistant',text:'已生成',generatedImages:[window.original]}]);return true;}} gradioSettings={{ratio:'16:9',sizeIndex:1,steps:4,engine:'selflift',lowresScale:0.5,transitionStep:2}} setGradioSettings={()=>{}} projectRatio="16:9" onNewChat={()=>{setMessages([]);setDraft('');}} chatHistory={[]} activeChatId={null} activeChatTitle="测试对话" onSelectHistory={()=>{}} onDeleteHistory={()=>{}} aiServices={[]} imageApiServices={[{id:'test',name:'测试图片服务商',apiKey:'fixture-only',baseUrl:'https://example.invalid',model:'test'}]} videoApiServices={[]} activeProvider={{category:'image',serviceId:'test'}} selectedProviderIds={{image:'test',agent:'',video:''}} onSelectProvider={()=>{}} onManageProviders={()=>{}} libraryAssets={[]} onOpenGeneratedImage={async()=>dock?.openImage(window.images[0],'preview')} onOpenAttachment={async()=>dock?.openImage(window.images[0],'preview')} onDropGeneratedImage={async()=>{}} editorImageActions={dock?{open:async()=>dock.openImageInCenter(window.images[0]),setCurrent:async()=>window.currents.push('generated'),attach:async(id,snapshot)=>snapshot?dock.attachSnapshot(snapshot):window.addReference({id:'dropped',name:'编辑快照',dataUrl:window.original})}:undefined}/>;}
    function Harness(){const [open,setOpen]=React.useState(true);const [dock,setDock]=React.useState(null);window.mount=()=>setOpen(true);return <><SharedPanelDock destination={dock?.element??null}><Chat dock={dock}/></SharedPanelDock>{open&&<ImageEditingDialog initial={window.reopenImage ?? window.images[0]} images={window.images}
      loadImage={async image=>window.original} saveEdit={async(source,document,dataUrl)=>{window.saveAttempts=(window.saveAttempts||0)+1;if(window.failImageSave)throw Error('保存测试失败');if(window.blockImageSave)await new Promise(resolve=>window.releaseImageSave=resolve);window.saves.push({document,dataUrl});window.images.push({id:document.copyId,name:'原图 · 版本 '+(window.saves.length+1),category:'edit',url:dataUrl,imageEdit:document});window.reopenImage=window.images[window.images.length-1];}}
      onChatDock={setDock} onSelectionChange={image=>window.selection=image} onAttachReference={async ref=>window.addReference(ref)}
      resolveMediaSource={async source=>source.url} readWaveform={async()=>[.1,.3,.8,.6,.2]}
      saveMediaEdit={async(source,document)=>{window.mediaSaves.push(document);if(window.blockSave)await new Promise(resolve=>window.releaseSave=resolve);source.mediaEdit=document;const copy={...source,id:document.copyId,name:source.name+' · 编辑副本',mediaEdit:document};const index=window.images.findIndex(item=>item.id===copy.id);if(index<0)window.images.push(copy);else window.images[index]=copy;return copy;}}
      onAttachAsset={async asset=>{window.assetAttachments.push(asset);await new Promise((resolve,reject)=>document.dispatchEvent(new CustomEvent('ai-director-editor-reference',{detail:{attachment:{name:asset.name,path:asset.id,kind:asset.kind,dataUrl:(!asset.kind||asset.kind===\"image\")?asset.url:undefined,size:100},resolve,reject}})));}}
      saveScreenshot={async(name,dataUrl)=>window.screenshots.push({name,dataUrl})}
      setCurrent={async image=>window.currents.push(image.id)} download={async()=>{}} onClose={()=>setOpen(false)}/>}</>;}
    window.root=createRoot(document.getElementById('root'));window.root.render(<Harness/>);`, resolveDir: process.cwd(), loader: 'tsx' }, bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty', '.txt': 'text' }, plugins:[{name:'test-panel-export',setup(builder){builder.onLoad({filter:/[\\/]src[\\/]main\.tsx$/},args=>({contents:fs.readFileSync(args.path,'utf8').replace('function AiAssistantPanel(', 'export function AiAssistantPanel(').replace(/createRoot\(document\.getElementById\("root"\)!\)\.render\([^\n]+\);/,''),loader:'tsx'}));}}] });
  const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve,reject) => { socket.onopen=resolve;socket.onerror=reject; });
  let id=0;const pending=new Map();socket.onmessage=event=>{const response=JSON.parse(event.data);if(response.method==="Runtime.exceptionThrown")console.error(response.params.exceptionDetails.exception?.description);if(pending.has(response.id)){pending.get(response.id)(response);pending.delete(response.id);}};
  async function call(method,params={}) { const current=++id;const result=new Promise(resolve=>pending.set(current,resolve));socket.send(JSON.stringify({id:current,method,params}));const response=await result;if(response.error)throw Error(JSON.stringify(response.error));return response.result; }
  async function evaluate(expression) { const result=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception.description);return result.result.value; }
  async function until(expression) { for(let i=0;i<100;i++){if(await evaluate(expression))return;await new Promise(resolve=>setTimeout(resolve,30));}throw Error('Missing '+expression+'\n'+await evaluate('document.body.innerText')); }
  async function click(text) { await evaluate(`(()=>{const button=[...document.querySelectorAll('button')].find(item=>item.textContent===${JSON.stringify(text)});if(!button||button.disabled)throw Error('Unavailable '+${JSON.stringify(text)});button.click()})()`); }
  try {
    await call('Page.enable');await call('Runtime.enable');await call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
    await evaluate(`document.body.innerHTML='<div id="root"></div>';window.confirm=()=>true;const style=document.createElement('style');style.textContent=${JSON.stringify(fs.readFileSync('src/styles.css','utf8') + fs.readFileSync('src/imageEditing.css','utf8') + '\nbody {margin:0;font-family:Arial,sans-serif;background:#090d15} * {box-sizing:border-box}')};document.head.appendChild(style);`);
    await evaluate(bundle.outputFiles[0].text);
    await until('document.querySelector("canvas")?.width===120');
    await click('旋转');
    await evaluate(`window.snapshotCalls=0;window.originalToBlob=HTMLCanvasElement.prototype.toBlob;HTMLCanvasElement.prototype.toBlob=function(...args){window.snapshotCalls++;return window.originalToBlob.apply(this,args)};window.blockReference=e=>e.detail.error='附件已满';document.addEventListener('ai-director-attachment-preflight',window.blockReference)`);
    await evaluate(`(()=>{const transfer=new DataTransfer();transfer.setData('application/x-aidy-image','original');document.querySelector('.image-workbench-shared-chat').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));})()`);await until('document.body.textContent.includes("附件已满")');
    assert.equal(await evaluate('window.snapshotCalls'),0);
    await evaluate(`document.removeEventListener('ai-director-attachment-preflight',window.blockReference)`);
    await new Promise(resolve=>setTimeout(resolve,1200));assert.equal(await evaluate('window.saves.length'),0);
    await evaluate('document.querySelector("[aria-label=关闭素材编辑]").click()');await until('!!document.querySelector("[role=alertdialog]")');
    await click('取消');assert.equal(await evaluate('!!document.querySelector("[role=alertdialog]")'),false);
    await evaluate('window.failImageSave=true');await click('保存编辑');await until('document.body.textContent.includes("保存失败")');assert.equal(await evaluate('window.saves.length'),0);
    await evaluate('window.failImageSave=false;window.blockImageSave=true');await click('重试保存');await until('window.saveAttempts===2');
    assert.equal(await evaluate('[...document.querySelectorAll("button")].find(button=>button.textContent==="保存编辑").disabled'),true);
    await evaluate('document.querySelector("[aria-label=关闭素材编辑]").click()');assert.equal(await evaluate('!!document.querySelector(".image-workbench")'),true);
    await evaluate('window.blockImageSave=false;window.releaseImageSave()');await until('window.saves.length===1');await until('document.body.textContent.includes("已保存")');
    assert.deepEqual(await evaluate('({width:document.querySelector("canvas").width,height:document.querySelector("canvas").height})'),{width:80,height:120});
    assert.equal(await evaluate(`(()=>{const input=document.querySelector('input');return input.dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true,cancelable:true}));})()`),true);
    assert.equal(await evaluate('document.querySelector("canvas").width'),80);
    assert.equal(await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true,cancelable:true}))`),false);
    assert.equal(await evaluate('document.querySelector("canvas").width'),120);
    await click('保存编辑');await until('window.saves.length===2');await until('document.body.textContent.includes("已保存")');assert.equal(await evaluate('document.querySelector("canvas").width'),120);
    assert.equal(await evaluate(`(()=>{const input=document.querySelector('input');return input.dispatchEvent(new KeyboardEvent('keydown',{key:'y',ctrlKey:true,bubbles:true,cancelable:true}));})()`),true);
    assert.equal(await evaluate('document.querySelector("canvas").width'),120);
    assert.equal(await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'y',ctrlKey:true,bubbles:true,cancelable:true}))`),false);
    assert.equal(await evaluate('document.querySelector("canvas").width'),80);
    await click('保存编辑');await until('window.saves.length===3');await until('document.body.textContent.includes("已保存")');assert.equal(await evaluate('document.querySelector("canvas").width'),80);
    assert.equal(await evaluate('new Set(window.saves.map(item=>item.document.copyId)).size'),3);
    assert.equal(await evaluate('window.images[0].imageEdit.copyId'),'legacy-copy');
    assert.deepEqual(await evaluate('window.saves.map(item=>item.document.cursor)'),[1,0,1]);
    assert.equal(await evaluate('[...document.querySelectorAll("button")].find(button=>button.textContent==="保存编辑").disabled'),true);
    await until('!!document.querySelector(".image-workbench-shared-chat .workspace-ai")');
    assert.equal(await evaluate('window.mountCount'),1);
    await evaluate(`(()=>{const transfer=new DataTransfer();transfer.setData('application/x-aidy-image',window.saves[2].document.copyId);document.querySelector('.image-workbench-shared-chat').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));})()`);await until('!!document.querySelector(".ai-attachment-chips img")');
    assert.notEqual(await evaluate('document.querySelector(".ai-attachment-chips img").src'),await evaluate('window.original'));
    await evaluate(`(()=>{const textarea=document.querySelector('textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(textarea,'参考图修改');textarea.dispatchEvent(new Event('input',{bubbles:true}));window.chatNode=textarea;})()`);
    await evaluate('void (window.chatNode=document.querySelector("textarea"))');await evaluate('document.querySelector("[aria-label=生成图片]").click()');await until('window.calls.length===1');
    assert.equal(await evaluate('window.calls[0].draft'),'参考图修改');
    assert.equal(await evaluate('window.calls[0].attachments.length'),1);
    await click('在中间打开');await until('document.querySelector("canvas").width===120');
    assert.equal(await evaluate('window.selection.id'),'original');
    await click('撤销');assert.equal(await evaluate('document.querySelector("canvas").width'),80);
    await evaluate(`(()=>{const textarea=document.querySelector('textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(textarea,'参考图修改');textarea.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await evaluate(`(()=>{const transfer=new DataTransfer();transfer.setData('application/x-aidy-image',window.saves[2].document.copyId);document.querySelector('.image-workbench-shared-chat').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));})()`);await until('document.querySelectorAll(".ai-attachment-chips img").length===1');
    if (process.env.AIDY_TEST_SCREENSHOT) { const shot=await call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(process.env.AIDY_TEST_SCREENSHOT,Buffer.from(shot.data,'base64')); }
    await evaluate(`document.querySelector('[aria-label="关闭素材编辑"]').click()`);await until('!!document.querySelector("[role=alertdialog]")');await click('不保存');await until('!document.querySelector("canvas")');
    assert.equal(await evaluate('window.chatNode===document.querySelector("textarea") && document.querySelector("textarea").value==="参考图修改"'),true);
    assert.equal(await evaluate('document.querySelectorAll(".ai-attachment-chips img").length'),1);
    assert.equal(await evaluate('window.mountCount'),1);
    await evaluate('window.mount()');await until('document.querySelector("canvas")?.width===80');assert.equal(await evaluate('window.mountCount'),1);assert.equal(await evaluate('window.chatNode===document.querySelector("textarea")'),true);await click('撤销');await click('保存编辑');await until('window.saves.length===4');await until('document.body.textContent.includes("已保存")');
    assert.equal(await evaluate('window.saves[3].document.cursor'),0);
    assert.equal(await evaluate('window.saves.every(item=>item.document.sourceId==="original")'),true);
    async function gesture(start,end) { await evaluate(`(()=>{const canvas=document.querySelector('canvas'),rect=canvas.getBoundingClientRect();canvas.setPointerCapture=()=>{};const send=(type,point)=>canvas.dispatchEvent(new PointerEvent(type,{pointerId:1,button:0,buttons:1,bubbles:true,clientX:rect.left+point[0]*rect.width/canvas.width,clientY:rect.top+point[1]*rect.height/canvas.height}));send('pointerdown',${JSON.stringify(start)});send('pointermove',${JSON.stringify(end)});send('pointerup',${JSON.stringify(end)});})()`); }
    await click('画笔');await gesture([10,10],[60,10]);await click('保存编辑');await until('window.saves.length===5');await until('document.body.textContent.includes("已保存")');
    assert.equal(await evaluate('document.querySelector("canvas").getContext("2d").getImageData(30,10,1,1).data[1]'),68);
    assert.equal(await evaluate('window.saves[4].document.operations.length'),1); // New edit discards the undone rotation branch.
    await click('裁切');await gesture([0,0],[60,40]);await click('应用裁切');await click('保存编辑');await until('window.saves.length===6');await until('document.body.textContent.includes("已保存")');
    assert.deepEqual(await evaluate('({width:document.querySelector("canvas").width,height:document.querySelector("canvas").height})'),{width:60,height:40});
    assert.equal(await evaluate('document.querySelector("canvas").width'),60);
    await click('恢复原图');await click('保存编辑');await until('window.saves.length===7');await until('document.body.textContent.includes("已保存")');assert.equal(await evaluate('document.querySelector("canvas").width'),120);
    await evaluate(`(()=>{const stage=document.querySelector('.image-edit-stage');stage.style.flex='none';stage.style.width='150px';stage.style.height='80px';})()`);
    await until('document.querySelector(".image-edit-canvas-wrap canvas").getBoundingClientRect().width<90');
    await evaluate(`document.querySelector('.image-edit-stage').dispatchEvent(new WheelEvent('wheel',{deltaY:-100,bubbles:true}))`);
    await until('document.querySelector(".image-workbench-center footer").textContent.includes("110%")');
    const geometry=await evaluate(`(()=>{const [base,preview]=document.querySelectorAll('.image-edit-canvas-wrap canvas');const a=base.getBoundingClientRect(),b=preview.getBoundingClientRect();return {aspect:a.width/a.height,left:a.left-b.left,top:a.top-b.top,width:a.width-b.width,height:a.height-b.height};})()`);
    assert.ok(Math.abs(geometry.aspect-1.5)<.01);
    assert.ok(Object.entries(geometry).filter(([key])=>key!=='aspect').every(([,value])=>Math.abs(value)<.1));
    await click('矩形');
    await evaluate(`(()=>{const canvas=document.querySelector('.image-edit-canvas-wrap canvas'),rect=canvas.getBoundingClientRect();canvas.setPointerCapture=()=>{};window.editorPointer=(type,x,y)=>canvas.dispatchEvent(new PointerEvent(type,{pointerId:1,button:0,buttons:1,bubbles:true,clientX:rect.left+x*rect.width/canvas.width,clientY:rect.top+y*rect.height/canvas.height}));window.editorPointer('pointerdown',10,10);window.editorPointer('pointermove',40,40);})()`);
    await until('document.querySelector(".image-edit-preview").getContext("2d").getImageData(10,20,1,1).data[3]>0');
    assert.equal(await evaluate('document.querySelector(".image-edit-canvas-wrap canvas").getContext("2d").getImageData(10,20,1,1).data[1]'),255);
    await evaluate(`window.editorPointer('pointerup',40,40);window.editorPointer('pointerdown',50,10);window.editorPointer('pointermove',80,40);window.editorPointer('pointerup',80,40)`);
    await click('保存编辑');await until('window.saves.length===8');await until('document.body.textContent.includes("已保存")');await until('document.body.textContent.includes("已保存")');
    assert.equal(await evaluate('window.saves[7].document.cursor'),2);
    assert.deepEqual(await evaluate('window.saves[7].document.operations.map(item=>item.points.map(point=>[Math.round(point.x),Math.round(point.y)]))'),[[[10,10],[40,40]],[[50,10],[80,40]]]);
    assert.equal(await evaluate('document.querySelector(".image-edit-preview").getContext("2d").getImageData(10,20,1,1).data[3]'),0);
    await evaluate(`(()=>{const stage=document.querySelector('.image-edit-stage');stage.style.flex='';stage.style.width='';stage.style.height='';})()`);
    await evaluate(`(()=>{const transfer=new DataTransfer();transfer.setData('application/x-aidy-image',window.saves[7].document.copyId);document.querySelector('.image-workbench-shared-chat').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));})()`);
    await until('document.querySelectorAll(".ai-attachment-chips img").length===2');
    assert.equal(await evaluate('window.references.at(-1).dataUrl.startsWith("data:image/png;")'),true);
    assert.equal(await evaluate('window.mountCount'),1);
    async function selectAsset(name){await evaluate(`document.querySelector('.image-workbench-library [title="${name}"]').click()`);}
    async function editNumber(label,value){await evaluate(`(()=>{const input=document.querySelector('[aria-label="${label}"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'${value}');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);await evaluate(`document.querySelector('[aria-label="${label}"]').dispatchEvent(new FocusEvent('focusout',{bubbles:true}))`);}
    await click('旋转');await click('音频');assert.equal(await evaluate('document.querySelectorAll(".edit-bin-card").length'),1);await selectAsset('测试音频');await until('!!document.querySelector("[role=alertdialog]")');await click('取消');assert.equal(await evaluate('window.selection.id'),await evaluate('window.saves[2].document.copyId'));await selectAsset('测试音频');await click('不保存');await until('!!document.querySelector("audio") && !!document.querySelector("[aria-label=原始音频波形] svg line")');assert.equal(await evaluate('window.saves.length'),8);
    await evaluate('window.blockSave=true');await editNumber('终点（秒）',1.5);await until('window.mediaSaves.length===1');
    await evaluate('document.querySelector("[aria-label=关闭素材编辑]").click()');assert.equal(await evaluate('!!document.querySelector(".image-workbench")'),true);
    await evaluate('window.blockSave=false;window.releaseSave()');await until('document.body.textContent.includes("已保存")');
    await click('撤销');await until('window.mediaSaves.length===2');assert.equal(await evaluate('window.mediaSaves[1].cursor'),0);
    await click('重做');await until('window.mediaSaves.length===3');await editNumber('淡入（秒）',.2);await until('window.mediaSaves.length===4');
    await click('添加为附件 · 可拖入对话');await until('window.assetAttachments.some(item=>item.kind==="audio")');
    await click('恢复原始素材');await until('window.mediaSaves.length===5');assert.equal(await evaluate('window.mediaSaves[4].cursor'),0);
    await evaluate('document.querySelector(".edit-bin-filter button:last-child").click()');await selectAsset('测试视频');await until('!!document.querySelector(".temporal-media-stage video") && document.querySelector("[aria-label=终点（秒）]").value>0');
    await click('旋转');await until('window.mediaSaves.length===6');assert.equal(await evaluate('window.mediaSaves[5].history[1].rotation'),90);
    await editNumber('裁切宽度',50);await until('window.mediaSaves.length===7');assert.equal(await evaluate('window.mediaSaves[6].history[2].crop.width'),.5);
    await until('document.querySelector(".temporal-media-stage video").readyState>=2');await click('截图');await until('window.screenshots.length===1');assert.equal(await evaluate('window.screenshots[0].dataUrl.startsWith("data:image/png;")'),true);
    if (process.env.AIDY_TEST_SCREENSHOT) { const shot=await call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(process.env.AIDY_TEST_SCREENSHOT.replace('.png','-video.png'),Buffer.from(shot.data,'base64')); }
    await click('项目素材');await selectAsset('原图');await until('!!document.querySelector("canvas")');assert.equal(await evaluate('window.mountCount'),1);
    await click('旋转');await evaluate('document.querySelector("[aria-label=关闭素材编辑]").click()');await until('!!document.querySelector("[role=alertdialog]")');await click('保存');await until('!document.querySelector(".image-workbench")');assert.equal(await evaluate('window.saves.length'),9);
  } finally { socket.close();await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`); }
});
