import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('canvas copy shortcuts and alt drag duplicate nodes independently and undo', { timeout: 120000 }, async () => {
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
    await page.mouse.click(box.x + 300, box.y + 200, { button: 'right' });
    await page.getByRole('menu', { name: '画布创建菜单' }).getByRole('menuitem', { name: '文本节点' }).click();
    const nodes = stage.locator('.canvas-text-node-new');
    await nodes.first().getByLabel('文本预览，暂无文本').dblclick();
    const editor = nodes.first().getByRole('textbox', { name: '编辑文本' });
    await editor.fill('复制内容');
    await editor.press('Control+a'); await editor.press('Control+c'); await editor.press('Control+v');
    assert.equal(await nodes.count(), 1);
    await pane.click({position:{x:50,y:50}});
    await nodes.first().locator('.canvas-generation-heading').click();
    await page.keyboard.press('Control+c');
    await page.mouse.move(box.x + 700, box.y + 300);
    await page.keyboard.press('Control+v');
    await page.waitForFunction(() => document.querySelectorAll('.canvas-text-node-new').length === 2);
    assert.equal(await nodes.nth(1).locator('.canvas-text-preview-content').textContent(), '复制内容');
    const pasted = await stage.locator('.react-flow__node').nth(1).boundingBox();
    assert.ok(Math.abs(pasted.x - (box.x + 700)) < 2 && Math.abs(pasted.y - (box.y + 300)) < 2, 'paste anchors the copied node at the pointer');
    await page.mouse.move(box.x + 800, box.y + 400);
    await page.keyboard.press('Control+v');
    await page.waitForFunction(() => document.querySelectorAll('.canvas-text-node-new').length === 3);
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => document.querySelectorAll('.canvas-text-node-new').length === 2);
    const original = stage.locator('.react-flow__node').first();
    const before = await original.evaluate(node => node.style.transform);
    const heading = await original.locator('.canvas-generation-heading').boundingBox();
    await page.keyboard.down('Alt'); await page.mouse.move(heading.x + 70, heading.y + 10); await page.mouse.down(); await page.mouse.move(heading.x + 250, heading.y + 110, {steps: 5});
    const ghost = page.locator('[data-copy-ghost="true"]');
    await ghost.waitFor();
    const dimensions = await Promise.all([original.boundingBox(), ghost.boundingBox()]);
    assert.ok(Math.abs(dimensions[0].width - dimensions[1].width) < 1);
    assert.ok(Math.abs(dimensions[0].height - dimensions[1].height) < 1);
    const previews = await Promise.all([original.locator('.canvas-text-preview-content').boundingBox(), ghost.locator('.canvas-text-preview-content').boundingBox()]);
    assert.ok(Math.abs(previews[0].width - previews[1].width) < 1);
    assert.ok(Math.abs(previews[0].height - previews[1].height) < 1);
    await page.mouse.up(); await page.keyboard.up('Alt');
    await page.waitForFunction(() => document.querySelectorAll('.canvas-text-node-new').length === 3);
    assert.equal(await original.evaluate(node => node.style.transform), before);
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => document.querySelectorAll('.canvas-text-node-new').length === 2);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
