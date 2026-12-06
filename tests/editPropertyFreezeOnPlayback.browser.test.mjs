import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

async function propertyFreezeFixture() {
  return learningFixture(page => page.evaluate(() => {
    fixtureContent.mediaLibrary = {
      assets: [{ id: 'v', name: '测试视频', kind: 'video', source: '本地导入', prompt: '', localPath: 'https://fixture.test/reference.mp4', url: 'https://fixture.test/reference.mp4' }],
      videoFrameMetadata: { v: { path: 'https://fixture.test/reference.mp4', frameCount: 72, frameRate: 24 } },
      editTimelines: [{
        id: 't', name: '时间线 01', frameRate: 24,
        assetIds: ['c1'], clipSourceAssetIds: { c1: 'v' },
        videoClipPlacements: { c1: { start: 0, duration: 3, track: 0 } },
        textTrackCount: 1,
        textClips: [
          { id: 's1', track: 0, start: 0.5, duration: 2.4, text: '测试字幕', fontSize: 64, color: '#ffffff' },
        ],
      }],
      editActiveTimelineId: 't',
    };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => {
      if (command === 'prepare_edit_timeline_preview') return 'https://fixture.test/reference.mp4';
      return native(command, args);
    };
  }));
}

const activePanelTab = async page => {
  const active = page.locator('.edit-property-panel-types .active');
  return await active.count() ? await active.textContent() : null;
};
const waitForPlayheadPast = (page, seconds) => page.waitForFunction(target => {
  const ruler = document.querySelector('[aria-label="时间游标"]');
  return ruler && Number(ruler.getAttribute('aria-valuenow')) > target;
}, seconds);

test('播放经过文字片段时属性面板保持空状态，不随播放头切换', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await propertyFreezeFixture();
  try {
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: '剪辑', exact: true }).click();
    const panel = page.locator('.edit-properties');
    await panel.waitFor();
    assert.equal(await panel.getByRole('status').filter({ hasText: '请选择片段' }).count(), 1);
    assert.equal(await activePanelTab(page), null);

    await page.getByRole('button', { name: '播放预览', exact: true }).click();
    await page.getByRole('button', { name: '暂停预览', exact: true }).waitFor();
    // 播放头位于文字片段 s1 内部（0.5s - 2.9s）
    await waitForPlayheadPast(page, 1.0);

    assert.equal(await panel.locator('.edit-text-properties').count(), 0);
    assert.equal(await panel.getByRole('status').filter({ hasText: '请选择片段' }).count(), 1);
    assert.equal(await activePanelTab(page), null);

    // 暂停后仍保持空状态，不跳到播放头下的文字片段
    await page.getByRole('button', { name: '暂停预览', exact: true }).click();
    await page.getByRole('button', { name: '播放预览', exact: true }).waitFor();
    assert.equal(await panel.locator('.edit-text-properties').count(), 0);
    assert.equal(await panel.getByRole('status').filter({ hasText: '请选择片段' }).count(), 1);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('播放时已选中的视频属性面板保持不变', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await propertyFreezeFixture();
  try {
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: '剪辑', exact: true }).click();
    const panel = page.locator('.edit-properties');
    await panel.waitFor();
    await page.locator('[data-edit-clip-id="c1"]').click();
    assert.equal(await activePanelTab(page), '视频');
    assert.equal(await panel.locator('[aria-label="视频属性面板"]').count(), 1);

    await page.getByRole('button', { name: '播放预览', exact: true }).click();
    await page.getByRole('button', { name: '暂停预览', exact: true }).waitFor();
    await waitForPlayheadPast(page, 1.0);

    // 播放头位于文字片段内部，面板仍停留在手动选中的视频属性
    assert.equal(await activePanelTab(page), '视频');
    assert.equal(await panel.locator('.edit-text-properties').count(), 0);
    assert.equal(await panel.locator('[aria-label="视频属性面板"]').count(), 1);

    await page.getByRole('button', { name: '暂停预览', exact: true }).click();
    await page.getByRole('button', { name: '播放预览', exact: true }).waitFor();
    assert.equal(await activePanelTab(page), '视频');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
