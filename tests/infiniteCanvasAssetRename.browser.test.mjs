import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('asset node title matches generation node and can be renamed without changing the library', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    fixtureContent.creationCategory = '无限画布';
    fixtureContent.mediaLibrary = { infiniteCanvas2d: { items: [{ id: 'asset-1', x: 40, y: 40 }, { id: 'text-node', type: 'text', label: '文本 1', text: '正文内容', x: 250, y: 40 }, { id: 'image-node', type: 'image-generation', label: '图片一', x: 500, y: 40 }], view: { x: 0, y: 0, zoom: 1 } }, assets: [{ id: 'asset-1', kind: 'image', name: '原始素材', url: 'https://fixture.test/image.png', source: 'import', prompt: '' }] };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => command === 'load_projects' ? (await native(command, args)).map(project => ({ ...project, creationCategory: '无限画布' })) : native(command, args);
  }), '2D 无限画布');
  try {
    await page.addStyleTag({ path: 'node_modules/@xyflow/react/dist/style.css' });
    const stage = page.getByRole('region', { name: '2D 无限画布' });
    await stage.getByText('正在恢复画布草稿…').waitFor({ state: 'hidden' });
    const card = stage.locator('[data-canvas-id="asset-1"]');
    const title = card.locator('.canvas-generation-title');
    await title.dblclick();
    let input = card.getByRole('textbox', { name: '重命名素材节点' });
    await input.fill('画布素材');
    await input.press('Enter');
    assert.equal(await title.innerText(), '画布素材');
    await title.dblclick();
    input = card.getByRole('textbox', { name: '重命名素材节点' });
    await input.fill('取消名称');
    await input.press('Escape');
    assert.equal(await title.innerText(), '画布素材');
    await title.dblclick();
    input = card.getByRole('textbox', { name: '重命名素材节点' });
    await input.fill('失焦保存');
    await input.blur();
    assert.equal(await title.innerText(), '失焦保存');
    await page.evaluate(() => window.dispatchEvent(new Event('aidy:flush-infinite-canvas')));
    await page.waitForFunction(() => fixtureContent.mediaLibrary?.infiniteCanvas2d?.items?.find(item => item.id === 'asset-1')?.label === '失焦保存');
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.assets[0].name), '原始素材');
    const textNode = stage.locator('.canvas-text-node-new');
    const textTitle = textNode.locator('.canvas-generation-title');
    await textTitle.getByText('文本 1').dblclick();
    const textInput = textNode.getByRole('textbox', { name: '重命名文本节点' });
    await textInput.fill('故事设定');
    await textInput.press('Enter');
    assert.equal(await textTitle.locator('span').last().innerText(), '故事设定');
    assert.equal(await textNode.locator('.canvas-text-preview').getAttribute('aria-label'), '文本预览');
    await page.evaluate(() => window.dispatchEvent(new Event('aidy:flush-infinite-canvas')));
    await page.waitForFunction(() => fixtureContent.mediaLibrary?.infiniteCanvas2d?.items?.find(item => item.id === 'text-node')?.label === '故事设定');
    const assetStyle = await card.locator('.canvas-generation-heading').evaluate(el => ({ height: getComputedStyle(el).height, font: getComputedStyle(el.querySelector('.canvas-generation-title')).fontSize, icon: el.querySelector('svg').getAttribute('width'), button: getComputedStyle(el.querySelector('button')).width }));
    const generationStyle = await stage.locator('.canvas-image-generation-node:not(.canvas-text-node-new) .canvas-generation-heading').evaluate(el => ({ height: getComputedStyle(el).height, font: getComputedStyle(el.querySelector('.canvas-generation-title')).fontSize, icon: el.querySelector('svg').getAttribute('width'), button: getComputedStyle(el.querySelector('button')).width }));
    assert.deepEqual(assetStyle, generationStyle);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
