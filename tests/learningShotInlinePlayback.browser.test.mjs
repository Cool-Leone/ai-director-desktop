import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture, importReference, extractClips } from './learningClips.browser.fixture.mjs';

const table = page => page.getByRole('region', { name: '当前视频分镜表格' });
const openAssets = page => page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: 'AI生成', exact: true }).click();

for (const mode of ['rendered', 'draft', 'grouped']) {
  test(`${mode} shots play inside the table, pause, switch and stop at their boundaries`, { timeout: 60000 }, async () => {
    const { browser, page, errors } = await learningFixture();
    try {
      await importReference(page);
      if (mode === 'rendered') await extractClips(page);
      await page.getByRole('button', { name: '返回项目', exact: true }).click();
      await page.evaluate(mode => {
        const library = fixtureContent.mediaLibrary;
        const video = { ...library.learningReferenceVideo };
        if (mode !== 'rendered') {
          video.clips = [];
          video.draftShots = Array.from({ length: 6 }, (_, i) => ({ index: i + 1, start: i / 2, end: (i + 1) / 2 }));
        }
        if (mode === 'grouped') {
          video.generationGrouping = {
            mode: 'duration',
            sourceSignature: JSON.stringify(video.draftShots.map(r => [`${r.index}:${r.start}:${r.end}`, r.start, r.end])),
            ranges: [{ start: 0, end: 1.5 }, { start: 1.5, end: 3 }],
            prompts: { 'group:24:0-36': '合并提示词' },
          };
        }
        const other = { ...video, path: 'https://fixture.test/second.mp4', name: 'second.mp4' };
        library.learningReferenceVideo = video;
        library.learningReferenceVideos = [video, other];
      }, mode);
      await page.locator('.project-card').first().dblclick();
      await openAssets(page);
      const rows = table(page).locator('tbody tr');
      const video = index => rows.nth(index).locator('video');
      await page.waitForFunction(() => [...document.querySelectorAll('.learning-shot-table-clip video')].slice(0, 2).every(v => v.poster));
      const before = await rows.first().locator('.learning-shot-table-clip').boundingBox();
      await rows.first().getByRole('button', { name: '播放镜头1片段', exact: true }).click();
      await page.waitForFunction(() => !document.querySelector('.learning-shot-table-clip video').paused);
      assert.equal(await page.getByRole('dialog', { name: '分镜素材预览' }).count(), 0);
      assert.deepEqual(await rows.first().locator('.learning-shot-table-clip').boundingBox(), before, 'player does not resize the row');
      await rows.first().getByRole('button', { name: '暂停镜头1片段', exact: true }).click();
      assert.equal(await video(0).evaluate(v => v.paused), true);
      await rows.first().getByRole('button', { name: '播放镜头1片段', exact: true }).click();
      await rows.nth(1).getByRole('button', { name: '播放镜头2片段', exact: true }).click();
      await page.waitForFunction(() => {
        const videos = [...document.querySelectorAll('.learning-shot-table-clip video')];
        return videos[0].paused && !videos[1].paused;
      });
      const start = mode === 'rendered' ? 0 : mode === 'grouped' ? 1.5 : 0.5;
      const end = mode === 'rendered' || mode === 'draft' ? 1 : 3;
      assert.ok(await video(1).evaluate((v, start) => v.currentTime >= start, start));
      await page.waitForFunction(end => {
        const v = document.querySelectorAll('.learning-shot-table-clip video')[1];
        return v.paused && v.currentTime >= end - 0.05 && v.currentTime < end;
      }, end);
      await rows.nth(1).getByRole('button', { name: '播放镜头2片段', exact: true }).click();
      await page.waitForFunction(({ start, end }) => {
        const v = document.querySelectorAll('.learning-shot-table-clip video')[1];
        return !v.paused && v.currentTime >= start && v.currentTime < end - 0.05;
      }, { start, end });
      await table(page).getByRole('textbox', { name: '镜头 02 分镜提示词', exact: true }).fill('边看边修改提示词');
      await page.getByRole('button', { name: '选择视频 second.mp4', exact: true }).click();
      assert.ok(await table(page).locator('video').evaluateAll(videos => videos.every(v => v.paused)), 'changing reference stops playback');
      assert.equal(await page.getByRole('dialog', { name: '分镜素材预览' }).count(), 0);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
}
