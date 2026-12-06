import assert from 'node:assert/strict';
import test from 'node:test';
import { selectTimeline, timelineLabels, timelineValue } from './editTimelineSwitcher.helpers.mjs';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('chapter timelines follow selection, preserve legacy edits, remember positions and sync chapter changes', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    fixtureContent.creationCategory = '故事表达';
    fixtureContent.outline = Array.from({ length: 18 }, (_, i) => ({ id: `c${i + 1}`, title: `第 ${i + 1} 章 - 章节标题 ${i + 1}`, description: '章节大纲', script: '章节脚本' }));
    const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 90;
    canvas.getContext('2d').fillRect(0, 0, 160, 90);
    fixtureContent.mediaLibrary = {
      assets: [{ id: 'image', kind: 'image', name: '角色图', source: 'AI 图片生成', prompt: '', url: canvas.toDataURL(), originalPath: canvas.toDataURL() }],
      editTimelines: [{ id: 'legacy', name: '时间线 01', assetIds: ['old-clip'], clipSourceAssetIds: { 'old-clip': 'image' }, videoClipPlacements: { 'old-clip': { start: 2, duration: 5, track: 0 } } }],
    };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => {
      const result = await native(command, args);
      if (command === 'load_projects') return result.map(project => ({ ...project, creationCategory: '故事表达' }));
      if (command === 'read_image_attachment') return { dataUrl: canvas.toDataURL() };
      return result;
    };
  }), '主题设定');
  try {
    const workflow = page.getByRole('navigation', { name: '项目工作流' });
    await page.getByRole('navigation', { name: '创作阶段' }).getByRole('button', { name: '正文', exact: true }).click();
    await page.locator('.chapter-outline-list .creative-outline-node').nth(2).click();
    await workflow.getByRole('button', { name: '剪辑', exact: true }).click();
    const selector = page.getByLabel('切换章节时间线', { exact: true });
    await selector.waitFor();
    assert.equal(await timelineValue(page), 'chapter-timeline:c3');
    assert.equal((await timelineLabels(page)).length, 19);
    assert.equal(await page.getByRole('tablist', { name: '项目时间线' }).getByRole('tab').count(), 1);
    assert.equal(await page.getByRole('tab', { selected: true }).innerText(), '第 3 章 · 章节标题 3');
    await page.getByRole('button', { name: '设置第 3 章 · 章节标题 3', exact: true }).click();
    const menu = page.getByRole('menu', { name: '时间线选项', exact: true });
    assert.equal(await menu.getByRole('menuitem', { name: '重命名', exact: true }).isDisabled(), true);
    assert.equal(await menu.getByRole('menuitem', { name: '删除', exact: true }).isDisabled(), true);
    await page.locator('.edit-timeline-menu-backdrop').click({ position: { x: 5, y: 5 } });

    // Existing edits stay on their independent timeline, with all placement data intact.
    await selectTimeline(page, 'legacy');
    assert.equal(await page.locator('.edit-clip').count(), 1);
    const ruler = page.getByRole('slider', { name: '时间游标', exact: true });
    await ruler.focus();
    await ruler.press('ArrowRight');
    await ruler.press('ArrowRight');
    const remembered = Number(await ruler.getAttribute('aria-valuenow'));
    assert.ok(remembered > 0);
    await selectTimeline(page, 'chapter-timeline:c3');
    assert.equal(await page.locator('.edit-clip').count(), 0);
    await selectTimeline(page, 'legacy');
    await page.waitForFunction(time => Number(document.querySelector('[aria-label="时间游标"]').getAttribute('aria-valuenow')) === time, remembered);
    await page.getByRole('button', { name: '创建时间线', exact: true }).click();
    assert.equal(await page.getByRole('tab', { selected: true }).innerText(), '时间线 02');
    assert.equal((await timelineLabels(page)).length, 20);
    await selectTimeline(page, 'legacy');
    await workflow.getByRole('button', { name: '素材库', exact: true }).click();
    await workflow.getByRole('button', { name: '剪辑', exact: true }).click();
    await page.waitForFunction(time => Number(document.querySelector('[aria-label="时间游标"]').getAttribute('aria-valuenow')) === time, remembered);
    await page.screenshot({ path: 'tmp/chapter-timelines.png' });
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    const snapshot = await page.evaluate(() => structuredClone(fixtureContent.mediaLibrary));
    assert.equal(snapshot.editTimelines.length, 20);
    assert.deepEqual(snapshot.editTimelines.find(t => t.id === 'legacy').assetIds, ['old-clip']);
    assert.deepEqual(snapshot.editTimelines.find(t => t.id === 'legacy').videoClipPlacements['old-clip'], { start: 2, duration: 5, track: 0 });
    await page.locator('.project-card').first().dblclick();
    await workflow.getByRole('button', { name: '剪辑', exact: true }).click();
    assert.equal(await timelineValue(page), 'legacy');
    await page.waitForFunction(time => Number(document.querySelector('[aria-label="时间游标"]').getAttribute('aria-valuenow')) === time, remembered);

    // Chapter changes in the persisted project are reconciled on load, by ID.
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.evaluate(() => {
      const chapters = fixtureContent.outline;
      fixtureContent.outline = [{ ...chapters[2], title: '改名后的第三章' }, chapters[0], ...chapters.slice(3), { id: 'new', title: '新增章节', description: '' }];
      const chapterTimeline = fixtureContent.mediaLibrary.editTimelines.find(t => t.chapterId === 'c2');
      chapterTimeline.assetIds = ['retained'];
      chapterTimeline.clipSourceAssetIds = { retained: 'image' };
      chapterTimeline.videoClipPlacements = { retained: { start: 0, duration: 5, track: 0 } };
    });
    await page.locator('.project-card').first().dblclick();
    await workflow.getByRole('button', { name: '剪辑', exact: true }).click();
    const labels = await timelineLabels(page, '章节时间线');
    assert.equal(labels[0], '第 1 章 · 改名后的第三章');
    assert.equal(labels.at(-1), '第 18 章 · 新增章节');
    await selectTimeline(page, 'chapter-timeline:c2');
    assert.equal(await page.locator('.edit-clip').count(), 1);
    assert.equal((await timelineLabels(page, '独立时间线')).length, 3);
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    const removed = await page.evaluate(() => fixtureContent.mediaLibrary.editTimelines.find(t => t.id === 'chapter-timeline:c2'));
    assert.equal(removed.chapterId, undefined);
    assert.deepEqual(removed.assetIds, ['retained']);

    // Normal chapter editing synchronizes immediately, without reopening the project.
    await page.locator('.project-card').first().dblclick();
    await page.getByRole('navigation', { name: '创作阶段' }).getByRole('button', { name: '正文', exact: true }).click();
    const rows = page.locator('.chapter-outline-list .creative-outline-node');
    await rows.first().hover();
    await rows.first().getByRole('button', { name: '重命名 改名后的第三章', exact: true }).click();
    await page.locator('#outline-node-title').fill('实时修改章节标题');
    await page.locator('#outline-node-title').press('Enter');
    await workflow.getByRole('button', { name: '剪辑', exact: true }).click();
    assert.equal((await timelineLabels(page, '章节时间线'))[0], '第 1 章 · 实时修改章节标题');
    await selectTimeline(page, 'chapter-timeline:c3');
    await page.screenshot({ path: 'tmp/chapter-timelines.png' });
    await workflow.getByRole('button', { name: '剧本', exact: true }).click();
    await page.getByRole('button', { name: '新建章节节点', exact: true }).click();
    await page.locator('#outline-node-title').fill('实时新增章节');
    await page.locator('#outline-node-title').press('Enter');
    await workflow.getByRole('button', { name: '剪辑', exact: true }).click();
    assert.equal((await timelineLabels(page, '章节时间线')).length, 19);
    assert.equal((await timelineLabels(page, '章节时间线')).at(-1), '第 19 章 · 实时新增章节');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
