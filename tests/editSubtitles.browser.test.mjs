import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('full preview subtitles cover all audio, preserve manual text, support replace, cancel and stale-result protection', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    fixtureContent.mediaLibrary = {
      assets: [{ id: 'v', name: '原视频', kind: 'video', localPath: 'https://fixture.test/reference.mp4', url: 'https://fixture.test/reference.mp4', source: '本地导入', prompt: '' }],
      videoFrameMetadata: { v: { path: 'https://fixture.test/reference.mp4', frameCount: 72, frameRate: 24 } },
      editTimelines: [{ id: 't', name: '时间线 01', frameRate: 24, assetIds: ['c1', 'c2'], clipSourceAssetIds: { c1: 'v', c2: 'v' },
        videoClipPlacements: { c1: { start: 1, duration: 1, sourceStartFrame: 24, sourceFrameCount: 48, track: 0, reverse: true, volumeDb: -6 }, c2: { start: 3, duration: 3, track: 0 } },
        textTrackCount: 1, textClips: [{ id: 'manual', track: 0, start: 0, duration: 2, text: '手动标题', fontSize: 64, color: '#ffffff' }] }], editActiveTimelineId: 't'
    };
    const original = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => {
      if (command === 'transcribe_edit_preview') {
        fixtureCalls.push({ command, args: structuredClone(args) });
        fixtureHandlers['edit-subtitles-progress']?.({ payload: { jobId: args.input.jobId, message: '正在识别全片语音…', progress: 35 } });
        if (window.subtitleBlock) return new Promise(resolve => { window.finishSubtitles = resolve; });
        return [{ start: 1.16, end: 1.8, text: '你好。' }, { start: 3.2, end: 4.4, text: 'Hello, world.' }];
      }
      if (command === 'cancel_edit_subtitles') { fixtureCalls.push({ command, args }); finishSubtitles([]); return; }
      if (command === 'prepare_edit_timeline_preview') return 'https://fixture.test/reference.mp4';
      return original(command, args);
    };
  }));
  try {
    await page.addStyleTag({ content: fs.readFileSync('src/editSubtitles.css', 'utf8') });
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: '剪辑', exact: true }).click();
    const open = () => page.getByRole('button', { name: '生成字幕', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '生成字幕' });
    const start = () => dialog.getByRole('button', { name: '开始生成' }).click();
    const saved = () => page.evaluate(() => fixtureContent.mediaLibrary.editTimelines[0].textClips);
    await open();
    await page.screenshot({ path: 'tmp/edit-subtitles-dialog.png' });
    await start();
    await dialog.getByRole('status').filter({ hasText: '已生成 2 条字幕' }).waitFor();
    await page.waitForFunction(() => fixtureContent.mediaLibrary.editTimelines[0].textClips.length === 3);
    const call = await page.evaluate(() => fixtureCalls.find(c => c.command === 'transcribe_edit_preview').args.input);
    assert.equal(call.duration, 6);
    assert.equal(call.segments.length, 2);
    assert.deepEqual(call.segments.map(s => [s.start, s.duration, s.sourceStart, s.sourceDuration, s.reverse]), [[1, 1, 1, 2, true], [3, 3, 0, 3, false]]);
    let clips = await saved();
    assert.equal(clips.length, 3);
    assert.equal(clips[0].text, '手动标题');
    assert.equal(clips[1].track, 1);
    assert.equal(clips[2].text, 'Hello, world.');
    assert.equal(clips[1].start, 28 / 24);
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    await page.getByRole('button', { name: '撤销轨道操作' }).click();
    await page.waitForFunction(() => fixtureContent.mediaLibrary.editTimelines[0].textClips.length === 1);
    await page.getByRole('button', { name: '重做轨道操作' }).click();
    await page.waitForFunction(() => fixtureContent.mediaLibrary.editTimelines[0].textClips.length === 3);
    await page.screenshot({ path: 'tmp/edit-subtitles-timeline.png' });
    await open();
    await start();
    await page.waitForFunction(() => fixtureContent.mediaLibrary.editTimelines[0].textClips.filter(c => c.subtitleSource).length === 2);
    assert.equal((await saved()).length, 3);
    await dialog.getByLabel('生成方式').selectOption('new');
    await start();
    await page.waitForFunction(() => fixtureContent.mediaLibrary.editTimelines[0].textClips.length === 5);
    await page.evaluate(() => { subtitleBlock = true; });
    await start();
    await dialog.getByRole('status').filter({ hasText: '35%' }).waitFor();
    await dialog.getByRole('button', { name: '取消识别' }).click();
    await dialog.getByRole('status').filter({ hasText: '已取消' }).waitFor();
    assert.equal((await saved()).length, 5);
    await start();
    await dialog.getByRole('status').filter({ hasText: '35%' }).waitFor();
    // Modify the timeline while native recognition is in flight, as a non-modal external edit would.
    await page.evaluate(() => {
      const modal = document.querySelector('.edit-subtitle-backdrop'); modal.style.pointerEvents = 'none';
    });
    await page.getByRole('button', { name: '创建时间线', exact: true }).click();
    await page.evaluate(() => finishSubtitles([{ start: 1, end: 2, text: '过期结果' }]));
    await dialog.getByRole('alert').filter({ hasText: '已变更' }).waitFor();
    assert.equal((await saved()).length, 5);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
