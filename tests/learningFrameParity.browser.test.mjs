import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
const require=createRequire(import.meta.url);
const { chromium } = require('./browser-playwright.cjs');
const ffmpeg=path.resolve('src-tauri/binaries/ffmpeg.exe');
const run=args=>execFileSync(ffmpeg,['-v','error',...args],{windowsHide:true});
const bundle=await build({stdin:{contents:`
import React,{useState}from'react';import{createRoot}from'react-dom/client';
import{LearningVideoEditor}from'./src/LearningVideoEditor';
function Fixture(){const [video,setVideo]=useState(window.reference);return <LearningVideoEditor projectId="test" reference={video} references={[video]} analysis="" onReferenceChange={setVideo} onSelectReference={()=>{}} onRenameReference={()=>{}} onRemoveReference={()=>{}} onAnalysisChange={()=>{}} onFlush={()=>{}} providerPicker={null} canAnalyze={false} directVideoReason="" onAnalyze={async()=>''}/>}
createRoot(document.getElementById('root')).render(<Fixture/>);`,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,format:'iife',jsx:'automatic',plugins:[{name:'native-mock',setup(b){b.onResolve({filter:/^@tauri-apps\//},()=>({path:'mock',namespace:'mock'}));b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const convertFileSrc=p=>p;export const invoke=async()=>{throw Error("no thumbnail")};export const open=async()=>null;export const listen=async()=>()=>{};'}));}}]});

for(const fps of [24,25])test(`${fps}fps source timecodes carry correctly and real cut previews display the same decoded frame`,{timeout:60000},async()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'learning-frame-parity-'));
 const browser=await chromium.launch({executablePath:require('../scripts/edge-browser.cjs').edgeExecutable(),headless:true});
 try {
  const source=path.join(directory,'source.mp4'),clip=path.join(directory,'clip.mp4');
  // Adjacent frames alternate dark and light, making a one-frame error visible.
  run(['-f','lavfi','-i',`nullsrc=s=160x90:r=${fps}:d=19.84,geq=lum='if(mod(N,2),220,30)':cb=128:cr=128`,'-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart','-y',source]);
  const start=fps===25?16.64:400/fps,end=start+2,target=start+1/fps;
  run(['-ss',String(start),'-i',source,'-t','2','-c:v','libx264','-crf','18','-fps_mode','vfr','-pix_fmt','yuv420p','-movflags','+faststart','-y',clip]);
  const media={source:fs.readFileSync(source),clip:fs.readFileSync(clip)};
  const page=await browser.newPage({viewport:{width:1600,height:1000}});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('https://parity.test/**',route=>{
   const match=route.request().url().match(/\/(source|clip)\.mp4$/);
   if(!match)return route.fulfill({contentType:'text/html',body:'<div id="root"></div>'});
   const bytes=media[match[1]],range=route.request().headers().range?.match(/bytes=(\d+)-(\d*)/);
   const first=range?Number(range[1]):0,last=range?.[2]?Math.min(Number(range[2]),bytes.length-1):bytes.length-1;
   return route.fulfill({status:range?206:200,contentType:'video/mp4',headers:{'Accept-Ranges':'bytes',...(range?{'Content-Range':`bytes ${first}-${last}/${bytes.length}`}:{})},body:bytes.subarray(first,last+1)});
  });
  await page.goto('https://parity.test/');
  await page.addStyleTag({content:fs.readFileSync('src/styles.css','utf8')});
  await page.evaluate(({fps,start,end})=>{window.reference={path:'https://parity.test/source.mp4',originalPath:'source.mp4',name:'source.mp4',byteSize:123,frameRate:fps,clips:[{shot:1,start,end,path:'https://parity.test/clip.mp4',byteSize:123}]};},{fps,start,end});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.waitForFunction(()=>document.querySelector('.learning-video-preview video')?.readyState>=2);
  const main=page.getByLabel('参考视频播放器');
  for(const [time,label] of [[(fps-1)/fps,`00:00:${fps-1}`],[1,'00:01:00']]){
   await main.evaluate((video,t)=>{video.currentTime=t;},time);
   await page.waitForFunction(label=>document.querySelector('[aria-label="整视频播放位置"]')?.getAttribute('aria-valuetext')===label,label);
  }
  await main.evaluate((video,t)=>{video.currentTime=t;},start);
  await page.waitForFunction(()=>document.querySelector('.learning-current-shot video')?.readyState>=2);
  await page.getByRole('button',{name:'下一帧',exact:true}).click();
  await page.waitForFunction(target=>Math.abs(Number(document.querySelector('[aria-label="整视频播放位置"]').getAttribute('aria-valuenow'))-target)<.00001,target);
  await page.waitForFunction(()=>document.querySelector('.learning-clip-screen')?.getAttribute('aria-busy')==='false');
  const luminance=await page.evaluate(()=>[document.querySelector('.learning-video-preview video'),document.querySelector('.learning-current-shot video')].map(video=>{const canvas=document.createElement('canvas');canvas.width=16;canvas.height=9;const ctx=canvas.getContext('2d');ctx.drawImage(video,0,0,16,9);const pixels=ctx.getImageData(0,0,16,9).data;let sum=0;for(let i=0;i<pixels.length;i+=4)sum+=pixels[i];return sum/144;}));
  assert.ok(luminance.every(value=>value>180),`both previews must show the next light frame: ${luminance}`);
  assert.ok(Math.abs(luminance[0]-luminance[1])<3);
  // List, main preview and timeline share the source duration and frame rate.
  assert.equal(await page.locator('.learning-video-file small').textContent(),await page.locator('.learning-video-list-copy small').textContent());
  assert.ok((await page.locator('.learning-video-timeline header > span').textContent()).endsWith('/ '+await page.locator('.learning-video-file small').textContent()));
  await page.getByRole('button',{name:'上一帧',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.learning-clip-screen')?.getAttribute('aria-busy')==='false');
  const previous=await page.locator('.learning-current-shot video').evaluate(video=>{const c=document.createElement('canvas');c.width=1;c.height=1;const x=c.getContext('2d');x.drawImage(video,0,0,1,1);return x.getImageData(0,0,1,1).data[0];});
  assert.ok(previous<60,`previous frame must be dark: ${previous}`);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();fs.rmSync(directory,{recursive:true,force:true});}
});
