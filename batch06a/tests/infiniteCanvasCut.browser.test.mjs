import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('right drag cuts crossed edges as one undoable action while preserving context menus', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    fixtureContent.creationCategory = '无限画布';
    fixtureContent.mediaLibrary = { infiniteCanvas2d: { items: [
      { id: 'one', type: 'text', x: 40, y: 40, text: 'one' },
      { id: 'two', type: 'text', x: 40, y: 600, text: 'two' },
      { id: 'target', type: 'image-generation', x: 650, y: 180, inputNodeIds: ['one', 'two'] },
    ], view: { x: 0, y: 0, zoom: 1 } } };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => command === 'load_projects' ? (await native(command, args)).map(project => ({ ...project, creationCategory: '无限画布' })) : native(command, args);
  }), '2D 无限画布');
  try {
    await page.addStyleTag({ path: 'node_modules/@xyflow/react/dist/style.css' });
    const stage = page.getByRole('region', { name: '2D 无限画布' });
    await stage.getByText('正在恢复画布草稿…').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.querySelectorAll('.react-flow__edge-path').length === 2);
    const paths = await page.locator('.react-flow__edge-path').evaluateAll(edges => edges.map(edge => edge.getAttribute('d')));
    assert.ok(paths.every(path => /^M[\s\d.,-]+L[\s\d.,-]+$/i.test(path)), `expected straight edge paths: ${paths}`);
    const oneEdge = stage.locator('[data-id="node:one:target"] .react-flow__edge-path');
    const twoEdge = stage.locator('[data-id="node:two:target"] .react-flow__edge-path');
    const opacity = locator => locator.evaluate(element => Number(getComputedStyle(element).opacity));
    assert.equal(await opacity(oneEdge), .18);
    assert.equal(await opacity(twoEdge), .18);
    await stage.locator('[data-id="one"] .canvas-generation-heading').click();
    assert.equal(await opacity(oneEdge), 1);
    assert.equal(await opacity(twoEdge), .18);
    await stage.locator('[data-id="two"] .canvas-generation-heading').click({ modifiers: ['Shift'] });
    assert.equal(await opacity(oneEdge), 1);
    assert.equal(await opacity(twoEdge), 1);
    const paneForSelection = await stage.locator('.react-flow__pane').boundingBox();
    await page.mouse.click(paneForSelection.x + 1000, paneForSelection.y + 650);
    assert.equal(await opacity(oneEdge), .18);
    assert.equal(await opacity(twoEdge), .18);
    const point = await page.locator('.react-flow__edge-path').first().evaluate(path => { const p = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM()); return { x: p.x, y: p.y }; });
    await page.mouse.move(point.x - 20, point.y - 50);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(point.x + 20, point.y + 50, { steps: 20 });
    assert.ok(await page.locator('.reference-cut-pending').count() >= 1);
    assert.equal(await opacity(stage.locator('.reference-cut-pending .react-flow__edge-path').first()), 1);
    await page.mouse.up({ button: 'right' });
    await page.waitForFunction(() => document.querySelectorAll('.react-flow__edge-path').length < 2);
    assert.equal(await page.locator('[role=menu]').count(), 0);
    await stage.getByRole('button', { name: '撤销画布操作' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.react-flow__edge-path').length === 2);
    const pane = await stage.locator('.react-flow__pane').boundingBox();
    await page.mouse.click(pane.x + 900, pane.y + 650, { button: 'right' });
    await page.getByRole('menu', { name: '画布创建菜单' }).waitFor();
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('organize aligns actual connection points and undo restores positions', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    fixtureContent.creationCategory = '无限画布';
    fixtureContent.mediaLibrary = { infiniteCanvas2d: { items: [
      { id: 'source', type: 'text', x: 40, y: 40, text: 'source' },
      { id: 'target', type: 'image-generation', x: 650, y: 180, inputNodeIds: ['source'] },
      { id: 'video', type: 'video-generation', x: 1200, y: 300, inputNodeIds: ['target'] },
    ], view: { x: 0, y: 0, zoom: 1 } } };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => command === 'load_projects' ? (await native(command, args)).map(project => ({ ...project, creationCategory: '无限画布' })) : native(command, args);
  }), '2D 无限画布');
  try {
    await page.addStyleTag({ path: 'node_modules/@xyflow/react/dist/style.css' });
    const stage = page.getByRole('region', { name: '2D 无限画布' });
    await stage.getByText('正在恢复画布草稿…').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.querySelectorAll('.react-flow__edge-path').length === 2);
    const positions = () => stage.locator('.react-flow__node').evaluateAll(nodes => nodes.map(node => node.style.transform));
    const before = await positions();
    await stage.getByRole('button', { name: '一键整理' }).click();
    await page.waitForTimeout(200);
    const differences = await stage.locator('.react-flow__edge-path').evaluateAll(paths => paths.map(path => Math.abs(path.getPointAtLength(0).y - path.getPointAtLength(path.getTotalLength()).y)));
    assert.ok(differences.every(difference => difference < 1), `edge endpoint differences: ${differences}`);
    await stage.getByRole('button', { name: '撤销画布操作' }).click();
    await page.waitForTimeout(100);
    assert.deepEqual(await positions(), before);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
