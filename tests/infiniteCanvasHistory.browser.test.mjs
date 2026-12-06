import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('canvas undo and redo respect editing focus and invalidate redo on new edits', { timeout: 120000 }, async () => {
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
    const add = async (name, x) => {
      const box = await pane.boundingBox();
      await page.mouse.click(box.x + x, box.y + 180, { button: 'right' });
      await page.getByRole('menu', { name: '画布创建菜单' }).getByRole('menuitem', { name }).click();
    };
    const undo = stage.getByRole('button', { name: '撤销画布操作' });
    const redo = stage.getByRole('button', { name: '重做画布操作' });
    assert.equal(await undo.isDisabled(), true);
    assert.equal(await redo.isDisabled(), true);
    await add('文本节点', 300);
    await stage.locator('.canvas-text-node-new').waitFor();
    await page.keyboard.press('Control+z');
    assert.equal(await stage.locator('.canvas-text-node-new').count(), 0);
    await page.keyboard.press('Control+y');
    const node = stage.locator('.canvas-text-node-new');
    await node.waitFor();
    await node.getByLabel('文本预览，暂无文本').dblclick();
    const editor = node.getByRole('textbox', { name: '编辑文本' });
    await editor.fill('测试内容');
    await page.keyboard.press('Control+z');
    assert.equal(await node.count(), 1);
    await pane.click({ position: { x: 50, y: 50 } });
    await page.keyboard.press('Control+z');
    assert.equal(await node.count(), 1);
    await page.keyboard.press('Control+z');
    assert.equal(await node.count(), 0);
    await page.keyboard.press('Control+Shift+z');
    await node.waitFor();
    await page.keyboard.press('Control+z');
    await add('图片生成', 550);
    assert.equal(await redo.isDisabled(), true);
    await add('文本节点', 850);
    const positions = () => stage.locator('.react-flow__node').evaluateAll(nodes => nodes.map(node => ({ id: node.dataset.id, transform: node.style.transform })).sort((a, b) => a.id.localeCompare(b.id)));
    const before = await positions();
    await stage.getByRole('button', { name: '一键整理' }).click();
    await page.waitForTimeout(100);
    assert.notDeepEqual(await positions(), before);
    await undo.click();
    await page.waitForTimeout(100);
    assert.deepEqual(await positions(), before);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
