import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('./browser-playwright.cjs');
const script = fs.readFileSync('src-tauri/src/deepseek_page.js', 'utf8');
// DOM structure and stop icon captured from the public logged-in webpage.
const stopPath = 'M2 4.88C2 3.68009 2 3.08013 2.30557 2.65954C2.40426 2.52371 2.52371 2.40426 2.65954 2.30557C3.08013 2 3.68009 2 4.88 2H11.12V11.12H2V4.88Z';
const user = (key, prompt) => `<div data-virtual-list-item-key="${key}"><div class="ds-message"><div class="ds-collapsible-text">${prompt}</div></div><button>复制</button></div>`;
const reply = (body, toolbar = true) => `<div data-virtual-list-item-key="2"><div class="ds-message"><div class="ds-think-content">秘密思考内容</div><div class="ds-assistant-message-main-content">${body}</div></div>${toolbar ? '<button>复制</button><button>重新生成</button>' : ''}</div>`;
const card = (name, status = '') => `<div class="ds-animated-size-item"><div class="e70accd6">${name}</div><div>${status}</div><button class="_8402d8c" onclick="this.parentElement.remove()">移除</button></div>`;

async function fixture(run) {
  const browser = await chromium.launch({ executablePath: require('../scripts/edge-browser.cjs').edgeExecutable(), headless: true });
  try {
    const page = await browser.newPage();
    await page.route('https://chat.deepseek.com/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<main></main><section><textarea name="search"></textarea><div class="ds-toggle-button" aria-pressed="false">深度思考</div><div class="ds-toggle-button" aria-pressed="false">智能搜索</div><div role="button" class="ds-button--primary ds-button--circle" id="send"><svg><path d="M8 1L15 8H9V15H7V8H1Z"></path></svg></div></section>` }));
    await page.goto('https://chat.deepseek.com/a/chat/s/fixture');
    await page.evaluate(() => {
      localStorage.setItem('__appKit_userInfo', JSON.stringify({ value: { id: 'fixture-account' } }));
      window.sendClicks = 0;
      document.querySelector('#send').onclick = () => window.sendClicks++;
      document.querySelectorAll('.ds-toggle-button').forEach(el => el.onclick = () => el.setAttribute('aria-pressed', String(el.getAttribute('aria-pressed') !== 'true')));
    });
    const action = (name, extra = {}) => page.evaluate(({ script, name, payload }) => (0, eval)(`(${script})(${JSON.stringify(name)},${JSON.stringify(payload)})`), { script, name, payload: { prompt: '原始提示词', userIndex: 0, identity: 'DeepSeek 账号 fixture-account', thinking: false, search: false, ...extra } });
    await run(page, action);
  } finally { await browser.close(); }
}

test('DeepSeek sends only the exact draft and selected modes; preserves an unrelated draft', () => fixture(async (page, action) => {
  await action('fill');
  assert.equal(await action('ready'), true);
  await assert.rejects(action('send', { thinking: true }), /状态不符/);
  assert.equal(await page.evaluate(() => sendClicks), 0);
  await action('modes', { thinking: true, search: true });
  await action('send', { thinking: true, search: true });
  assert.equal(await page.evaluate(() => sendClicks), 1);
  await assert.rejects(action('fill', { prompt: '其他草稿', thinking: true, search: true }), /已有其他草稿/);
}));

test('DeepSeek reads markdown from the original reply, sees sibling toolbar and excludes thinking', () => fixture(async (page, action) => {
  await page.locator('main').evaluate((el, html) => el.innerHTML = html, user('-2', '原始提示词') + reply('<h2>标题</h2><p><strong>正文</strong></p><pre><code>code()</code></pre>'));
  const state = await action('verify');
  assert.equal(state.received, true); assert.equal(state.complete, true); assert.equal(state.messageId, null);
  assert.match(state.reply, /## 标题/); assert.match(state.reply, /\*\*正文\*\*/); assert.match(state.reply, /```\ncode\(\)\n```/); assert.doesNotMatch(state.reply, /秘密|复制|重新生成/);
  await page.locator('main button').evaluateAll(elements => elements.slice(1).forEach(el => el.remove()));
  assert.equal((await action('verify')).complete, false);
}));

test('DeepSeek recovery matches exact ordinal after optimistic keys change; does not search arbitrary duplicate text', () => fixture(async (page, action) => {
  await page.locator('main').evaluate((el, html) => el.innerHTML = html, user('1', '原始提示词') + reply('<p>首轮</p>'));
  assert.equal((await action('verify', { messageId: '-2' })).complete, true);
  assert.equal((await action('verify')).messageId, '1');
  await page.locator('main').evaluate((el, html) => el.innerHTML = html, user('1', '其他提示词') + reply('<p>其他回复</p>') + user('3', '原始提示词') + reply('<p>后来的相同提示词</p>'));
  assert.equal((await action('verify', { messageId: '99' })).received, false);
}));

test('DeepSeek detects loading and stop modes without treating spinner geometry as a stop button', () => fixture(async (page, action) => {
  await page.locator('main').evaluate((el, html) => el.innerHTML = html, user('-2', '原始提示词') + reply('<p>部分回复</p>'));
  await page.locator('#send').evaluate(el => { el.classList.add('ds-button--disabled'); el.innerHTML = '<div class="ds-loading"><svg data-icon="spin"><rect x="0" y="0" width="36" height="36"></rect></svg></div>'; });
  assert.equal((await action('verify')).busy, true); assert.equal((await action('verify')).complete, false);
  assert.equal((await action('stop')).stopClicked, false);
  await page.locator('#send').evaluate((el, path) => { el.classList.remove('ds-button--disabled'); el.innerHTML = `<svg><path d="${path}"></path></svg>`; el.onclick = () => { window.sendClicks++; el.innerHTML = '<svg><path d="M8 1L15 8H9"></path></svg>'; }; }, stopPath);
  assert.equal((await action('stop')).stopClicked, true);
  assert.equal((await action('verify')).busy, false); assert.equal(await page.evaluate(() => sendClicks), 1);
}));

test('DeepSeek refuses another account, moved conversation, wrong prompt and later messages when stopping', () => fixture(async (page, action) => {
  await page.locator('main').evaluate((el, html) => el.innerHTML = html, user('1', '原始提示词') + reply('<p>部分回复</p>', false) + user('3', '后续消息'));
  await assert.rejects(action('verify', { identity: 'DeepSeek 账号 another-account' }), /账号不一致/);
  await assert.rejects(action('stop', { conversationUrl: 'https://chat.deepseek.com/a/chat/s/another' }), /其他对话/);
  await assert.rejects(action('stop', { prompt: '其他提示词' }), /无法核验/);
  await assert.rejects(action('stop'), /无法核验/);
  const state = await action('verify'); assert.equal(state.hasNext, true); assert.equal(state.complete, false);
  assert.equal(await page.evaluate(() => sendClicks), 0);
}));

test('DeepSeek uploads through its native input and waits for upload and parsing before sending', () => fixture(async (page, action) => {
  const attachments = [{ name: '文档.txt' }, { name: '图像.png' }];
  await page.locator('section').evaluate(el => el.insertAdjacentHTML('afterbegin', '<input type="file" multiple accept=".txt,.png">'));
  await action('uploadPrepare', { attachments });
  assert.equal(await page.locator('input[data-aidy-deepseek-upload]').count(), 1);
  await assert.rejects(action('uploadPrepare', { attachments: [{ name: 'movie.mp4' }] }), /不支持附件/);
  await page.locator('section').evaluate((el, html) => el.insertAdjacentHTML('afterbegin', html), card('文档.txt', '<div class="ds-loading">上传中</div>') + card('图像.png', '解析中'));
  await action('fill', { attachments });
  let state = await action('attachments', { attachments });
  assert.equal(state.pending, true); assert.equal(state.ready, false);
  await assert.rejects(action('send', { attachments }), /不符/);
  await page.locator('.ds-animated-size-item').evaluateAll(els => els.forEach(el => el.remove()));
  await page.locator('section').evaluate((el, html) => el.insertAdjacentHTML('afterbegin', html), card('文档.txt', 'TXT 65B') + card('图像.png', 'PNG 14KB'));
  state = await action('attachments', { attachments });
  assert.equal(state.pending, false); assert.equal(state.ready, true);
  await action('send', { attachments });
  assert.equal(await page.evaluate(() => sendClicks), 1);
}));

test('DeepSeek blocks parse failures, missing and different files without mistaking a filename for an error', () => fixture(async (page, action) => {
  const attachments = [{ name: 'failed-case.txt' }];
  await page.locator('section').evaluate((el, html) => el.insertAdjacentHTML('afterbegin', html), card('failed-case.txt', 'TXT 65B'));
  await action('fill', { attachments });
  assert.equal((await action('attachments', { attachments })).ready, true);
  await page.locator('.ds-animated-size-item > div').nth(1).evaluate(el => el.textContent = '未提取到文字，解析失败');
  const state = await action('attachments', { attachments });
  assert.match(state.error, /解析失败/); assert.equal(state.ready, false);
  await assert.rejects(action('send', { attachments }), /不符/);
  assert.equal((await action('attachments', { attachments: [{ name: 'other.txt' }] })).ready, false);
  assert.equal((await action('attachments', { attachments: [...attachments, { name: 'missing.png' }] })).ready, false);
  assert.equal(await page.evaluate(() => sendClicks), 0);
}));

test('DeepSeek checks the original receipt attachments including duplicate counts', () => fixture(async (page, action) => {
  const attachments = [{ name: '文档.txt' }, { name: '图像.png' }];
  const html = user('1', '原始提示词').replace('<div class="ds-message">', '<div class="ds-message"><div class="e70accd6">文档.txt</div><img alt="图像.png" style="width:20px;height:20px">');
  await page.locator('main').evaluate((el, html) => el.innerHTML = html, html + reply('<p>附件内容</p>'));
  assert.equal((await action('verify', { attachments })).complete, true);
  assert.equal((await action('verify')).received, false);
  assert.equal((await action('verify', { attachments: [...attachments, { name: '文档.txt' }] })).received, false);
  await assert.rejects(action('stop', { attachments: [{ name: 'other.txt' }] }), /无法核验/);
}));

test('DeepSeek cancels partial uploads while preserving changed drafts and unrelated attachments', () => fixture(async (page, action) => {
  const attachments = [{ name: '文档.txt' }, { name: '图像.png' }];
  await page.locator('section').evaluate((el, html) => el.insertAdjacentHTML('afterbegin', html), card('文档.txt', '上传中'));
  await action('discardAttachments', { attachments });
  assert.equal(await page.locator('.ds-animated-size-item').count(), 0);
  await page.locator('section').evaluate((el, html) => el.insertAdjacentHTML('afterbegin', html), card('other.txt'));
  await assert.rejects(action('discardAttachments', { attachments }), /草稿已变化/);
  assert.equal(await page.locator('.ds-animated-size-item').count(), 1);
  await page.locator('.e70accd6').evaluate(el => el.textContent = '文档.txt');
  await page.locator('textarea').fill('用户另外填写的草稿');
  await assert.rejects(action('discardAttachments', { attachments }), /草稿已变化/);
  assert.equal(await page.locator('.ds-animated-size-item').count(), 1);
}));
