import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('text node prompt supports continuous input and editing', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    fixtureContent.creationCategory = '无限画布'; fixtureContent.mediaLibrary = {};
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => command === 'load_projects' ? (await native(command, args)).map(project => ({ ...project, creationCategory: '无限画布' })) : native(command, args);
  }), '2D 无限画布');
  try {
    await page.addStyleTag({ path: 'node_modules/@xyflow/react/dist/style.css' });
    const stage = page.getByRole('region', { name: '2D 无限画布' });
    await stage.getByText('正在恢复画布草稿…').waitFor({ state: 'hidden' });
    const pane = stage.locator('.react-flow__pane');
    const box = await pane.boundingBox();
    await page.mouse.click(box.x + 300, box.y + 180, { button: 'right' });
    await page.getByRole('menu', { name: '画布创建菜单' }).getByRole('menuitem', { name: '文本节点' }).click();
    const node = stage.locator('.canvas-text-node-new');
    await node.click();
    const prompt = node.getByRole('textbox', { name: '文本生成提示词' });
    await prompt.click();
    await page.keyboard.type('abcdef', { delay: 40 });
    assert.equal(await prompt.inputValue(), 'abcdef');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.type('XY', { delay: 40 });
    assert.equal(await prompt.inputValue(), 'abcdXYef');
    await pane.click({ position: { x: 50, y: 50 } });
    await node.click();
    assert.equal(await prompt.inputValue(), 'abcdXYef');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('text node body remains editable while typing and moving the caret', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    fixtureContent.creationCategory = '无限画布'; fixtureContent.mediaLibrary = { infiniteCanvas2d: { items: [{ id: 'text-node', type: 'text', label: '文本 1', text: '', x: 80, y: 40 }], view: { x: 0, y: 0, zoom: 1 } } };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => command === 'load_projects' ? (await native(command, args)).map(project => ({ ...project, creationCategory: '无限画布' })) : native(command, args);
  }), '2D 无限画布');
  try {
    await page.addStyleTag({ path: 'node_modules/@xyflow/react/dist/style.css' });
    const stage = page.getByRole('region', { name: '2D 无限画布' });
    await stage.getByText('正在恢复画布草稿…').waitFor({ state: 'hidden' });
    const node = stage.locator('.canvas-text-node-new');
    const preview = node.getByLabel('文本预览，暂无文本');
    await preview.click();
    assert.equal(await node.getByRole('textbox', { name: '编辑文本' }).count(), 0);
    assert.equal(await preview.evaluate(el => getComputedStyle(el).cursor), 'grab');
    const beforeDrag = await node.evaluate(el => el.closest('.react-flow__node').style.transform);
    const previewBox = await preview.boundingBox();
    await page.mouse.move(previewBox.x + previewBox.width / 2, previewBox.y + previewBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(previewBox.x + previewBox.width / 2 + 70, previewBox.y + previewBox.height / 2 + 35, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction(({ before }) => document.querySelector('.canvas-text-node-new')?.closest('.react-flow__node')?.style.transform !== before, { before: beforeDrag });
    await preview.dblclick();
    const editor = node.getByRole('textbox', { name: '编辑文本' });
    await editor.waitFor();
    await page.keyboard.type('abcdef', { delay: 50 });
    assert.equal(await editor.inputValue(), 'abcdef');
    assert.equal(await editor.evaluate(el => document.activeElement === el), true);
    await editor.press('ArrowLeft');
    await editor.press('ArrowLeft');
    await page.keyboard.type('XY', { delay: 50 });
    assert.equal(await editor.inputValue(), 'abcdXYef');
    const longText = Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n');
    await editor.fill(longText);
    await editor.press('Control+End');
    assert.ok(await editor.evaluate(el => el.scrollTop > 0));
    await editor.blur();
    await node.getByLabel('文本预览', { exact: true }).dblclick();
    assert.equal(await node.getByRole('textbox', { name: '编辑文本' }).inputValue(), longText);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('text node keeps the same typography while editing', { timeout: 120000 }, async () => {
  const text = '第一行文本\n第二行文本';
  const { browser, page, errors } = await learningFixture(page => page.evaluate(value => {
    fixtureContent.creationCategory = '无限画布'; fixtureContent.mediaLibrary = { infiniteCanvas2d: { items: [{ id: 'text-node', type: 'text', label: '文本 1', text: value, x: 80, y: 40 }], view: { x: 0, y: 0, zoom: 1 } } };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => command === 'load_projects' ? (await native(command, args)).map(project => ({ ...project, creationCategory: '无限画布' })) : native(command, args);
  }, text), '2D 无限画布');
  try {
    await page.addStyleTag({ path: 'node_modules/@xyflow/react/dist/style.css' });
    const stage = page.getByRole('region', { name: '2D 无限画布' });
    await stage.getByText('正在恢复画布草稿…').waitFor({ state: 'hidden' });
    const node = stage.locator('.canvas-text-node-new');
    const preview = node.getByLabel('文本预览', { exact: true });
    const before = await preview.locator('.canvas-text-preview-content').evaluate(element => {
      const style = getComputedStyle(element);
      return { fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight, lineHeight: style.lineHeight, padding: style.padding, width: element.clientWidth, height: element.clientHeight };
    });
    await preview.dblclick();
    const editor = node.getByRole('textbox', { name: '编辑文本' });
    const during = await editor.evaluate(element => {
      const style = getComputedStyle(element);
      return { fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight, lineHeight: style.lineHeight, padding: style.padding, width: element.clientWidth, height: element.clientHeight };
    });
    assert.deepEqual(during, before);
    await editor.blur();
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('text node can open a readable expanded preview and close with Escape', { timeout: 120000 }, async () => {
  const longText = Array.from({ length: 80 }, (_, i) => `第 ${i + 1} 行：可滚动查看的文本内容`).join('\n');
  const { browser, page, errors } = await learningFixture(page => page.evaluate(text => {
    fixtureContent.creationCategory = '无限画布'; fixtureContent.mediaLibrary = { infiniteCanvas2d: { items: [{ id: 'text-node', type: 'text', label: '文本 1', text, x: 80, y: 40 }], view: { x: 0, y: 0, zoom: 1 } } };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => command === 'load_projects' ? (await native(command, args)).map(project => ({ ...project, creationCategory: '无限画布' })) : native(command, args);
  }, longText), '2D 无限画布');
  try {
    await page.addStyleTag({ path: 'node_modules/@xyflow/react/dist/style.css' });
    const stage = page.getByRole('region', { name: '2D 无限画布' });
    await stage.getByText('正在恢复画布草稿…').waitFor({ state: 'hidden' });
    const node = stage.locator('.canvas-text-node-new');
    await node.hover();
    const expand = node.getByRole('button', { name: '放大预览文本' });
    const deleteButton = node.getByRole('button', { name: '删除文本节点' });
    const expandBox = await expand.boundingBox();
    const deleteBox = await deleteButton.boundingBox();
    assert.ok(expandBox.width >= 40 && expandBox.height >= 28);
    assert.ok(expandBox.x + expandBox.width < deleteBox.x);
    await expand.locator('.canvas-text-icon').click();
    const dialog = page.getByRole('dialog', { name: '文本 1' });
    await dialog.waitFor();
    assert.equal(await dialog.locator('.canvas-text-expanded-content').textContent(), longText);
    assert.ok(await dialog.locator('.canvas-text-expanded-content').evaluate(el => el.scrollHeight > el.clientHeight));
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await expand.evaluate(el => document.activeElement === el), true);
    await expand.locator('svg').click();
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
