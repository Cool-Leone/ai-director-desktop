import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

async function fixture(shared = false) {
  return learningFixture(page => page.evaluate(shared => {
    const image = id => ({ id, name: `AI 图片 ${id}`, kind: 'image', source: 'AI 图片生成', prompt: '角色设定',
      url: `https://fixture.test/${id}.png`, originUrl: `https://fixture.test/${id}.png`,
      originalPath: `D:/fixture/assets/images/${id}.png`, thumbnailPath: `D:/fixture/assets/images/${id}-thumb.png`, referencePath: `D:/fixture/assets/images/${id}-ref.jpg` });
    fixtureContent.mediaLibrary = { assets: [image('one'), image('two'), image('three')],
      visualAssets: [{ id: 'hero', name: '陆青铭', category: 'character', description: '', imageAssetId: 'two',
        imageVersionIds: ['one', 'two', 'three'], imageVersionNames: { one: '初版', two: '村服', three: '新版' } },
        ...(shared ? [{ id: 'other', name: '共用角色', category: 'character', description: '', imageAssetId: 'https://fixture.test/two.png', imageVersionIds: ['https://fixture.test/two.png'] }] : [])],
    };
    window.__nativeConfirm = window.confirm.bind(window);
    window.confirm = () => { throw Error('删除版本不应要求永久删除确认'); };
  }, shared));
}

async function openVersions(page, name = '陆青铭') {
  await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: 'AI生成', exact: true }).click();
  await page.locator('.visual-asset-card').filter({ has: page.getByRole('button', { name: `名称：${name}，双击编辑`, exact: true }) }).getByRole('button', { name: '版本', exact: true }).click();
  return page.getByRole('dialog', { name: '图片版本', exact: true });
}

async function openTrash(page) {
  await page.getByRole('dialog', { name: '图片版本', exact: true }).getByRole('button', { name: '关闭', exact: true }).last().click();
  await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: '素材库', exact: true }).click();
  await page.getByLabel('打开回收站', { exact: true }).click();
}

const save = async page => {
  // Mocked writes resolve immediately; allow flush and React updates to finish, including a clean no-op flush.
  await page.evaluate(() => new Promise(resolve => {
    document.querySelector('.save-status-control').click();
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  }));
};
const library = page => page.evaluate(() => fixtureContent.mediaLibrary);

// 图片版本弹窗已移除，以下依赖该弹窗删除版本的场景不再适用。
test.skip('deleted image versions stay out of Other, survive reload in trash and restore their owner, order, name and current selection', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await fixture();
  try {
    let dialog = await openVersions(page);
    await dialog.getByLabel('删除陆青铭的村服', { exact: true }).click();
    assert.equal(await dialog.locator('.asset-version-item').count(), 2);
    assert.equal(await dialog.locator('.version-image-library .edit-bin-card').count(), 2);
    await save(page);
    let state = await library(page);
    assert.deepEqual(state.deletedAssetIds, ['two']);
    assert.deepEqual(state.visualAssets[0].imageVersionIds, ['one', 'three']);
    assert.equal(state.visualAssets[0].imageAssetId, 'three');
    assert.equal(state.assets.find(a => a.id === 'two').trashedImageVersion.versionName, '村服');
    assert.equal(await page.evaluate(() => fixtureCalls.some(c => /delete_.*(?:media|files)/.test(c.command))), false);

    await openTrash(page);
    assert.deepEqual(await page.locator('.media-library-card > strong').allTextContents(), ['陆青铭(村服)']);
    await page.getByLabel('返回素材库', { exact: true }).click();
    // 编辑分类已下线：版本素材按角色归类，回收站中的版本不在角色分类里。
    const categories = page.getByRole('group', { name: '素材分类筛选', exact: true });
    assert.equal(await categories.getByRole('button', { name: '编辑', exact: true }).count(), 0);
    await categories.getByRole('button', { name: '角色', exact: true }).click();
    assert.equal(await page.locator('.media-library-card').count(), 2);
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.locator('.project-card').first().dblclick();
    dialog = await openVersions(page);
    assert.equal(await dialog.locator('.asset-version-item').count(), 2);
    await openTrash(page);
    await page.locator('.media-library-card').first().hover();
    await page.getByLabel('恢复 陆青铭(村服)', { exact: true }).click();
    await save(page);
    state = await library(page);
    assert.deepEqual(state.deletedAssetIds, []);
    assert.deepEqual(state.visualAssets[0].imageVersionIds, ['one', 'two', 'three']);
    assert.equal(state.visualAssets[0].imageAssetId, 'two');
    assert.equal(state.visualAssets[0].imageVersionNames.two, '村服');
    assert.equal(state.assets.find(a => a.id === 'two').trashedImageVersion, undefined);
    dialog = await openVersions(page);
    assert.deepEqual(await dialog.locator('.asset-version-name').allTextContents(), ['新版', '村服', '初版']);
    await dialog.getByLabel('删除陆青铭的新版', { exact: true }).click();
    await dialog.getByLabel('删除陆青铭的村服', { exact: true }).click();
    await dialog.getByLabel('删除陆青铭的初版', { exact: true }).click();
    await dialog.getByText('暂无图片版本。', { exact: true }).waitFor();
    assert.equal(await dialog.locator('.version-image-library .edit-bin-card').count(), 0);
    await save(page);
    state = await library(page);
    assert.deepEqual(state.visualAssets[0].imageVersionIds, []);
    assert.equal(state.visualAssets[0].imageAssetId, undefined);
    assert.equal(state.deletedAssetIds.length, 3);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test.skip('shared images keep other versions intact when the removed version is restored or permanently deleted', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await fixture(true);
  try {
    let dialog = await openVersions(page);
    await dialog.getByLabel('删除陆青铭的村服', { exact: true }).click();
    await save(page);
    let state = await library(page);
    const trashId = state.deletedAssetIds[0];
    assert.match(trashId, /^trashed-version-/);
    assert.equal(state.assets.length, 4);
    assert.equal(state.visualAssets[1].imageAssetId, 'https://fixture.test/two.png');
    await openTrash(page);
    await page.locator('.media-library-card').first().hover();
    await page.getByLabel('恢复 陆青铭(村服)', { exact: true }).click();
    await save(page);
    state = await library(page);
    assert.equal(state.assets.length, 3);
    assert.deepEqual(state.visualAssets[0].imageVersionIds, ['one', 'two', 'three']);
    dialog = await openVersions(page);
    await dialog.getByLabel('删除陆青铭的村服', { exact: true }).click();
    await openTrash(page);
    await page.locator('.media-library-card').first().hover();
    page.once('dialog', d => { assert.match(d.message(), /永久删除/); void d.accept(); });
    await page.evaluate(() => { window.confirm = message => window.__nativeConfirm(message); });
    await page.getByLabel('永久删除 陆青铭(村服)', { exact: true }).click();
    await save(page);
    state = await library(page);
    assert.equal(state.assets.length, 3);
    assert.ok(state.assets.some(a => a.id === 'two'));
    assert.deepEqual(state.deletedAssetIds, []);
    assert.equal(state.visualAssets[1].imageAssetId, 'https://fixture.test/two.png');
    assert.equal(await page.evaluate(() => fixtureCalls.some(c => c.command === 'delete_project_media_files')), false);
    dialog = await openVersions(page, '共用角色');
    assert.equal(await dialog.locator('.asset-version-item').count(), 1);
    assert.equal(await dialog.locator('.asset-version-item.current').count(), 1);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
