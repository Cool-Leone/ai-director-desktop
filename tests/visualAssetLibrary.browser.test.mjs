import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('the four asset categories require asset-panel membership and legacy chat songs stay in Chat after reload and trash', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    const media = (id, kind, source) => ({ id, kind, source, name: id, prompt: '', url: `https://fixture.test/${id}`, originalPath: `D:/fixture/assets/${id}` });
    fixtureContent.aiChat = { messages: [], chatHistory: [] };
    fixtureContent.mediaLibrary = {
      assets: [media('历史歌曲一', 'audio', '本地-YuE2 · 歌曲创作'), media('历史歌曲二', 'audio', '火山音频 · 音频生成'),
        media('无关联音频', 'audio', '音频资产'), media('导入音频', 'audio', '本地导入'), media('编辑音频', 'audio', '素材编辑'),
        media('角色原图', 'image', 'AI 图片生成'), media('场景原图', 'image', 'AI 图片生成'), media('道具原图', 'image', 'AI 图片生成'), media('无关联图片', 'image', 'AI 图片生成')],
      visualAssets: [{ id: 'hero', category: 'character', name: '角色', description: '', imageAssetId: '角色原图' },
        { id: 'scene', category: 'scene', name: '场景', description: '', imageAssetId: '场景原图' },
        { id: 'prop', category: 'prop', name: '道具', description: '', imageAssetId: '道具原图' },
        { id: 'sound', category: 'audio', name: '资产环境音', description: '', audioPath: 'D:/fixture/assets/local-imports/ambient.wav' }],
    };
  }));
  try {
    const workflow = page.getByRole('navigation', { name: '项目工作流' });
    const categories = page.getByRole('group', { name: '素材分类筛选', exact: true });
    const names = () => page.locator('.media-library-card > strong').allTextContents();
    await workflow.getByRole('button', { name: '素材库', exact: true }).click();
    for (const [category, expected] of [['角色', ['角色']], ['场景', ['场景']], ['道具', ['道具']], ['音频', ['资产环境音']]]) {
      await categories.getByRole('button', { name: category, exact: true }).click();
      assert.deepEqual(await names(), expected, category);
      assert.equal(await page.locator('.media-library-title small').innerText(), `${category} 1 项`);
    }
    await categories.getByRole('button', { name: '导入', exact: true }).click();
    assert.deepEqual(await names(), ['导入音频']);
    await categories.getByRole('button', { name: '其他', exact: true }).click();
    assert.deepEqual((await names()).sort(), ['无关联图片', '无关联音频', '编辑音频'].sort());
    await categories.getByRole('button', { name: '对话', exact: true }).click();
    assert.deepEqual((await names()).sort(), ['历史歌曲一', '历史歌曲二']);
    assert.equal(await page.locator('.media-library-title small').innerText(), '对话 2 项');
    const filters = page.getByRole('group', { name: '对话素材类型筛选' });
    await page.getByRole('button', { name: '打开对话筛选', exact: true }).click();
    await filters.getByRole('button', { name: '音频', exact: true }).click();
    await page.keyboard.press('Escape');
    assert.equal((await names()).length, 2);
    await page.locator('.media-library-card').filter({ hasText: '历史歌曲一' }).hover();
    await page.getByLabel('移入回收站 历史歌曲一', { exact: true }).click();
    await page.getByLabel('打开回收站', { exact: true }).click();
    assert.deepEqual(await names(), ['历史歌曲一']);
    assert.equal(await categories.count(), 0);
    await page.getByRole('button', { name: '返回素材库', exact: true }).click();
    await categories.getByRole('button', { name: '音频', exact: true }).click();
    assert.deepEqual(await names(), ['资产环境音']);
    await categories.getByRole('button', { name: '对话', exact: true }).click();
    assert.deepEqual(await names(), ['历史歌曲二']);
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.locator('.project-card').first().dblclick();
    await workflow.getByRole('button', { name: '素材库', exact: true }).click();
    await categories.getByRole('button', { name: '对话', exact: true }).click();
    await page.getByLabel('打开回收站', { exact: true }).click();
    assert.deepEqual(await names(), ['历史歌曲一']);
    await page.locator('.media-library-card').first().hover();
    await page.getByLabel('恢复 历史歌曲一', { exact: true }).click();
    assert.deepEqual((await names()).sort(), ['历史歌曲一', '历史歌曲二']);
    await categories.getByRole('button', { name: '音频', exact: true }).click();
    assert.deepEqual(await names(), ['资产环境音']);
    await categories.getByRole('button', { name: '全部', exact: true }).click();
    assert.ok((await names()).includes('无关联音频'));
    assert.ok((await names()).includes('无关联图片'));
    const persisted = await page.evaluate(() => fixtureContent.mediaLibrary.assets.filter(a => ['历史歌曲一', '历史歌曲二'].includes(a.id)));
    assert.ok(persisted.every(a => a.chatOrigin?.title === '音频生成对话'));
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
