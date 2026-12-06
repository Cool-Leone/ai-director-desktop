import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('landscape player content stays on its side of the property splitter when space is limited', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(async page => {
    await page.addStyleTag({ content: ['editWorkspaceLayout', 'editAssetChapters', 'editTimelineSwitcher', 'editSubtitles', 'editCover'].map(name => fs.readFileSync(`src/${name}.css`, 'utf8')).join('\n') });
    await page.evaluate(() => {
      fixtureContent.creationCategory = '故事表达';
      fixtureContent.outline = [{ id: 'chapter', title: '测试章节', description: '' }];
      fixtureContent.mediaLibrary = {
        assets: [{ id: 'v', name: '测试视频', kind: 'video', source: '本地导入', prompt: '', localPath: 'https://fixture.test/reference.mp4', url: 'https://fixture.test/reference.mp4' }],
        editTimelines: [{ id: 't', chapterId: 'chapter', name: '时间线 01 · 很长的章节名称', frameRate: 24, canvasRatio: '16:9', assetIds: ['v'] }],
        editActiveTimelineId: 't',
      };
      const native = fixtureInvoke;
      window.fixtureInvoke = async (command, args) => {
        if (command === 'prepare_edit_timeline_preview') return 'https://fixture.test/reference.mp4';
        const result = await native(command, args);
        return command === 'load_projects' ? result.map(project => ({ ...project, creationCategory: '故事表达' })) : result;
      };
    });
  }, '主题设定');
  try {
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: '剪辑', exact: true }).click();
    const checkBounds = async () => {
      await assert.doesNotReject(() => page.waitForFunction(() => {
        const player = document.querySelector('.edit-player');
        const bounds = player.getBoundingClientRect();
        const splitter = document.querySelector('.edit-property-splitter').getBoundingClientRect();
        return bounds.right <= splitter.left + 1
          && Boolean(document.elementFromPoint(splitter.x + splitter.width / 2, splitter.y + splitter.height / 2)?.closest('.edit-property-splitter'))
          && [...player.querySelectorAll('.edit-preview-panel, .edit-player-heading, .edit-player-heading-main, .edit-layout-toggle, .edit-player-heading-actions, .edit-player-heading-action, .edit-player-controls, .edit-player-controls > *, .edit-player-controls button, .edit-canvas-ratio')].every(element => {
          const rect = element.getBoundingClientRect();
          return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1 && element.scrollWidth <= element.clientWidth + 1;
        });
      }, null, { timeout: 5000 }), 'player viewport and tools must fit inside the player');
    };
    for (const width of [1280, 1440, 1600]) {
      await page.setViewportSize({ width, height: 800 });
      await checkBounds();
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await checkBounds();
    const separator = page.getByRole('separator', { name: '调整属性面板宽度', exact: true });
    await separator.press('ArrowRight');
    await checkBounds();
    await separator.press('ArrowLeft');
    await checkBounds();
    // Scaling the preview must not paint across the panel boundary.
    await page.locator('.edit-preview-panel').hover();
    await page.mouse.wheel(0, -300);
    await checkBounds();
    await page.getByRole('button', { name: '收起 AI 助手', exact: true }).click();
    await checkBounds();
    await page.getByRole('button', { name: '展开 AI 助手', exact: true }).click();
    await checkBounds();
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await checkBounds();
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
