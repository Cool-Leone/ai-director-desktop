import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

async function playbackFixture() {
  return learningFixture(page => page.evaluate(() => {
    fixtureContent.mediaLibrary = {
      assets: [{ id: 'v', name: '测试视频', kind: 'video', source: '本地导入', prompt: '', localPath: 'https://fixture.test/reference.mp4', url: 'https://fixture.test/reference.mp4' }],
      videoFrameMetadata: { v: { path: 'https://fixture.test/reference.mp4', frameCount: 72, frameRate: 24 } },
      editTimelines: [{ id: 't', name: '时间线 01', frameRate: 24, assetIds: ['v'] }], editActiveTimelineId: 't',
    };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => {
      if (command === 'prepare_edit_timeline_preview') {
        fixtureCalls.push({ command, args: structuredClone(args) });
        return new Promise(resolve => { window.finishPreview = () => resolve('https://fixture.test/reference.mp4'); });
      }
      return native(command, args);
    };
  }));
}

test('Space starts live playback while preview renders and uses the cache on the next play', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await playbackFixture();
  try {
    const workflow = page.getByRole('navigation', { name: '项目工作流' });
    await workflow.getByRole('button', { name: '剪辑', exact: true }).click();
    const controls = page.locator('.edit-player-controls');
    const play = () => controls.getByRole('button', { name: '播放预览', exact: true });
    const pause = () => controls.getByRole('button', { name: '暂停预览', exact: true });
    assert.equal(await play().getAttribute('title'), '播放（空格）');
    assert.equal(await play().getAttribute('aria-keyshortcuts'), 'Space');
    await page.waitForFunction(() => typeof finishPreview === 'function');
    // The workflow tab keeps focus immediately after entering the editor.
    await page.keyboard.down('Space');
    await pause().waitFor();
    await page.keyboard.down('Space');
    await page.keyboard.up('Space');
    await page.waitForFunction(() => [...document.querySelectorAll('.edit-preview-canvas video')].some(video => !video.paused));
    assert.equal(await pause().count(), 1);
    assert.equal(await page.locator('.edit-rendered-preview').count(), 0);
    await page.evaluate(() => finishPreview());
    await page.waitForTimeout(150);
    assert.equal(await pause().count(), 1);
    assert.equal(await page.locator('.edit-rendered-preview').count(), 0);
    await page.keyboard.press('Space');
    await play().waitFor();
    assert.equal(await play().count(), 1);

    // Start from a nonzero playhead, then pause with the focused play button.
    const ruler = page.getByRole('slider', { name: '时间游标', exact: true });
    await ruler.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    const start = Number(await ruler.getAttribute('aria-valuenow'));
    assert.ok(start > 0);
    await play().focus();
    await page.keyboard.press('Space');
    await pause().waitFor();
    await page.waitForFunction(start => {
      const video = document.querySelector('.edit-rendered-preview');
      return video && !video.paused && video.currentTime > start;
    }, start);
    await page.keyboard.press('Space');
    await play().waitFor();
    const paused = Number(await ruler.getAttribute('aria-valuenow'));
    assert.ok(paused >= start);
    // Mouse and keyboard continue to use the same state and current position.
    await play().click();
    await pause().waitFor();
    await page.waitForFunction(time => document.querySelector('.edit-rendered-preview')?.currentTime >= time, paused);
    await page.keyboard.press('Space');
    await play().waitFor();
    assert.equal(await play().getAttribute('title'), '播放（空格）');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('Space remains normal text input and does not control playback in dialogs, menus or other workflow pages', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await playbackFixture();
  try {
    const workflow = page.getByRole('navigation', { name: '项目工作流' });
    await workflow.getByRole('button', { name: '剪辑', exact: true }).click();
    const workspace = page.getByRole('region', { name: '剪辑工作区', exact: true });
    const play = page.getByRole('button', { name: '播放预览', exact: true });
    const search = page.getByLabel('搜索剪辑素材', { exact: true });
    await search.fill('搜索');
    await search.press('Space');
    assert.equal(await search.inputValue(), '搜索 ');
    await search.fill('');
    const chat = page.locator('.ai-input-wrap textarea');
    await chat.fill('你好');
    await chat.press('Space');
    assert.equal(await chat.inputValue(), '你好 ');
    assert.equal(await play.count(), 1);
    const timelineTab = page.getByRole('tab', { name: '时间线 01', exact: true });
    await timelineTab.dblclick();
    const name = page.getByLabel('时间线名称', { exact: true });
    await name.fill('新时间线');
    await name.press('Space');
    assert.equal(await name.inputValue(), '新时间线 ');
    await name.press('Escape');

    // Input method composition and modifier combinations do not invoke playback.
    await workspace.focus();
    await workspace.dispatchEvent('keydown', { code: 'Space', key: ' ', isComposing: true, bubbles: true });
    for (const modifier of ['Control', 'Alt', 'Meta', 'Shift']) await page.keyboard.press(`${modifier}+Space`);
    assert.equal(await play.count(), 1);
    await page.getByRole('button', { name: '设置时间线 01', exact: true }).click();
    await workspace.focus();
    await page.keyboard.press('Space');
    assert.equal(await play.count(), 1);
    await page.locator('.edit-timeline-menu-backdrop').click({ position: { x: 5, y: 5 } });
    await page.getByRole('button', { name: '导出视频', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '导出视频', exact: true });
    await dialog.waitFor();
    await workspace.focus();
    await page.keyboard.press('Space');
    assert.equal(await play.count(), 1);
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await workflow.getByRole('button', { name: '素材库', exact: true }).click();
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Space');
    assert.equal(await page.locator('.edit-rendered-preview').count(), 0);
    await workflow.getByRole('button', { name: '剪辑', exact: true }).click();
    assert.equal(await play.count(), 1);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('Space does nothing when the timeline is empty', { timeout: 60000 }, async () => {
  const { browser, page, errors } = await learningFixture();
  try {
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: '剪辑', exact: true }).click();
    const play = page.getByRole('button', { name: '播放预览', exact: true });
    assert.equal(await play.isDisabled(), true);
    await page.keyboard.press('Space');
    await page.getByRole('region', { name: '剪辑工作区', exact: true }).focus();
    await page.keyboard.press('Space');
    assert.equal(await play.isDisabled(), true);
    assert.equal(await page.getByRole('button', { name: '取消等待预览', exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => fixtureCalls.filter(call => call.command === 'prepare_edit_timeline_preview').length), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
