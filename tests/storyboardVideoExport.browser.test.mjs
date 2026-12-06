import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture, importReference } from './learningClips.browser.fixture.mjs';

test('export selected shot video versions with chapter and shot names', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await learningFixture();
  try {
    await importReference(page);
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.evaluate(() => {
      const lib = fixtureContent.mediaLibrary, ref = lib.learningReferenceVideo;
      const id = `learning-video:${ref.path}`;
      fixtureContent.outline = [{ id, title: ref.name, visualPrompt: '镜头' }];
      lib.assets = ['latest', 'old', 'second'].map(id => ({ id, kind: 'video', name: id, url: `C:/fixture/${id}.mp4`, localPath: `C:/fixture/${id}.mp4`, originalPath: `C:/fixture/original-${id}.mp4`, source: 'AI 分镜生成', prompt: '' }));
      lib.storyboards = { [id]: { sourcePrompt: '镜头', shots: [
        { id: 'one', prompt: '镜头01', videoAssetIds: ['latest', 'old'] },
        { id: 'extra', parentShotId: 'one', shotNumber: '01a', prompt: '补充', videoAssetIds: ['second'] },
        { id: 'missing', prompt: '镜头02' },
      ] } };
      fixtureSelected = 'C:/exports';
      const native = fixtureInvoke;
      window.fixtureInvoke = async (command, args) => {
        if (command === 'export_library_assets') {
          fixtureCalls.push({ command, args: structuredClone(args) });
          return { exported: args.assets.length, failed: [] };
        }
        return native(command, args);
      };
    });
    await page.locator('.project-card').first().dblclick();
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: 'AI生成', exact: true }).click();
    await page.getByRole('navigation', { name: 'AI 生成阶段' }).getByRole('button', { name: 'AI生成', exact: true }).click();
    const layout = await page.evaluate(async () => {
      const header = document.querySelector('.storyboard-video-heading');
      header.style.width = '250px';
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const narrow = [...header.querySelectorAll('.storyboard-video-action-text')].map(element => getComputedStyle(element).display);
      header.style.width = '500px';
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const wide = [...header.querySelectorAll('.storyboard-video-action-text')].map(element => getComputedStyle(element).display);
      header.style.removeProperty('width');
      return { narrow, wide };
    });
    assert.deepEqual(layout.narrow, ['none', 'none', 'none']);
    assert.ok(layout.wide.every(display => display !== 'none'));
    await page.getByRole('region', { name: '分镜 01 生成视频' }).getByRole('button', { name: '播放版本 V1', exact: true }).click();
    await page.getByRole('button', { name: '导出分镜视频' }).click();
    await page.getByRole('status').filter({ hasText: '已导出 2 个分镜视频；无视频的镜号：02' }).waitFor();
    const result = await page.evaluate(() => ({ call: fixtureCalls.find(call => call.command === 'export_library_assets'), name: fixtureContent.mediaLibrary.learningReferenceVideo.name.replace(/\.[^.]+$/, '') }));
    assert.deepEqual(result.call.args, { directory: 'C:/exports', assets: [
      { name: `${result.name} · 01`, kind: 'video', sourcePath: 'C:/fixture/original-old.mp4' },
      { name: `${result.name} · 01a`, kind: 'video', sourcePath: 'C:/fixture/original-second.mp4' },
    ] });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
