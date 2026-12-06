import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('export switches video and audio settings, formats, paths and requests while preserving mix settings', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    fixtureContent.mediaLibrary = {
      assets: [{ id: 'v', name: '原视频', kind: 'video', localPath: 'https://fixture.test/reference.mp4', url: 'https://fixture.test/reference.mp4', source: '本地导入', prompt: '' }],
      videoFrameMetadata: { v: { path: 'https://fixture.test/reference.mp4', frameCount: 72, frameRate: 24 } },
      editTimelines: [{ id: 't', name: '时间线 01', frameRate: 24, assetIds: ['v'], textTrackCount: 1,
        videoClipPlacements: { v: { start: 0, duration: 3, track: 0, volumeDb: -6, fadeIn: 0.2, fadeOut: 0.3, audioKeyframes: [{ time: 1, volumeDb: -3 }] } },
        textClips: [{ id: 'title', track: 0, start: 0, duration: 3, text: '字幕', fontSize: 64, color: '#ffffff' }] }], editActiveTimelineId: 't',
    };
    const original = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => {
      if (command === 'export_edit_timeline') {
        fixtureCalls.push({ command, args: structuredClone(args) });
        if (window.exportBlock) return new Promise(resolve => { window.finishExport = resolve; });
        return;
      }
      return original(command, args);
    };
  }));
  try {
    await page.addStyleTag({ content: fs.readFileSync('src/editWorkspaceLayout.css', 'utf8') });
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: '剪辑', exact: true }).click();
    await page.getByRole('button', { name: '隐藏文字 1', exact: true }).click();
    await page.waitForFunction(() => fixtureContent.mediaLibrary.editTimelines[0].textTrackSettings?.[0]?.hidden === true);
    assert.equal(await page.locator('.edit-text-clip').count(), 1);
    assert.equal(await page.locator('.edit-preview-text-overlay').count(), 0);
    await page.getByRole('button', { name: '导出视频', exact: true }).click();
    const hiddenDialog = page.locator('.edit-export-dialog');
    await hiddenDialog.getByPlaceholder(/选择 .* 文件路径/).fill('D:/exports/hidden-text.mp4');
    await hiddenDialog.getByRole('button', { name: '开始导出', exact: true }).click();
    await hiddenDialog.getByRole('status').waitFor();
    const hiddenExport = await page.evaluate(() => fixtureCalls.filter(c => c.command === 'export_edit_timeline').at(-1).args.input);
    assert.ok(hiddenExport.videoSegments.every(segment => segment.kind !== 'image'));
    await hiddenDialog.getByRole('button', { name: '关闭', exact: true }).click();
    await page.getByRole('button', { name: '显示文字 1', exact: true }).click();
    await page.waitForFunction(() => fixtureContent.mediaLibrary.editTimelines[0].textTrackSettings?.[0]?.hidden === false);
    await page.getByRole('button', { name: '导出视频', exact: true }).click();
    const dialog = page.locator('.edit-export-dialog');
    const path = dialog.getByPlaceholder(/选择 .* 文件路径/);
    await path.fill('D:/exports/test.mp4');
    assert.equal(await dialog.getByLabel('分辨率', { exact: true }).count(), 1);
    await dialog.getByRole('button', { name: '导出音频', exact: true }).click();
    assert.equal(await path.inputValue(), 'D:/exports/test.mp3');
    assert.equal(await dialog.getByLabel('分辨率', { exact: true }).count(), 0);
    assert.equal(await dialog.getByLabel('视频码率', { exact: true }).count(), 0);
    const format = dialog.getByLabel('音频格式', { exact: true });
    assert.equal(await format.inputValue(), 'mp3');
    await format.selectOption('wav');
    assert.equal(await path.inputValue(), 'D:/exports/test.wav');
    assert.equal(await dialog.getByLabel('音频码率', { exact: true }).count(), 0);
    await dialog.getByRole('button', { name: '开始导出', exact: true }).click();
    await dialog.getByRole('status').waitFor();
    const exports = () => page.evaluate(() => fixtureCalls.filter(c => c.command === 'export_edit_timeline').map(c => c.args.input));
    const audio = (await exports()).at(-1);
    assert.equal(audio.outputFormat, 'wav');
    assert.equal(audio.outputPath, 'D:/exports/test.wav');
    assert.ok(audio.videoSegments.every(segment => segment.kind === 'video' && !segment.muted));
    assert.equal(audio.videoSegments[0].volumeDb, -6);
    assert.equal(audio.videoSegments[0].fadeIn, 0.2);
    assert.equal(audio.videoSegments[0].fadeOut, 0.3);
    assert.equal(audio.videoSegments[0].audioKeyframes[0].volumeDb, -3);
    assert.equal(audio.duration, 3);
    await format.selectOption('m4a');
    assert.equal(await path.inputValue(), 'D:/exports/test.m4a');
    await dialog.getByLabel('音频码率', { exact: true }).selectOption('320k');
    await page.evaluate(() => { window.exportBlock = true; });
    await dialog.getByRole('button', { name: '开始导出', exact: true }).click();
    await dialog.getByRole('button', { name: '正在导出…', exact: true }).waitFor();
    assert.equal(await dialog.getByRole('button', { name: '导出视频', exact: true }).isDisabled(), true);
    assert.equal(await path.isDisabled(), true);
    await page.evaluate(() => { window.finishExport(); window.exportBlock = false; });
    await dialog.getByRole('status').waitFor();
    assert.equal((await exports()).at(-1).audioBitrate, '320k');
    await dialog.getByRole('button', { name: '导出视频', exact: true }).click();
    assert.equal(await path.inputValue(), 'D:/exports/test.mp4');
    assert.equal(await dialog.getByLabel('分辨率', { exact: true }).count(), 1);
    await dialog.getByRole('button', { name: '开始导出', exact: true }).click();
    await dialog.getByRole('status').waitFor();
    const video = (await exports()).at(-1);
    assert.equal(video.outputFormat, 'mp4');
    assert.ok(video.videoSegments.some(segment => segment.kind === 'image'));
    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await dialog.getByRole('button', { name: '导出音频', exact: true }).click();
      const bounds = await dialog.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 1600 && bounds.y + bounds.height <= 1000);
      assert.equal(await dialog.getByRole('button', { name: '导出音频', exact: true }).evaluate(el => getComputedStyle(el).color), 'rgb(238, 238, 238)');
      fs.mkdirSync('tmp', { recursive: true });
      await page.screenshot({ path: `tmp/edit-audio-export-${theme}.png` });
      await dialog.getByRole('button', { name: '导出视频', exact: true }).click();
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
