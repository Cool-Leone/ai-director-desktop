import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('previs previews match video size, browse selected thumbnails and safely fall back after removal', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await learningFixture(async page => page.evaluate(() => {
    const chapterId = 'learning-video:https://fixture.test/reference.mp4';
    const ids = Array.from({ length: 10 }, (_, i) => `pose-${i}`);
    const image = document.createElement('canvas'); image.width = 160; image.height = 90;
    const context = image.getContext('2d');
    const assets = ids.map((id, i) => {
      context.fillStyle = `hsl(${i * 35} 50% 35%)`; context.fillRect(0, 0, 160, 90);
      context.fillStyle = 'white'; context.font = '24px sans-serif'; context.fillText(`Pose ${i + 1}`, 35, 52);
      return { id, kind: 'image', name: `参考 ${i + 1}`, url: image.toDataURL(), source: i === 0 ? '2D 预演截图' : 'fixture' };
    });
    fixtureContent.outline = [{ id: chapterId, title: '预览测试', visualPrompt: '分镜提示词' }];
    fixtureContent.mediaLibrary = {
      learningReferenceVideo: { name: '预览测试', path: 'https://fixture.test/reference.mp4', duration: 3, shots: [], clips: [] },
      assets: [...assets, { id: 'material', kind: 'image', name: '场景参考', url: image.toDataURL() }, { id: 'video', kind: 'video', name: '视频', url: 'https://fixture.test/preview.mp4' }],
      storyboards: { [chapterId]: { sourcePrompt: '分镜提示词', shots: [
        { id: 'many', prompt: '多张参考图', referenceAssetIds: ['material'], positionReferenceAssetIds: ids, poseReferenceAssetIds: ['pose-2', 'pose-0', ...ids.slice(3), 'pose-1'], videoAssetIds: ['video'] },
        { id: 'empty', prompt: '尚未选参考' },
        { id: 'single', prompt: '单张参考', imageAssetIds: ['pose-1'], poseReferenceAssetIds: ['pose-1'] },
      ] } },
    };
  }));
  try {
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: 'AI生成', exact: true }).click();
    await page.getByRole('navigation', { name: 'AI 生成阶段' }).getByRole('button', { name: 'AI生成', exact: true }).click();
    const preview = page.getByRole('region', { name: '分镜 01 预演参考', exact: true });
    const thumbs = preview.getByRole('group', { name: '分镜 01 已选预演参考图', exact: true });
    const main = preview.locator('.storyboard-reference-main');
    const expected = ['pose-2', 'pose-0', ...Array.from({ length: 7 }, (_, i) => `pose-${i + 3}`), 'pose-1'];
    assert.deepEqual(await thumbs.getByRole('button').evaluateAll(nodes => nodes.map(node => node.dataset.referenceId)), expected);
    assert.equal(await main.locator('img').getAttribute('alt'), '参考 3');
    assert.equal(await thumbs.getByRole('button').first().getAttribute('aria-pressed'), 'true');
    for (const width of [2048, 1600, 1200, 1000]) {
      await page.setViewportSize({ width, height: 1000 });
      const dimensions = await page.locator('.storyboard-table-row').first().evaluate(row => {
        const rect = selector => { const r = row.querySelector(selector).getBoundingClientRect(); return [r.width, r.height, r.y]; };
        return [rect('.storyboard-reference-preview-player .storyboard-source-screen'), rect('.storyboard-generated-clip .storyboard-source-screen')];
      });
      dimensions[0].forEach((value, i) => assert.ok(Math.abs(value - dimensions[1][i]) < 1, `${width}px preview aligns with video`));
      assert.ok(Math.abs(dimensions[0][0] / dimensions[0][1] - 16 / 9) < 0.01);
      assert.equal(await thumbs.evaluate(node => node.scrollWidth > node.clientWidth), true);
    }
    await page.setViewportSize({ width: 1600, height: 1000 });
    await thumbs.getByRole('button').last().click();
    assert.equal(await main.locator('img').getAttribute('alt'), '参考 2');
    assert.equal(await thumbs.getByRole('button').last().getAttribute('aria-pressed'), 'true');
    assert.ok(await thumbs.evaluate(node => node.scrollLeft > 0));
    assert.equal(await page.getByRole('button', { name: '预演编辑', exact: true }).count(), 0);
    assert.equal(await main.evaluate(node => node.tagName), 'DIV');
    await preview.getByRole('button', { name: '取消参考 参考 2', exact: true }).click();
    assert.equal(await thumbs.getByRole('button').count(), 9);
    assert.equal(await main.locator('img').getAttribute('alt'), '参考 3');
    assert.equal(await thumbs.getByRole('button').first().getAttribute('aria-pressed'), 'true');
    const single = page.getByRole('region', { name: '分镜 03 预演参考', exact: true });
    await single.getByRole('button', { name: '取消参考 参考 2', exact: true }).click();
    assert.equal(await single.locator('[data-reference-id]').count(), 0);
    assert.match(await single.innerText(), /未选参考图/);
    const empty = page.getByRole('region', { name: '分镜 02 预演参考', exact: true });
    assert.match(await empty.innerText(), /未选参考图/);
    const saveCount = await page.evaluate(() => fixtureCalls.filter(call => call.command === 'save_project_content').length);
    await page.waitForFunction(count => fixtureCalls.filter(call => call.command === 'save_project_content').length > count, saveCount);
    const saved = await page.evaluate(() => {
      const lib = fixtureContent.mediaLibrary;
      return { assets: lib.assets.map(a => a.id), selected: Object.values(lib.storyboards)[0].shots[0].poseReferenceAssetIds };
    });
    assert.ok(saved.assets.includes('pose-1'));
    assert.deepEqual(saved.selected, expected.slice(0, -1));
    await page.screenshot({ path: 'tmp/storyboard-reference-preview.png', fullPage: true });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
