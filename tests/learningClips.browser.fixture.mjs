import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const require = createRequire(import.meta.url);
const { chromium } = require('./browser-playwright.cjs');
const fixtureDirectory=fs.mkdtempSync(path.join(os.tmpdir(),'aidy-learning-browser-'));
let fixtureVideo;
const fixtureThumbnails=[];
// 沙箱环境可能禁止直接执行项目目录里的 .exe，允许用本地副本覆盖。
const ffmpeg=process.env.AIDY_FFMPEG || path.resolve('src-tauri/binaries/ffmpeg.exe');
try {
  const file=path.join(fixtureDirectory,'reference.mp4');
  execFileSync(ffmpeg,['-v','error','-f','lavfi','-i','testsrc2=s=160x90:r=24:d=3','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart','-y',file],{windowsHide:true});
  fixtureVideo=fs.readFileSync(file);
  for (const time of [0.5,1.5,2.5]) {
    fixtureThumbnails.push(execFileSync(ffmpeg,['-v','error','-ss',String(time),'-i',file,'-frames:v','1','-f','image2pipe','-c:v','mjpeg','pipe:1'],{windowsHide:true}));
  }
}finally{fs.rmSync(fixtureDirectory,{recursive:true,force:true});}
const bundle = await build({ entryPoints: ['src/main.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' }, plugins: [{ name: 'native-mock', setup(builder) {
  builder.onResolve({ filter: /^@tauri-apps\// }, args => ({ path: args.path, namespace: 'mock' }));
  builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: `export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const convertFileSrc=path=>path;export const listen=async(name,handler)=>{window.fixtureHandlers[name]=handler;return()=>{delete window.fixtureHandlers[name];}};export const getCurrentWindow=()=>({onCloseRequested:async handler=>{(window.fixtureCloseRequests??=new Set()).add(handler);return()=>window.fixtureCloseRequests.delete(handler)},destroy:async()=>{window.fixtureWindowDestroyed=true}});export const open=async()=>window.fixtureSelected;export const save=async()=>window.fixtureSavePath??null;` }));
  builder.onResolve({ filter: /\.txt\?raw$/ }, args => ({ path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')), namespace: 'raw' }));
  builder.onLoad({ filter: /.*/, namespace: 'raw' }, args => ({ contents: fs.readFileSync(args.path, 'utf8'), loader: 'text' }));
} }] });

export async function learningFixture(configure, readyRegion = '视频学习与复刻', { showScrollbars = false } = {}) {
  const browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true, ignoreDefaultArgs: showScrollbars ? ['--hide-scrollbars'] : undefined });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('https://fixture.test/**', route => {
    const thumbnail=route.request().url().match(/thumbnail-([\d.]+)\.jpg$/);
    if(thumbnail) return route.fulfill({contentType:'image/jpeg',body:fixtureThumbnails[Math.min(2,Math.floor(Number(thumbnail[1])))]});
    if(!route.request().url().endsWith('.mp4')) return route.fulfill({contentType:'text/html',body:'<div id="root"></div>'});
    const range=route.request().headers().range?.match(/bytes=(\d+)-(\d*)/);
    const start=range?Number(range[1]):0,end=range?.[2]?Math.min(Number(range[2]),fixtureVideo.length-1):fixtureVideo.length-1;
    return route.fulfill({status:range?206:200,contentType:'video/mp4',headers:{'Accept-Ranges':'bytes',...(range?{'Content-Range':`bytes ${start}-${end}/${fixtureVideo.length}`}:{})},body:fixtureVideo.subarray(start,end+1)});
  });
  await page.goto('https://fixture.test/');
  await page.addStyleTag({content:fs.readFileSync('src/styles.css','utf8')});
  await page.evaluate(()=>{
    window.__TAURI_INTERNALS__={};window.fixtureHandlers={};window.fixtureCalls=[];window.fixtureLogs=[];window.fixtureSelected='C:/source/reference.mp4';window.fixtureFail=false;window.fixtureDetectFail=false;window.fixtureRenderFail=false;window.fixtureBlock=false;
    window.fixtureContent={creationCategory:'仿古创新',storyTheme:{guide:'原学习笔记'},outline:[]};
    localStorage.setItem('ai-director-settings',JSON.stringify({autoSave:true,activeAiServiceId:'api-test',chatAiServiceId:'api-test',aiServices:[{id:'api-test',name:'API 测试',baseUrl:'https://example.com/v1',apiKey:'test',model:'vision'},{id:'local-test',name:'本地测试',baseUrl:'http://localhost:9999/v1',apiKey:'local',model:'vision',localUnified:true}]}));
    const settings=JSON.parse(localStorage.getItem('ai-director-settings'));
    settings.categoryPromptSettings={'仿古创新':{promptTemplates:[{id:'clip-test',scopeId:'storyboard',name:'片段分析',content:'逐镜描述实际视频',defaultContent:'',enabled:true,builtIn:false},{id:'script-test',scopeId:'chapter-script',name:'视频脚本',content:'按视频生成完整脚本。只返回脚本。',defaultContent:'',enabled:true,builtIn:false}],activePromptTemplateIds:{storyboard:'clip-test','chapter-script':'script-test'}}};
    localStorage.setItem('ai-director-settings',JSON.stringify(settings));
    window.fixtureRanges=[{index:1,start:0,end:1},{index:2,start:1,end:2},{index:3,start:2,end:3}];
    window.fixtureInvoke=async(command,args)=>{
      fixtureCalls.push({command,args:structuredClone(args)});
      if(command==='load_projects')return [{id:'project',name:'拉片学习',creationCategory:'仿古创新',ratio:'16:9',resolution:'1920 × 1080',path:'fixture',state:'制作中',createdAt:'2026-10-26',updatedAt:'2026-10-26',format:'',duration:'',color:'blue'}];
      if(command==='load_project_content')return structuredClone(fixtureContent);
      if(command==='save_project_content'){fixtureContent=structuredClone(args.content);return;}
      if(command==='load_api_keys')return {'api-test':'test'};
      if(command==='load_ai_request_logs')return fixtureLogs;
      if(command==='save_ai_request_log'){fixtureLogs=[args.entry,...fixtureLogs.filter(item=>item.id!==args.entry.id)];return;}
      if(command==='plan_project_images')return [];
      if(command.startsWith('get_default_'))return 'fixture';
      if(command==='validate_edit_preview_cache_directory')return args.directory;
      if(/^(get|refresh)_(doubao|deepseek)_accounts$/.test(command))return {accounts:[]};
      if(command==='import_local_media'){if(fixtureFail)throw Error('测试导入失败');return args.input.paths.map(path=>({path:'https://fixture.test/'+path.split('/').pop(),originalPath:path,byteSize:12345}));}
      if(command==='detect_learning_video_clips'){
        if(fixtureDetectFail)throw Error('测试检测失败');
        if(window.fixtureDetectBlock)return new Promise((resolve,reject)=>{window.fixtureDetectReject=reject;});
        return {duration:3,shots:structuredClone(fixtureRanges),clips:[],detector:'TransNetV2'};
      }
      if(command==='render_learning_video_clips'){
        if(fixtureRenderFail)throw Error('测试切割失败');
        const ranges=args.input.ranges??fixtureRanges;
        const result={duration:3,shots:structuredClone(ranges),clips:ranges.map((range,index)=>({shot:index+1,start:range.start,end:range.end,path:`https://fixture.test/clip-${range.start}-${range.end}.mp4`,byteSize:1000})),detector:'TransNetV2'};
        if(window.fixtureRenderBlock)return new Promise((resolve,reject)=>{window.fixtureRenderReject=reject;});
        return result;
      }
      if(command==='cancel_learning_video_clips'){window.fixtureDetectReject?.(Error('已停止'));window.fixtureRenderReject?.(Error('已停止'));return;}
      if(command==='upload_ai_file'){if(window.fixtureUploadFail)throw Error('测试上传失败');return window.fixtureUploadFileOnly?{fileId:args.input.path}:{fileId:args.input.path,url:'https://uploaded.test/'+args.input.path.split('/').pop()};}
      if(command==='chat_with_model'){
        if(fixtureBlock)return new Promise(resolve=>{window.fixtureFinish=resolve;});
        const text=args.input.messages?.[0]?.content?.[0]?.text??'';
        if(text==='按视频生成完整脚本。只返回脚本。')return window.fixtureScriptResponse??'场景一：河边 日 外\n人物：少年\n△少年走近河边。\n少年：听见水声了吗？';
        if(text.includes('JSON 对象')){
          if(window.fixtureShotResponse!==undefined)return window.fixtureShotResponse;
          const ids=[...text.matchAll(/id="([^"]+)"/g)].map(match=>match[1]);
          return JSON.stringify({shots:ids.map((id,index)=>({id,prompt:`【景别视角运镜】近景【画面内容】连续动作${index+1}【台词音效】水声`}))});
        }
        return '【景别视角运镜】近景【画面内容】连续动作【台词音效】水声';
      }
      if(command==='generate_video_thumbnail'){
        if(args.time===undefined)throw Error('No source thumbnail in fixture');
        if(window.fixtureThumbnailFail)throw Error('测试缩略图失败');
        return `https://fixture.test/thumbnail-${args.time}.jpg`;
      }
      if(command==='reveal_learning_video')return;
      if(command==='save_api_keys')return;
      if(command==='read_media_file_metadata')return {byteSize:12345,frameRate:window.fixtureFrameRate??24};
      return null;
    };
  });
  if (configure) await configure(page);
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.locator('.project-card').first().dblclick();
  await page.getByRole('region',{name:readyRegion,exact:true}).waitFor();
  return {browser,page,errors};
}
export async function importReference(page) {
  await page.getByRole('button',{name:'选择视频',exact:true}).click();
  await page.waitForFunction(()=>fixtureContent.mediaLibrary?.learningReferenceVideo?.duration>0);
}
export async function extractClips(page) {
  await page.getByRole('button',{name:'生成全部片段',exact:true}).click();
  await page.waitForFunction(()=>fixtureContent.mediaLibrary?.learningReferenceVideo?.clips?.length===3);
}

export async function prepareDraft(page) {
  await page.evaluate(()=>{fixtureRenderBlock=true;fixtureRenderReject=undefined;});
  await page.getByRole('button',{name:'生成全部片段',exact:true}).click();
  await page.waitForFunction(()=>!!window.fixtureRenderReject);
  await page.getByRole('button',{name:'停止',exact:true}).click();
  await page.getByRole('button',{name:'停止',exact:true}).waitFor({state:'detached'});
  await page.evaluate(()=>{fixtureRenderBlock=false;});
}

export async function seekLearningTime(page,time) {
  await page.getByLabel('参考视频播放器').evaluate((video,time)=>{video.pause();video.currentTime=time;},time);
  await page.waitForFunction(time=>Math.abs(Number(document.querySelector('[aria-label="整视频播放位置"]').getAttribute('aria-valuenow'))-time)<0.01,time);
}

export async function recutSecondShot(page, time) {
  await seekLearningTime(page,1.5);
  await page.getByRole('button',{name:'合并镜头2与上一镜',exact:true}).click();
  await seekLearningTime(page,time);
  await page.getByRole('button',{name:'在当前时间补切',exact:true}).click();
}

// Load historical saved ranges, including gaps from projects created before the remove control was retired.
export async function loadSavedDraft(page, ranges) {
  await page.getByRole('button',{name:'返回项目',exact:true}).click();
  await page.evaluate(ranges=>{
    const library=fixtureContent.mediaLibrary;
    const active=library.learningReferenceVideo;
    const draftShots=ranges.map(([start,end],index)=>({index:index+1,start,end}));
    library.learningReferenceVideo={...active,draftShots};
    library.learningReferenceVideos=library.learningReferenceVideos.map(video=>video.path===active.path?{...video,draftShots}:video);
  },ranges);
  await page.locator('.project-card').first().dblclick();
  await page.getByRole('region',{name:'视频学习与复刻'}).waitFor();
  await page.waitForFunction(()=>document.querySelector('[aria-label="参考视频播放器"]')?.readyState>=1);
}
