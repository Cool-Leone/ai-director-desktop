import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('./browser-playwright.cjs');

test('music writing limits local Qwen and leaves cloud limits to its API despite saved legacy values', async () => {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), sourcefile: 'music-writing-fixture.tsx', loader: 'tsx', contents: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {MusicWritingAssistant} from './src/MusicWritingAssistant';
    createRoot(document.getElementById('root')!).render(<MusicWritingAssistant
      music={{mode:'song',prompt:'温柔钢琴',lyrics:'测试歌词',setPrompt:()=>{},setLyrics:()=>{}} as any}
      service={window.fixtureService} configured={true} disabled={false} onConfigure={()=>{}}
      onLogStart={async entry=>{window.fixtureLog=entry;return 'fixture-log'}} onLogFinish={async()=>{}}/>);
  ` }, bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' }, plugins: [{ name: 'native-fixture', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, args => ({ path: args.path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const convertFileSrc=path=>path;export const invoke=async(command,args)=>{window.fixtureRequest={command,args};return "已生成音乐风格"};' }));
  } }] });
  const browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true });
  try {
    for (const localUnified of [true, false]) {
      const page = await browser.newPage();
      try {
        await page.route('https://fixture.test/**', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
        await page.goto('https://fixture.test/');
        await page.evaluate(localUnified => { window.fixtureService = { id: localUnified ? 'test-local-agent' : 'cloud', name: localUnified ? '测试本地语言' : '云端服务', baseUrl: 'http://fixture.invalid/v1', apiKey: 'fixture-key', model: 'fixture-model', localUnified, maxTokens: 8192 }; }, localUnified);
        await page.evaluate(bundle.outputFiles[0].text);
        await page.getByRole('button', { name: 'AI 润色', exact: true }).click();
        await page.getByRole('button', { name: '生成预览', exact: true }).click();
        await page.waitForFunction(() => window.fixtureRequest && window.fixtureLog);
        const { request, log } = await page.evaluate(() => ({ request: fixtureRequest, log: fixtureLog }));
        assert.equal(request.command, 'chat_music_assistant');
        assert.equal(request.args.input.config.localUnified, localUnified);
        for (const config of [request.args.input.config, log.request.input.config]) {
          assert.equal(Object.hasOwn(config, 'maxTokens'), localUnified);
          if (localUnified) assert.equal(config.maxTokens, 8192);
        }
      } finally { await page.close(); }
    }
  } finally { await browser.close(); }
});
