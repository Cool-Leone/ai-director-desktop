import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('category popovers filter assets, show retained filters, reset and dismiss without occupying toolbar space', { timeout: 60000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    const image = id => ({ id, name: id, kind: 'image', url: `https://fixture.test/${id}.png`, source: 'AI 图片生成', prompt: '' });
    fixtureContent.outline = [{ id: 'first', title: '第一章', visualPrompt: '分镜' }, { id: 'second', title: '第二章', visualPrompt: '分镜' }];
    fixtureContent.mediaLibrary = { assets: [image('reference'), image('generated'), { ...image('imported'), source: '本地导入', originalPath: 'D:/fixture/imported.png' },
      { ...image('chat'), chatOrigin: { sessionId: 'old-chat', title: '历史对话' } }], storyboards: {
      first: { sourcePrompt: '分镜', shots: [{ id: 'shot1', prompt: '画面', referenceAssetIds: ['reference'], imageAssetIds: ['generated'] }] },
      second: { sourcePrompt: '分镜', shots: [{ id: 'shot2', prompt: '画面', referenceAssetIds: ['reference'] }] },
    } };
  }));
  try {
    await page.setViewportSize({ width: 1920, height: 1200 });
    await page.evaluate(() => { document.body.style.zoom = '1.5'; });
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: '素材库', exact: true }).click();
    const categories = page.getByRole('group', { name: '素材分类筛选', exact: true });
    const category = name => categories.getByRole('button', { name, exact: true });
    const names = () => page.locator('.media-library-card > strong').allTextContents();

    // 预演分类及其筛选已下线。
    assert.equal(await category('预演').count(), 0);
    assert.equal(await page.getByRole('button', { name: '打开预演筛选', exact: true }).count(), 0);
    assert.equal(await page.locator('.media-library-toolbar .media-previs-filters').count(), 0);
    const barHeight = await page.locator('.media-library-toolbar').evaluate(el => el.getBoundingClientRect().height);
    assert.equal(barHeight, 48, 'AI panel remains open and toolbar fits one row at 150%');

    await category('其他').click();
    assert.deepEqual((await names()).sort(), ['generated', 'reference']);
    await category('其他').click({ button: 'right' });
    await page.getByRole('dialog', { name: '其他筛选', exact: true }).getByRole('button', { name: '导入素材', exact: true }).waitFor();
    await page.keyboard.press('Escape');

    for (const name of ['对话', '导入']) {
      await category(name).click({ button: 'right' });
      const popup = page.getByRole('dialog', { name: `${name}筛选`, exact: true });
      await popup.getByRole('button', { name: '视频', exact: true }).click();
      assert.deepEqual(await names(), []);
      assert.equal(await category(name).locator('.media-category-filter-dot').count(), 1);
      await popup.getByRole('button', { name: '重置筛选', exact: true }).click();
      assert.equal((await names()).length, 1);
      await page.keyboard.press('Escape');
    }
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await category('其他').click({ button: 'right' });
    await page.waitForTimeout(200);
    const popup = page.getByRole('dialog', { name: '其他筛选', exact: true });
    assert.equal(await popup.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(246, 246, 246)');
    fs.mkdirSync('tmp', { recursive: true });
    await page.screenshot({ path: 'tmp/media-category-filter-light.png' });
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
