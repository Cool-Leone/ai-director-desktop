import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture, importReference } from './learningClips.browser.fixture.mjs';

test('send selected versions in shot order and protect an existing timeline', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await learningFixture();
  try {
    await importReference(page);
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.evaluate(() => {
      const lib = fixtureContent.mediaLibrary, ref = lib.learningReferenceVideo;
      const id = `learning-video:${ref.path}`;
      fixtureContent.outline = [{ id, title: ref.name, visualPrompt: '镜头' }];
      const asset = id => ({ id, kind: 'video', name: id, url: `https://fixture.test/${id}.mp4`, localPath: `https://fixture.test/${id}.mp4`, source: 'AI 分镜生成', prompt: '' });
      lib.assets = ['latest', 'old', 'second'].map(asset);
      lib.videoFrameMetadata = Object.fromEntries(lib.assets.map((a, i) => [a.id, { path: a.localPath, frameCount: [50, 75, 100][i], frameRate: 25 }]));
      lib.storyboards = { [id]: { sourcePrompt: '镜头', shots: [
        { id: 'one', prompt: '镜头01', videoAssetIds: ['latest', 'old'] },
        { id: 'extra', parentShotId: 'one', shotNumber: '01a', prompt: '补充', videoAssetIds: ['second'] },
        { id: 'missing', prompt: '镜头02' },
      ] } };
    });
    await page.locator('.project-card').first().dblclick();
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: 'AI生成', exact: true }).click();
    await page.getByRole('navigation', { name: 'AI 生成阶段' }).getByRole('button', { name: 'AI生成', exact: true }).click();
    await page.getByRole('region', { name: '分镜 01 生成视频' }).getByRole('button', { name: '播放版本 V1', exact: true }).click();
    await page.getByRole('button', { name: '一键送入剪辑' }).click();
    const dialog = page.getByRole('dialog', { name: '一键送入剪辑' });
    await dialog.getByText(/已将 2 个镜头加入/).waitFor();
    assert.match(await dialog.innerText(), /镜号：02/);
    let timeline = await page.evaluate(() => fixtureContent.mediaLibrary.editTimelines.find(t => t.id === fixtureContent.mediaLibrary.editActiveTimelineId));
    assert.deepEqual(timeline.assetIds.map(id => timeline.clipSourceAssetIds[id]), ['old', 'second']);
    assert.deepEqual(timeline.assetIds.map(id => timeline.videoClipPlacements[id].start), [0, 3]);
    await dialog.getByRole('button', { name: '关闭' }).click();
    await page.getByRole('button', { name: '一键送入剪辑' }).click();
    await dialog.getByText(/已有剪辑内容/).waitFor();
    await dialog.getByRole('button', { name: '新建副本' }).click();
    await dialog.getByText(/已将 2 个镜头加入/).waitFor();
    const timelines = await page.evaluate(() => fixtureContent.mediaLibrary.editTimelines);
    assert.deepEqual(timelines.find(item => item.id === timeline.id), timeline);
    assert.ok(timelines.some(item => item.name === `${timeline.name} (2)`));
    await dialog.getByRole('button', { name: '关闭' }).click();
    await page.getByRole('button', { name: '一键送入剪辑' }).click();
    await dialog.getByRole('button', { name: '追加到已有时间线' }).click();
    await dialog.getByText(/已将 2 个镜头加入/).waitFor();
    const appended = await page.evaluate(id => fixtureContent.mediaLibrary.editTimelines.find(t => t.id === id), timeline.id);
    assert.deepEqual(appended.assetIds.map(id => appended.clipSourceAssetIds[id]), ['old', 'second', 'old', 'second']);
    assert.deepEqual(appended.assetIds.map(id => appended.videoClipPlacements[id].start), [0, 3, 7, 10]);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
