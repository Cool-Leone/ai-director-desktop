import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('Other collects screenshots and auxiliary assets, supports reclassification, trash and reload', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 90;
    canvas.getContext('2d').fillRect(0, 0, 160, 90);
    const image = (id, source, extra = {}) => ({ id, name: id, kind: 'image', url: canvas.toDataURL(), source, prompt: '', ...extra });
    fixtureContent.mediaLibrary = { assets: [image('旧截图', '预览截图'), image('参考图', 'AI 图片生成'),
      image('角色', 'AI 图片生成'), image('导入参考', '本地导入', { libraryCategory: 'other' }),
      image('编辑结果', '图片编辑'), { id: 'v', name: '来源视频', kind: 'video', source: 'AI 视频生成', prompt: '', url: 'https://fixture.test/reference.mp4', localPath: 'https://fixture.test/reference.mp4' }],
      visualAssets: [{ id: 'hero', name: '角色', category: 'character', description: '', imageAssetId: '角色' }],
      videoFrameMetadata: { v: { path: 'https://fixture.test/reference.mp4', frameCount: 72, frameRate: 24 } },
      editTimelines: [{ id: 't', name: '主时间线', frameRate: 24, assetIds: ['clip'], clipSourceAssetIds: { clip: 'v' }, videoClipPlacements: { clip: { start: 0, track: 0, sourceStartFrame: 24, sourceFrameCount: 24 } } }], editActiveTimelineId: 't' };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => {
      if (command === 'save_edit_screenshot') return { id: 'new-shot', originalPath: args.input.dataUrl, thumbnailPath: args.input.dataUrl, byteSize: 100 };
      return native(command, args);
    };
  }));
  try {
    const workflow = page.getByRole('navigation', { name: '项目工作流' });
    await workflow.getByRole('button', { name: '素材库', exact: true }).click();
    const categories = page.getByRole('group', { name: '素材分类筛选', exact: true });
    const labels = await categories.getByRole('button').allTextContents();
    assert.equal(labels[labels.indexOf('导入') + 1], '其他');
    const cards = page.locator('.media-library-card');
    const names = () => cards.locator(':scope > strong').allTextContents();
    await categories.getByRole('button', { name: '其他', exact: true }).click();
    assert.deepEqual(await names(), ['导入参考', '参考图', '旧截图']);
    assert.equal(await page.locator('.media-library-title small').innerText(), '其他 3 项');
    await page.getByLabel('素材归类').selectOption('import');
    assert.deepEqual(await names(), ['导入参考']);
    await page.getByLabel('素材归类').selectOption('other');
    assert.equal(await cards.count(), 3);
    await cards.filter({ hasText: '旧截图' }).click();
    await page.getByText('历史截图未记录来源片段和时间点。', { exact: true }).waitFor();
    await cards.filter({ hasText: '旧截图' }).hover();
    await page.getByLabel('移入回收站 旧截图', { exact: true }).click();
    await page.getByLabel('打开回收站', { exact: true }).click();
    assert.deepEqual(await names(), ['旧截图']);
    await cards.first().hover();
    await page.getByLabel('恢复 旧截图', { exact: true }).click();
    await workflow.getByRole('button', { name: '剪辑', exact: true }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('.edit-preview-canvas video')].some(video => video.readyState >= 2 && !video.seeking));
    await page.getByRole('button', { name: '截图', exact: true }).click();
    await page.waitForFunction(() => fixtureContent.mediaLibrary.assets.some(asset => asset.id === 'new-shot'));
    const saved = await page.evaluate(() => fixtureContent.mediaLibrary.assets.find(asset => asset.id === 'new-shot'));
    assert.equal(saved.libraryCategory, 'other');
    assert.equal(saved.source, '剪辑截图');
    assert.deepEqual(saved.screenshotSource, { timelineId: 't', timelineName: '主时间线', timelineTime: 0, sources: [{ assetId: 'v', name: '来源视频', time: 1 }] });
    await workflow.getByRole('button', { name: '素材库', exact: true }).click();
    await categories.getByRole('button', { name: '其他', exact: true }).click();
    await cards.first().click();
    assert.match(await page.locator('.media-screenshot-source').innerText(), /来源视频 · 00:00:01.000/);
    await page.getByLabel('搜索素材', { exact: true }).fill('剪辑截图');
    assert.equal(await cards.count(), 1);
    await page.getByLabel('搜索素材', { exact: true }).fill('');
    await page.screenshot({ path: 'tmp/other-asset-library.png' });
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.locator('.project-card').first().dblclick();
    await workflow.getByRole('button', { name: '素材库', exact: true }).click();
    await categories.getByRole('button', { name: '其他', exact: true }).click();
    assert.equal(await cards.count(), 4);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
