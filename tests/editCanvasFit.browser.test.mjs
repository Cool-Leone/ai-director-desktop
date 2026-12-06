import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('portrait cover is centered, supports contain and exports standard dimensions for the chosen ratio', { timeout: 120000 }, async () => {
  fs.mkdirSync('tmp', { recursive: true });
  execFileSync('src-tauri/binaries/ffmpeg.exe', ['-v', 'error', '-f', 'lavfi', '-i',
    'color=red:s=736x1280:r=24:d=1,drawbox=x=360:y=0:w=16:h=1280:color=lime:t=fill',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-y', 'tmp/edit-portrait-fit.mp4']);
  const video = fs.readFileSync('tmp/edit-portrait-fit.mp4');
  const { browser, page, errors } = await learningFixture(async page => {
    await page.route('https://fixture.test/portrait.mp4', route => route.fulfill({ contentType: 'video/mp4', body: video }));
    await page.evaluate(() => {
      fixtureContent.mediaLibrary = {
        assets: [{ id: 'v', name: '竖屏视频', kind: 'video', source: '本地导入', prompt: '', localPath: 'https://fixture.test/portrait.mp4', url: 'https://fixture.test/portrait.mp4' }],
        videoFrameMetadata: { v: { path: 'https://fixture.test/portrait.mp4', frameCount: 24, frameRate: 24 } },
        editTimelines: [{ id: 't', name: '时间线 01', canvasRatio: '9:16', frameRate: 24, assetIds: ['v'] }], editActiveTimelineId: 't',
      };
    });
  });
  try {
    await page.addStyleTag({ content: fs.readFileSync('src/editWorkspaceLayout.css', 'utf8') });
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: '剪辑', exact: true }).click();
    await page.locator('[data-edit-clip-id="v"]').click();
    await page.waitForFunction(() => document.querySelector('[data-edit-media] video')?.videoWidth === 736);
    const canvas = page.locator('.edit-preview-canvas');
    const media = page.locator('[data-edit-media]');
    const checkFit = async (fit) => {
      await page.waitForFunction(fit => {
        const c = document.querySelector('.edit-preview-canvas');
        const m = document.querySelector('[data-edit-media]');
        const cb = c.getBoundingClientRect(), mb = m.getBoundingClientRect();
        return Math.abs((cb.x + cb.width / 2) - (mb.x + mb.width / 2)) < 1
          && Math.abs((cb.y + cb.height / 2) - (mb.y + mb.height / 2)) < 1
          && (fit === 'cover' ? Math.abs(mb.height - c.clientHeight) < 1 && mb.width > c.clientWidth
            : Math.abs(mb.width - c.clientWidth) < 1 && mb.height < c.clientHeight);
      }, fit);
    };
    const fit = page.getByLabel('画面适配', { exact: true });
    assert.equal(await fit.inputValue(), 'cover');
    await checkFit('cover');
    const cb = await canvas.boundingBox(), mb = await media.boundingBox();
    assert.ok(Math.abs(mb.width / mb.height - 736 / 1280) < 0.001);
    assert.ok(Math.abs(cb.width / cb.height - 9 / 16) < 0.001);
    assert.ok(Math.abs(mb.width / cb.width - 736 / 720) < 0.001, 'preview uses the same crop as the standard export');
    await fit.selectOption('contain');
    await checkFit('contain');
    await page.getByRole('button', { name: '居中铺满', exact: true }).click();
    assert.equal(await fit.inputValue(), 'cover');
    await checkFit('cover');
    await page.screenshot({ path: 'tmp/edit-canvas-cover.png' });
    assert.equal(await page.locator('.edit-player-controls').getByLabel('分辨率', { exact: true }).count(), 0);
    await page.getByRole('button', { name: '导出视频', exact: true }).click();
    const dialog = page.locator('.edit-export-dialog');
    await dialog.getByPlaceholder(/选择 .* 文件路径/).fill('D:/exports/portrait.mp4');
    const resolution = dialog.getByLabel('分辨率', { exact: true });
    for (const [preset, width, height] of [['720p', 720, 1280], ['1080p', 1080, 1920], ['2160p', 2160, 3840]]) {
      assert.match(await resolution.locator(`option[value="${preset}"]`).textContent(), new RegExp(`${width} × ${height}`));
      await resolution.selectOption(preset);
      await dialog.getByRole('button', { name: '开始导出', exact: true }).click();
      await dialog.getByRole('status').waitFor();
      const result = await page.evaluate(() => fixtureCalls.filter(c => c.command === 'export_edit_timeline').at(-1).args.input);
      assert.equal(result.width, width);
      assert.equal(result.height, height);
      assert.equal(result.videoSegments[0].transform.fit, 'cover');
      assert.equal(result.videoSegments[0].transform.x, 0);
      assert.equal(result.videoSegments[0].transform.y, 0);
    }
    await resolution.selectOption('custom');
    assert.equal(await dialog.getByLabel('宽度', { exact: true }).inputValue(), '2160');
    await dialog.getByLabel('宽度', { exact: true }).fill('720');
    assert.equal(await dialog.getByLabel('高度', { exact: true }).inputValue(), '1280');
    await dialog.getByLabel('高度', { exact: true }).fill('1920');
    assert.equal(await dialog.getByLabel('宽度', { exact: true }).inputValue(), '1080');
    await page.screenshot({ path: 'tmp/edit-canvas-export.png' });
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await page.getByLabel('画布比例', { exact: true }).selectOption('16:9');
    assert.equal(await fit.inputValue(), 'cover');
    await page.getByRole('button', { name: '导出视频', exact: true }).click();
    assert.match(await resolution.locator('option[value="720p"]').textContent(), /1280 × 720/);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
