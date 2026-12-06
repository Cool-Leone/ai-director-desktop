import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('editor layout rearranges the mounted panels, preserves edits and playback, resizes and remembers the preference', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    fixtureContent.creationCategory = '故事表达';
    fixtureContent.outline = [{ id: 'chapter', title: '雪路上睁眼', description: '' }];
    fixtureContent.mediaLibrary = {
      assets: [{ id: 'v', name: '测试视频', kind: 'video', source: '本地导入', prompt: '', localPath: 'https://fixture.test/reference.mp4', url: 'https://fixture.test/reference.mp4' }],
      assetChapterAssignments: { v: { chapterIds: ['chapter'], isPublic: false } },
      videoFrameMetadata: { v: { path: 'https://fixture.test/reference.mp4', frameCount: 72, frameRate: 24 } },
      editTimelines: [{ id: 't', chapterId: 'chapter', name: '时间线 01', frameRate: 24, canvasRatio: '9:16', assetIds: ['v'] }], editActiveTimelineId: 't',
    };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => {
      if (command === 'prepare_edit_timeline_preview') return 'https://fixture.test/reference.mp4';
      const result = await native(command, args);
      return command === 'load_projects' ? result.map(project => ({ ...project, creationCategory: '故事表达' })) : result;
    };
  }), '主题设定');
  try {
    await page.addStyleTag({ content: ['editWorkspaceLayout', 'editAssetChapters', 'editTimelineSwitcher', 'editSubtitles', 'editCover'].map(name => fs.readFileSync(`src/${name}.css`, 'utf8')).join('\n') });
    const workflow = page.getByRole('navigation', { name: '项目工作流' });
    await workflow.getByRole('button', { name: '剪辑', exact: true }).click();
    await page.getByRole('button', { name: '收起 AI 助手', exact: true }).click();
    const workspace = page.getByRole('region', { name: '剪辑工作区', exact: true });
    const landscape = () => page.getByRole('button', { name: '横版布局', exact: true });
    const portrait = () => page.getByRole('button', { name: '竖版布局', exact: true });
    const geometry = () => workspace.evaluate(element => {
      const bounds = selector => { const rect = element.querySelector(selector).getBoundingClientRect(); return { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }; };
      return { bin: bounds('.edit-media-bin'), properties: bounds('.edit-properties'), player: bounds('.edit-player'), timeline: bounds('.edit-timeline-area'), workspace: { right: element.getBoundingClientRect().right, bottom: element.getBoundingClientRect().bottom }, overflow: element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight };
    });
    assert.equal(await workspace.getAttribute('data-layout'), 'landscape');
    let rects = await geometry();
    assert.ok(rects.bin.right <= rects.player.x && rects.player.right <= rects.properties.x);
    assert.ok(rects.timeline.y >= rects.player.bottom);
    const assetColumns = page.getByRole('slider', { name: '每行素材数量', exact: true });
    const assetGrid = page.locator('.edit-media-bin .edit-bin-grid');
    for (const [key, columns] of [['Home', '1'], ['ArrowRight', '2'], ['End', '3']]) {
      await assetColumns.focus();
      await assetColumns.press(key);
      assert.equal(await assetGrid.getAttribute('data-columns'), columns);
      assert.equal(await page.locator('.edit-bin-zoom output').textContent(), `${columns}列`);
      assert.equal(await page.evaluate(() => localStorage.getItem('ai-director-edit-asset-columns')), columns);
    }
    await assetColumns.press('Home');
    await assetColumns.press('End');
    await page.locator('.edit-clip[data-edit-clip-id="v"]').click();
    await page.getByLabel('素材水平位置（项目像素）', { exact: true }).fill('45');
    await page.getByLabel('素材水平位置（项目像素）', { exact: true }).press('Enter');
    await page.getByLabel('搜索剪辑素材', { exact: true }).fill('测试');
    const ruler = page.getByRole('slider', { name: '时间游标', exact: true });
    await ruler.focus();
    await ruler.press('ArrowRight');
    const time = await ruler.getAttribute('aria-valuenow');
    const zoom = await page.getByLabel('时间线缩放比例', { exact: true }).inputValue();
    await page.evaluate(() => {
      window.layoutNodes = ['.edit-media-bin', '.edit-properties', '.edit-player', '.edit-timeline-area', '.edit-preview-media.visible video'].map(selector => document.querySelector(selector));
      window.layoutSavedData = JSON.stringify(fixtureContent.mediaLibrary);
    });
    await landscape().click();
    await portrait().waitFor();
    assert.equal(await ruler.getAttribute('aria-valuenow'), time);
    assert.equal(await page.getByLabel('时间线缩放比例', { exact: true }).inputValue(), zoom);
    assert.equal(await page.getByLabel('搜索剪辑素材', { exact: true }).inputValue(), '测试');
    assert.equal(await page.getByLabel('素材水平位置（项目像素）', { exact: true }).inputValue(), '45');
    assert.ok(await page.evaluate(() => layoutSavedData === JSON.stringify(fixtureContent.mediaLibrary)));
    assert.ok(await page.evaluate(() => ['.edit-media-bin', '.edit-properties', '.edit-player', '.edit-timeline-area', '.edit-preview-media.visible video'].every((selector, i) => layoutNodes[i] === document.querySelector(selector))));

    const checkPortrait = async () => {
      await page.waitForTimeout(100);
      const r = await geometry();
      assert.ok(r.bin.right <= r.properties.x && r.properties.right <= r.player.x, JSON.stringify(r));
      assert.ok(Math.abs(r.bin.y - r.properties.y) < 2 && Math.abs(r.bin.y - r.player.y) < 2);
      assert.ok(r.timeline.y >= r.bin.bottom && r.timeline.right <= r.player.x);
      assert.ok(Math.abs(r.player.bottom - r.timeline.bottom) < 2);
      assert.ok(r.player.bottom <= r.workspace.bottom + 1 && r.player.right <= r.workspace.right + 1 && !r.overflow, JSON.stringify(r));
      const tools = await page.locator('.edit-player').evaluate(player => {
        const box = element => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, centerX: r.left + r.width / 2, centerY: r.top + r.height / 2 }; };
        const header = player.querySelector('.edit-player-heading');
        const controls = player.querySelector('.edit-player-controls');
        return { header: box(header), title: box(header.querySelector('.edit-player-heading-main > span')), toggle: box(header.querySelector('.edit-layout-toggle')), actions: box(header.querySelector('.edit-player-heading-actions')), controls: box(controls), time: box(controls.firstElementChild), play: box(controls.querySelector(':scope > button')), settings: box(controls.lastElementChild), overflow: header.scrollWidth > header.clientWidth || controls.scrollWidth > controls.clientWidth };
      });
      assert.ok(Math.abs(tools.play.centerX - (r.player.x + r.player.width / 2)) < 1, JSON.stringify(tools));
      assert.ok(tools.toggle.left >= tools.title.right && tools.toggle.left - tools.title.right <= 8);
      assert.ok(Math.abs(tools.toggle.centerY - tools.actions.centerY) < 1 && tools.header.height === 32);
      assert.ok(Math.abs(tools.play.centerY - tools.settings.centerY) < 1 && tools.controls.height === 32);
      assert.ok(tools.time.right <= tools.play.left && tools.play.right <= tools.settings.left && !tools.overflow, JSON.stringify(tools));
      const automatic = await page.evaluate(() => localStorage.getItem('ai-director-edit-portrait-preview-ratio') === null);
      if (automatic) {
        const workspace = page.getByRole('region', { name: '剪辑工作区', exact: true });
        const size = await workspace.boundingBox();
        const max = Math.max(180, Math.min(size.width * .6, size.width - 366));
        const expected = Math.round(Math.max(Math.min(220, max), Math.min(max, (size.height - 64) * 9 / 16 + 16)));
        assert.ok(Math.abs(r.player.width - expected) <= 1, JSON.stringify({ actual: r.player.width, expected }));
      }
    };
    await checkPortrait();
    const previewHandle = page.getByRole('separator', { name: '调整竖版预览宽度', exact: true });
    let before = (await geometry()).player.width;
    await previewHandle.press('ArrowLeft');
    assert.ok((await geometry()).player.width > before);
    const handle = await previewHandle.boundingBox();
    await page.mouse.move(handle.x + 3, handle.y + 100);
    await page.mouse.down();
    await page.mouse.move(handle.x - 45, handle.y + 100, { steps: 5 });
    await page.mouse.up();
    assert.ok((await geometry()).player.width > before + 40);
    await previewHandle.dblclick();
    assert.equal(await page.evaluate(() => localStorage.getItem('ai-director-edit-portrait-preview-ratio')), null);
    before = (await geometry()).properties.width;
    await page.getByRole('separator', { name: '调整属性面板宽度', exact: true }).press('ArrowLeft');
    assert.ok((await geometry()).properties.width > before);
    before = (await geometry()).timeline.y;
    await page.getByRole('separator', { name: '调整素材区和时间线高度', exact: true }).press('ArrowUp');
    assert.ok((await geometry()).timeline.y < before);
    for (const [width, height] of [[1920, 1080], [1920, 800], [1280, 800], [920, 640]]) {
      await page.setViewportSize({ width, height });
      await checkPortrait();
      await page.screenshot({ path: `tmp/edit-layout-portrait-${width}.png` });
    }
    await page.getByRole('button', { name: '展开 AI 助手', exact: true }).click();
    await checkPortrait();
    await page.screenshot({ path: 'tmp/edit-layout-portrait-920-ai.png' });
    // The layout preset changes neither the actual canvas ratio nor its control.
    await page.getByLabel('画布比例', { exact: true }).selectOption('16:9');
    await checkPortrait();
    assert.equal(await page.getByLabel('画布比例', { exact: true }).inputValue(), '16:9');
    await page.getByLabel('画布比例', { exact: true }).selectOption('9:16');
    await portrait().click();
    await landscape().waitFor();
    assert.equal(await page.getByRole('separator', { name: '调整竖版预览宽度', exact: true }).count(), 0);
    await page.getByRole('button', { name: '收起 AI 助手', exact: true }).click();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole('button', { name: '播放预览', exact: true }).click();
    await page.getByRole('button', { name: '暂停预览', exact: true }).waitFor();
    await page.waitForFunction(() => Number(document.querySelector('[aria-label="时间游标"]').getAttribute('aria-valuenow')) > .3);
    const playingTime = Number(await ruler.getAttribute('aria-valuenow'));
    await landscape().click();
    assert.equal(await page.getByRole('button', { name: '暂停预览', exact: true }).count(), 1);
    assert.ok(Number(await ruler.getAttribute('aria-valuenow')) >= playingTime - 1 / 24);
    await page.getByRole('button', { name: '暂停预览', exact: true }).click();
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await page.screenshot({ path: 'tmp/edit-layout-portrait-light.png' });
    await workflow.getByRole('button', { name: '素材库', exact: true }).click();
    await workflow.getByRole('button', { name: '剪辑', exact: true }).click();
    await portrait().waitFor();
    await previewHandle.press('ArrowLeft');
    const savedRatio = await page.evaluate(() => localStorage.getItem('ai-director-edit-portrait-preview-ratio'));
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.locator('.project-card').first().dblclick();
    await workflow.getByRole('button', { name: '剪辑', exact: true }).click();
    await portrait().waitFor();
    assert.equal(await workspace.getAttribute('data-layout'), 'portrait');
    assert.equal(await page.evaluate(() => localStorage.getItem('ai-director-edit-layout')), 'portrait');
    assert.equal(await page.evaluate(() => localStorage.getItem('ai-director-edit-portrait-preview-ratio')), savedRatio);
    await checkPortrait();
    await previewHandle.press('Home');
    assert.equal(await page.evaluate(() => localStorage.getItem('ai-director-edit-portrait-preview-ratio')), null);
    await checkPortrait();
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
