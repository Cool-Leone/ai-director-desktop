import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('ctrl marquee selects partially intersecting nodes, appends and deletes with undo', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    fixtureContent.creationCategory = '无限画布'; fixtureContent.mediaLibrary = {};
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => command === 'load_projects' ? (await native(command, args)).map(project => ({ ...project, creationCategory: '无限画布' })) : native(command, args);
  }), '2D 无限画布');
  try {
    await page.addStyleTag({ path: 'node_modules/@xyflow/react/dist/style.css' });
    const stage = page.getByRole('region', { name: '2D 无限画布' });
    await stage.getByText('正在恢复画布草稿…').waitFor({ state: 'hidden' });
    const pane = stage.locator('.react-flow__pane'), p = await pane.boundingBox();
    for (const [x,y] of [[200,150],[600,150]]) {
      await page.mouse.click(p.x+x,p.y+y,{button:'right'});
      await page.getByRole('menu', {name:'画布创建菜单'}).getByRole('menuitem',{name:'文本节点'}).click();
    }
    const nodes = stage.locator('.react-flow__node');
    await nodes.nth(1).waitFor();
    const a = await nodes.nth(0).boundingBox(), b = await nodes.nth(1).boundingBox();
    async function select(rect, append = false) {
      await page.keyboard.down('Control'); if (append) await page.keyboard.down('Shift');
      await page.mouse.move(rect.x-20,rect.y-20); await page.mouse.down();
      await page.mouse.move(rect.x+10,rect.y+10,{steps:4}); await page.mouse.up();
      if (append) await page.keyboard.up('Shift'); await page.keyboard.up('Control');
    }
    await select(a);
    assert.equal(await stage.locator('.react-flow__node.selected').count(),1);
    await select(b,true);
    assert.equal(await stage.locator('.react-flow__node.selected').count(),2);
    const before = await nodes.evaluateAll(ns => ns.map(n => n.getBoundingClientRect().x));
    const heading = await nodes.first().boundingBox();
    await page.mouse.move(heading.x + 30, heading.y + heading.height - 10); await page.mouse.down();
    await page.mouse.move(heading.x + 80, heading.y + heading.height + 20, {steps: 5}); await page.mouse.up();
    const after = await nodes.evaluateAll(ns => ns.map(n => n.getBoundingClientRect().x));
    assert.ok(after[0] - before[0] > 20 && Math.abs((after[0] - before[0]) - (after[1] - before[1])) < 2, 'both selected nodes move together');
    await page.keyboard.press('Escape');
    assert.equal(await stage.locator('.react-flow__node.selected').count(),0);
    await select(await nodes.nth(0).boundingBox()); await select(await nodes.nth(1).boundingBox(),true);
    await page.keyboard.press('Delete');
    await page.waitForFunction(() => document.querySelectorAll('.react-flow__node').length === 0);
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => document.querySelectorAll('.react-flow__node').length === 2);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});






