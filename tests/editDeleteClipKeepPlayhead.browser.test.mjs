import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

async function deleteFixture() {
  return learningFixture(page => page.evaluate(() => {
    fixtureContent.mediaLibrary = {
      assets: [
        { id: 'v', name: '测试视频', kind: 'video', source: '本地导入', prompt: '', localPath: 'https://fixture.test/reference.mp4', url: 'https://fixture.test/reference.mp4' },
        { id: 'a', name: '测试音频', kind: 'audio', source: '本地导入', prompt: '', localPath: 'https://fixture.test/audio.wav', url: 'https://fixture.test/audio.wav' },
      ],
      videoFrameMetadata: { v: { path: 'https://fixture.test/reference.mp4', frameCount: 72, frameRate: 24 } },
      editTimelines: [{
        id: 't', name: '时间线 01', frameRate: 24,
        assetIds: ['cv1', 'cv2'], clipSourceAssetIds: { cv1: 'v', cv2: 'v', ca1: 'a' },
        videoClipPlacements: { cv1: { start: 0, duration: 3, track: 0 }, cv2: { start: 3, duration: 3, track: 0 } },
        audioAssetIds: ['ca1'], audioTrackCount: 1,
        audioClipPlacements: { ca1: { start: 4, duration: 2, track: 0 } },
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

const playheadTime = page => page.evaluate(() => Number(document.querySelector('[aria-label="时间游标"]').getAttribute('aria-valuenow')));
const setPlayhead = async (page, time) => {
  await page.getByRole('slider', { name: '时间游标', exact: true }).focus();
  await page.evaluate(target => {
    const ruler = document.querySelector('[aria-label="时间游标"]');
    ruler.focus();
  }, time);
  // 用方向键定位到目标帧附近
  let current = await playheadTime(page);
  const key = time > current ? 'ArrowRight' : 'ArrowLeft';
  while (Math.abs(current - time) > 1 / 24 / 2) {
    await page.keyboard.press(key);
    const next = await playheadTime(page);
    if (next === current) break;
    current = next;
  }
  return current;
};

test('删除音频片段后播放头保持在原时间', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await deleteFixture();
  try {
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: '剪辑', exact: true }).click();
    await page.locator('.edit-audio-clip').first().waitFor();
    const before = await setPlayhead(page, 5);
    assert.ok(before > 4.8 && before < 5.2, `播放头应定位到 5 秒附近，实际 ${before}`);

    // 播放头压在片段上会拦截真实点击，直接派发 click 来完成选中。
    await page.locator('[data-edit-clip-id="ca1"]').evaluate(el => el.click());
    await page.locator('[data-edit-clip-id="ca1"]').evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })));
    await page.waitForFunction(() => document.querySelectorAll('[data-edit-clip-id="ca1"]').length === 0);

    const after = await playheadTime(page);
    assert.equal(after, before, '删音频片段后播放头不应移动');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('删除当前预览视频片段后播放头仍保持在原时间', { timeout: 90000 }, async () => {
  const { browser, page, errors } = await deleteFixture();
  try {
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: '剪辑', exact: true }).click();
    await page.locator('.edit-clip').first().waitFor();
    const before = await setPlayhead(page, 4);
    assert.ok(before > 3.8 && before < 4.2, `播放头应定位到 4 秒附近，实际 ${before}`);

    // 当前预览片段为 cv1（0-3s），播放头在 4s 处；删除 cv1 后播放头应保持 4s。
    await page.locator('[data-edit-clip-id="cv1"]').click();
    await page.keyboard.press('Delete');
    await page.waitForFunction(() => document.querySelectorAll('[data-edit-clip-id="cv1"]').length === 0);

    const after = await playheadTime(page);
    assert.equal(after, before, '删视频片段后播放头不应移动');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
