import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('retired previs category: historical assets live in Other with source links, no previs tab or filters', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(async page => page.evaluate(() => {
    const a = 'learning-video:https://fixture.test/reference.mp4';
    const b = 'learning-video:https://fixture.test/second.mp4';
    const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = '#245977'; ctx.fillRect(0, 0, 320, 180);
    ctx.fillStyle = '#e5f1ff'; ctx.font = '24px sans-serif'; ctx.fillText('PREVIS', 115, 100);
    const image = (id, name, source = 'fixture') => ({ id, name, kind: 'image', url: canvas.toDataURL(), source, prompt: '' });
    const videoA = { name: '山门', path: 'https://fixture.test/reference.mp4', duration: 3, shots: [], clips: [] };
    const videoB = { name: '河边', path: 'https://fixture.test/second.mp4', duration: 3, shots: [], clips: [] };
    fixtureContent.outline = [{ id: a, title: '山门', visualPrompt: '提示词' }, { id: b, title: '河边', visualPrompt: '提示词' }];
    fixtureContent.mediaLibrary = {
      learningReferenceVideo: videoA, learningReferenceVideos: [videoA, videoB], learningActiveVideoPath: videoA.path,
      deletedAssetIds: ['trash'],
      assets: [image('old', '预演旧图', '本地导入'), { ...image('board', '预演新图'), chatOrigin: { sessionId: 'old-chat', title: '历史生成记录' } }, image('capture', '俯视截图', '2D 预演截图'),
        { id: 'position', name: '站位视频', kind: 'video', source: 'AI 站位视频生成', prompt: '', url: 'https://fixture.test/position.mp4' },
        image('shared', '共用角色'), image('other', '无关素材'),
        { id: 'formal', name: '正式视频', kind: 'video', source: 'AI 分镜生成', prompt: '', url: 'https://fixture.test/formal.mp4' },
        image('trash', '已删除预演'), image('legacy', '历史三维图', '3D 布景截图')],
      visualAssets: [{ id: 'shared-character', category: 'character', name: '共用角色', description: '', imageAssetId: 'shared' },
        { id: 'previs-character', category: 'character', name: '预演新图', description: '', imageAssetId: 'board' }],
      storyboards: {
        [a]: { sourcePrompt: '提示词', shots: [{ id: 'a-shot', prompt: '山门前站位', referenceAssetIds: ['shared'], imageAssetIds: ['old', 'board'], imageAssetId: 'board', poseReferenceAssetIds: ['board'], positionReferenceAssetIds: ['capture', 'trash'], positionVideoAssetId: 'position', videoAssetId: 'formal' }] },
        [b]: { sourcePrompt: '提示词', shots: [{ id: 'b-empty', prompt: '空镜' }, { id: 'b-shot', prompt: '河边人物', referenceAssetIds: ['shared'] }] },
      },
    };
  }));
  try {
    const workflow = page.getByRole('navigation', { name: '项目工作流' });
    await workflow.getByRole('button', { name: '素材库', exact: true }).click();
    const library = page.getByRole('region', { name: '素材库', exact: true });
    const cards = page.locator('.media-library-card');
    const categories = page.getByRole('group', { name: '素材分类筛选', exact: true });
    const names = async () => cards.locator(':scope > strong').allTextContents();
    const card = name => cards.filter({ has: page.locator('strong', { hasText: new RegExp(`^${name}$`) }) });

    assert.deepEqual((await categories.locator('.media-category-control > button:first-child').allTextContents()).slice(0, 8), ['全部', '角色', '场景', '道具', '音频', '视频', '对话', '导入']);
    assert.equal(await categories.getByRole('button', { name: '预演', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '打开预演筛选', exact: true }).count(), 0);

    await categories.getByRole('button', { name: '其他', exact: true }).click();
    // 历史预演生成结果、站位视频、历史截图、参考视频切片全部归入「其他」。
    assert.deepEqual((await names()).sort(), ['俯视截图', '站位视频', '山门', '河边', '无关素材', '历史三维图', '预演旧图'].sort());
    assert.match(await library.locator('.media-library-title small').textContent(), /其他 7 项/);

    await card('预演旧图').getByRole('button', { name: '返回 山门 · 分镜 01', exact: true }).click();
    await page.getByLabel('分镜 01 提示词', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '预演编辑', exact: true }).count(), 0);
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.locator('.project-card').first().dblclick();
    await workflow.waitFor();
    const saved = await page.evaluate(() => ({ assets: fixtureContent.mediaLibrary.assets, shot: Object.values(fixtureContent.mediaLibrary.storyboards)[0].shots[0] }));
    assert.ok(saved.shot.imageAssetIds.includes('old'));
    assert.equal(saved.assets.find(a => a.id === 'old').previsSources[0].shotId, 'a-shot');
    assert.equal(saved.assets.find(a => a.id === 'shared').previsSources, undefined);

    await workflow.getByRole('button', { name: '素材库', exact: true }).click();
    await categories.getByRole('button', { name: '其他', exact: true }).click();
    await card('预演旧图').click();
    await card('预演旧图').getByLabel('移入回收站 预演旧图', { exact: true }).click();
    assert.ok(!(await names()).includes('预演旧图'));
    await library.getByRole('button', { name: '打开回收站', exact: true }).click();
    await page.getByRole('region', { name: '素材回收站', exact: true }).waitFor();
    assert.deepEqual((await names()).sort(), ['已删除预演', '预演旧图'].sort());
    await page.locator('.media-library-card').filter({ has: page.locator('strong', { hasText: /^预演旧图$/ }) }).hover();
    await page.getByRole('region', { name: '素材回收站', exact: true }).getByRole('button', { name: '恢复 预演旧图', exact: true }).click();
    await library.waitFor();
    // 恢复后仍是历史预演素材，归属「其他」分类。
    await categories.getByRole('button', { name: '其他', exact: true }).click();
    assert.ok((await names()).includes('预演旧图'));

    for (const width of [1920, 1200, 1000]) {
      await page.setViewportSize({ width, height: 1000 });
      assert.equal(await library.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
    }
    await page.setViewportSize({ width: 1600, height: 1000 });
    fs.mkdirSync('tmp', { recursive: true });
    await page.screenshot({ path: 'tmp/previs-library.png' });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
