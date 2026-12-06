import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const require = createRequire(import.meta.url);
const { chromium } = require('./browser-playwright.cjs');
const bundle = await build({ entryPoints: ['src/main.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' }, plugins: [{ name: 'native-mock', setup(builder) {
  builder.onResolve({ filter: /^@tauri-apps\// }, args => ({ path: args.path, namespace: 'mock' }));
  builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: `export const invoke=(command,args)=>window.fixtureInvoke(command,args);export const convertFileSrc=path=>path;export const listen=async()=>()=>{};export const getCurrentWindow=()=>({onCloseRequested:async()=>()=>{},destroy:async()=>{}});export const open=async()=>null;export const save=async(options)=>{window.saveOptions=options;window.saveCount++;return window.savePath;};` }));
  builder.onResolve({ filter: /\.txt\?raw$/ }, args => ({ path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')), namespace: 'raw' }));
  builder.onLoad({ filter: /.*/, namespace: 'raw' }, args => ({ contents: fs.readFileSync(args.path, 'utf8'), loader: 'text' }));
} }] });

test('inline stages edit, drag, scroll and persist without a canvas or toolbar', { timeout: 120000 }, async () => {
  fs.mkdirSync('tmp', { recursive: true });
  const browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.route('https://fixture.test/**', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
    await page.goto('https://fixture.test/');
    await page.addStyleTag({ content: fs.readFileSync('src/styles.css', 'utf8') });
    await page.evaluate(() => {
      window.__TAURI_INTERNALS__ = {}; window.calls = []; window.alerts = []; window.saveCount = 0; window.savePath = 'C:/exports/test.docx';
      window.alert = message => alerts.push(message);
      window.fixtureContent = { creationCategory: '故事表达', outline: [
        { id: 'last', title: '第九章 尾声', description: '', content: '正文九', script: '脚本九' },
        { id: 'empty', title: '空章节', description: '', content: '', script: '脚本中间' },
        { id: 'first', title: '第二章 初遇', description: '', content: '正文二', script: '' },
      ] };
      localStorage.setItem('ai-director-settings', JSON.stringify({ autoSave: true }));
      window.fixtureInvoke = async (command, args) => {
        calls.push({ command, args: structuredClone(args) });
        if (command === 'load_projects') return [{ id: 'project', name: '示例项目', creationCategory: '故事表达', ratio: '16:9', resolution: '1920 × 1080', path: 'fixture', state: '制作中', createdAt: '2026-10-26', updatedAt: '2026-10-26', format: '', duration: '', color: 'blue' }];
        if (command === 'load_project_content') return structuredClone(fixtureContent);
        if (command === 'save_project_content') { if (window.blockSave) await new Promise(resolve => { window.finishSave = resolve; }); fixtureContent = structuredClone(args.content); return; }
        if (command === 'export_chapter_document') { if (window.exportFail) throw Error('文件被占用'); return; }
        if (command === 'export_project') return { bundledFiles: 0, missingFiles: [] };
        if (command === 'plan_project_images' || command === 'load_ai_request_logs') return [];
        if (command === 'load_api_keys') return {};
        if (command.startsWith('get_default_')) return 'fixture';
        if (/^(get|refresh)_(doubao|deepseek)_accounts$/.test(command)) return { accounts: [] };
        return null;
      };
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.locator('.project-card').first().dblclick();

    await page.addStyleTag({ content: fs.readFileSync('src/chatMessageText.css', 'utf8') + fs.readFileSync('src/imageEditing.css', 'utf8') });
    await page.addStyleTag({ content: fs.readFileSync('src/storyMindMap.css', 'utf8') });

    const editor = page.getByRole('region', { name: '主题设定', exact: true });
    const stages = page.getByRole('region', { name: '故事四阶段', exact: true });
    const stage = name => stages.getByRole('region', { name, exact: true });
    const event = text => stages.getByRole('button', { name: text, exact: true });
    const input = () => page.getByRole('textbox', { name: '编辑事件内容' });
    const saveDraft = async text => { await input().fill(text); await input().press('Enter'); await event(text).waitFor(); };
    const add = async (name, text) => { await stage(name).getByRole('button', { name: `在${name}添加事件` }).click(); await saveDraft(text); };
    const row = text => event(text).locator('..');
    const storedParent = async (text, parentId) => page.waitForFunction(({ text, parentId }) => fixtureContent.themeMindMap?.nodes.some(node => node.text === text && node.parentId === parentId), { text, parentId });
    await editor.waitFor();
    await page.locator('#story-work-name').fill('百草图录');
    await page.locator('#story-core-idea').fill('世家嫡女在流放途中觉醒百草图录，开荒采药，与家人建立自治村落。');
    await page.locator('#story-guide').fill('国风 2D 漫剧，节奏明快，人物动机清晰。');
    await page.locator('#story-guide').blur();
    await stages.waitFor();
    assert.deepEqual(await stages.getByRole('heading').allTextContents(), ['开端', '发展', '高潮', '结束']);
    assert.equal(await page.locator('.mind-map-canvas, .mind-map-header, .mind-map-footer, .mind-map-world, .theme-idea-separator').count(), 0);
    assert.equal(await stages.getByRole('toolbar').count(), 0);
    for (const [width, height] of [[1920,1200],[1280,800],[1100,720],[920,650]]) {
      await page.setViewportSize({ width, height });
      const layout = await stages.evaluate(element => {
        const r = element.getBoundingClientRect(), css = getComputedStyle(element);
        return { width:r.width, x:r.x, right:r.right, scrollWidth:element.scrollWidth, clientWidth:element.clientWidth, border:css.borderTopWidth, background:css.backgroundImage, headings:[...element.querySelectorAll('h3')].map(h=>{const r=h.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width};}) };
      });
      assert.equal(new Set(layout.headings.map(h=>h.y)).size,1);
      for(let i=1;i<4;i++) assert.ok(layout.headings[i].x>layout.headings[i-1].x+layout.headings[i-1].width);
      assert.ok(layout.scrollWidth<=layout.clientWidth+1,JSON.stringify(layout));
      assert.equal(layout.border,'0px'); assert.equal(layout.background,'none');
      const headers = await stages.locator('.story-stage-heading').evaluateAll(elements => elements.map(element => {
        const header=element.getBoundingClientRect(), title=element.querySelector('h3').getBoundingClientRect(), add=element.querySelector('.story-stage-add').getBoundingClientRect();
        return {width:header.width,titleRight:title.right,addLeft:add.left,addRight:add.right,right:header.right,titleCenter:(title.top+title.bottom)/2,addCenter:(add.top+add.bottom)/2};
      }));
      for (const header of headers) {
        assert.ok(header.width>90,JSON.stringify(header));
        assert.ok(header.titleRight<=header.addLeft && header.addRight<=header.right+1,JSON.stringify(header));
        assert.ok(Math.abs(header.titleCenter-header.addCenter)<1,JSON.stringify(header));
      }
      const cards = await stages.locator('.story-stage').evaluateAll(elements => elements.map(e => {
        const r=e.getBoundingClientRect(), css=getComputedStyle(e);
        return {width:r.width,height:r.height,y:r.y,border:css.borderTopWidth,radius:css.borderRadius,background:css.backgroundColor,overflow:css.overflowY};
      }));
      assert.equal(new Set(cards.map(card=>card.y)).size,1);
      assert.ok(Math.max(...cards.map(card=>card.width))-Math.min(...cards.map(card=>card.width))<1);
      for (const card of cards) {
        assert.ok(card.height>=240); assert.equal(card.border,'1px'); assert.equal(card.radius,'10px');
        assert.notEqual(card.background,'rgba(0, 0, 0, 0)'); assert.equal(card.overflow,'visible');
      }
    }
    await page.setViewportSize({width:1280,height:800});
    // Empty/cancelled drafts must not save "新事件" placeholders.
    await stage('开端').getByRole('button',{name:'在开端添加事件'}).click();
    await input().press('Escape');
    assert.equal(await stages.locator('.story-event').count(),0);
    await stage('开端').getByRole('button',{name:'在开端添加事件'}).click();
    await input().press('Enter');
    assert.equal(await stages.locator('.story-event').count(),0);
    await add('开端','被判流放，觉醒百草图录');
    await add('开端','采药救助家人');
    await add('发展','开荒建村，招揽匠人与医者');
    await add('高潮','守住村落，反击朝堂势力');
    await add('结束','清算仇敌，建立安定的新生活');
    await event('采药救助家人').click();
    await saveDraft('辨识草药，救助家人');
    await event('辨识草药，救助家人').click();
    await input().fill('取消这次修改'); await input().press('Escape');
    await event('辨识草药，救助家人').waitFor();
    await row('辨识草药，救助家人').hover();
    await row('辨识草药，救助家人').getByRole('button',{name:'为“辨识草药，救助家人”添加子事件',exact:true}).click();
    await saveDraft('找到止血草，处理伤口');
    assert.equal(await stages.locator('.story-event-list .story-event-list').count(),1);
    await row('辨识草药，救助家人').dragTo(stage('发展').getByRole('heading'));
    await storedParent('辨识草药，救助家人','stage-development');
    await page.waitForFunction(() => { const nodes=fixtureContent.themeMindMap.nodes; return nodes.find(n=>n.text==='找到止血草，处理伤口').parentId===nodes.find(n=>n.text==='辨识草药，救助家人').id; });
    // Drop above an existing event to reorder; the subtree follows its parent.
    await row('辨识草药，救助家人').dragTo(row('开荒建村，招揽匠人与医者'),{targetPosition:{x:30,y:3}});
    await page.waitForFunction(()=>fixtureContent.themeMindMap.nodes.filter(n=>n.parentId==='stage-development')[0]?.text==='辨识草药，救助家人');
    await event('辨识草药，救助家人').focus(); await page.keyboard.press('Control+z');
    await page.waitForFunction(()=>fixtureContent.themeMindMap.nodes.filter(n=>n.parentId==='stage-development')[0]?.text==='开荒建村，招揽匠人与医者');
    await page.keyboard.press('Control+Shift+z');
    await page.waitForFunction(()=>fixtureContent.themeMindMap.nodes.filter(n=>n.parentId==='stage-development')[0]?.text==='辨识草药，救助家人');
    await row('辨识草药，救助家人').hover();
    await row('辨识草药，救助家人').getByRole('button',{name:'删除“辨识草药，救助家人”',exact:true}).click();
    assert.equal(await event('辨识草药，救助家人').count(),0);
    assert.equal(await event('找到止血草，处理伤口').count(),0);
    await stages.focus(); await page.keyboard.press('Control+z');
    await event('找到止血草，处理伤口').waitFor();
    const longEvent='将草药、人才与此前的布局连在一起，解决村落面临的危机。\n'+'家人和村民各自作出选择，最终共同守住家园。'.repeat(18);
    await add('高潮',longEvent);
    const textSize=await event(longEvent).evaluate(e=>({height:e.clientHeight,scrollHeight:e.scrollHeight,width:e.clientWidth,scrollWidth:e.scrollWidth,text:e.textContent}));
    assert.equal(textSize.text,longEvent);
    assert.ok(textSize.height>=textSize.scrollHeight-1,JSON.stringify(textSize));
    assert.ok(textSize.width>=textSize.scrollWidth-1,JSON.stringify(textSize));
    const beforeScroll=await editor.evaluate(e=>{e.scrollTop=0;return e.scrollTop;});
    await page.mouse.move(500,600); await page.mouse.wheel(0,500);
    await page.waitForFunction(before=>document.querySelector('.story-theme-settings').scrollTop!==before,beforeScroll);
    assert.equal(await event(longEvent).evaluate(e=>getComputedStyle(e).transform),'none');
    await row(longEvent).hover(); await row(longEvent).getByRole('button',{name:`删除“${longEvent}”`,exact:true}).click();
    await page.waitForFunction(()=>fixtureContent.themeMindMap?.nodes.length===10);
    const saved=await page.evaluate(()=>structuredClone(fixtureContent));
    const navigation=page.getByRole('navigation',{name:'创作阶段'});
    await navigation.getByRole('button',{name:'正文',exact:true}).click();
    await navigation.getByRole('button',{name:'主题',exact:true}).click();
    await event('找到止血草，处理伤口').waitFor();
    await page.getByRole('button',{name:'返回项目',exact:true}).click();
    await page.locator('.project-card').first().dblclick();
    await event('找到止血草，处理伤口').waitFor();
    assert.equal(await stages.locator('.story-event').count(),6);
    const after=await page.evaluate(()=>structuredClone(fixtureContent));
    assert.deepEqual(after.themeMindMap.nodes,saved.themeMindMap.nodes);
    assert.deepEqual(after.outline,saved.outline);
    assert.equal(await page.locator('#story-core-idea').inputValue(),'世家嫡女在流放途中觉醒百草图录，开荒采药，与家人建立自治村落。');
    await editor.evaluate(e=>e.scrollTop=0);
    await page.screenshot({path:'tmp/story-stages-inline-dark.png'});
    await page.evaluate(()=>document.documentElement.dataset.theme='light');
    await page.screenshot({path:'tmp/story-stages-inline-light.png'});
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});
