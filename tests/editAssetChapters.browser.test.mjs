import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { selectTimeline, timelineValue } from './editTimelineSwitcher.helpers.mjs';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('visual versions inherit the same chapter and enter public only after explicit assignment', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    fixtureContent.creationCategory = '故事表达';
    fixtureContent.outline = [{ id: 'c1', title: '雪路上睁眼', description: '' }, { id: 'c2', title: '血引开卷', description: '' }];
    const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 90;
    const assets = ['road1', 'road2', 'other1', 'other2', 'shared'].map((id, i) => {
      const ctx = canvas.getContext('2d'); ctx.fillStyle = `rgb(${30 + i * 30},90,120)`; ctx.fillRect(0, 0, 160, 90);
      return { id, name: id, kind: 'image', source: 'AI 图片生成', prompt: '', url: canvas.toDataURL(), originalPath: canvas.toDataURL() };
    });
    fixtureContent.mediaLibrary = {
      assets,
      visualAssets: [
        { id: 'road', name: '流放官道', category: 'scene', description: '', imageAssetId: 'road2', imageVersionIds: ['road1', 'road2'] },
        { id: 'other', name: '无章节场景', category: 'scene', description: '', imageAssetId: 'other2', imageVersionIds: ['other1', 'other2'] },
      ],
      assetChapterAssignments: { shared: { chapterIds: [], isPublic: true } },
      storyboards: { c1: { shots: [{ id: 's1', prompt: '', referenceAssetIds: ['road1'] }] } },
      editTimelines: [{ id: 't1', name: '第一章', chapterId: 'c1', assetIds: [] }], editActiveTimelineId: 't1',
    };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => { const result = await native(command, args); return command === 'load_projects' ? result.map(project => ({ ...project, creationCategory: '故事表达' })) : result; };
  }), '主题设定');
  try {
    await page.addStyleTag({ content: fs.readFileSync('src/editAssetChapters.css', 'utf8') + fs.readFileSync('src/editTimelineSwitcher.css', 'utf8') });
    const edit = () => page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: '剪辑', exact: true }).click();
    await edit();
    const sidebar = page.getByRole('navigation', { name: '素材目录', exact: true });
    const cards = page.locator('.edit-bin-card');
    const names = () => cards.locator(':scope > strong').allTextContents();
    const selectNode = id => sidebar.locator(`[data-edit-asset-node="${id}"]`).click();
    await selectNode('chapter:c1');
    assert.deepEqual((await names()).sort(), ['shared', '流放官道', '流放官道 · 版本 2'].sort());
    await cards.filter({ hasText: '版本 2' }).click();
    await page.getByRole('region', { name: '已选素材章节' }).getByText('第 1 章 · 雪路上睁眼', { exact: true }).waitFor();
    await selectNode('library:public');
    assert.deepEqual(await names(), ['shared']);
    await selectNode('library:unassigned');
    assert.deepEqual((await names()).sort(), ['无章节场景', '无章节场景 · 版本 2'].sort());
    await selectNode('chapter:c1');
    await cards.filter({ hasText: '版本 2' }).click();
    await page.getByRole('button', { name: '管理章节归属', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '素材章节归属', exact: true });
    assert.equal(await dialog.getByLabel('设为公共素材').isChecked(), false);
    assert.equal(await dialog.getByLabel('第 1 章 · 雪路上睁眼', { exact: true }).isChecked(), true);
    await dialog.getByLabel('设为公共素材').check();
    await dialog.getByRole('button', { name: '保存', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    await selectNode('library:public');
    assert.deepEqual((await names()).sort(), ['shared', '流放官道 · 版本 2'].sort());
    await cards.filter({ hasText: '版本 2' }).click();
    await page.getByRole('button', { name: '管理章节归属', exact: true }).click();
    await dialog.getByRole('button', { name: '恢复自动归属', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(await names(), ['shared']);
    await selectNode('chapter:c1');
    await page.screenshot({ path: 'tmp/edit-asset-version-chapters.png' });
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.locator('.project-card').first().dblclick();
    await edit();
    assert.deepEqual((await names()).sort(), ['shared', '流放官道', '流放官道 · 版本 2'].sort());
    assert.deepEqual(await page.evaluate(() => fixtureContent.mediaLibrary.visualAssets[0].imageVersionIds), ['road1', 'road2']);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('chapter sidebar independently filters assets, supports assignments, cross-chapter editing and persistence', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 90;
    canvas.getContext('2d').fillRect(0, 0, 160, 90);
    const image = (id, extra = {}) => ({ id, name: id, kind: 'image', source: 'AI 图片生成', prompt: '', url: canvas.toDataURL(), originalPath: canvas.toDataURL(), ...extra });
    fixtureContent.creationCategory = '故事表达';
    fixtureContent.outline = Array.from({ length: 18 }, (_, i) => ({ id: `c${i + 1}`, title: i === 0 ? '雪路上睁眼' : i === 1 ? '血引开卷' : `长章节标题用于检查省略和滚动 ${i + 1}`, description: '' }));
    // Distinct URLs avoid accidental aliasing of different assets.
    const assets = [image('本章视频', { kind: 'video', localPath: 'https://fixture.test/reference.mp4', url: 'https://fixture.test/reference.mp4', originalPath: 'https://fixture.test/reference.mp4' }),
      image('第二章图片', { chapterIds: ['c2'] }), image('公共角色'), image('第1章-无归属'), image('第二章编辑结果', { source: '图片编辑', sourceAssetId: '第二章图片' }),
      image('两章共用参考'), image('第一章截图', { source: '剪辑截图', screenshotSource: { timelineId: 't1' } })];
    assets.forEach((asset, i) => { if (asset.kind === 'image') { const ctx = canvas.getContext('2d'); ctx.fillStyle = `rgb(${30 + i * 20},90,120)`; ctx.fillRect(0, 0, 160, 90); asset.url = asset.originalPath = canvas.toDataURL(); } });
    fixtureContent.mediaLibrary = { assets, visualAssets: [{ id: 'public-visual', name: '公共角色', category: 'character', description: '', imageAssetId: '公共角色' }],
      assetChapterAssignments: { '公共角色': { chapterIds: [], isPublic: true } },
      storyboards: { c1: { shots: [{ id: 's1', prompt: '', videoAssetIds: ['本章视频'], referenceAssetIds: ['两章共用参考'] }] }, c2: { shots: [{ id: 's2', prompt: '', referenceAssetIds: ['两章共用参考'] }] } },
      editTimelines: [{ id: 't1', name: '第一章', chapterId: 'c1', assetIds: [] }, { id: 't2', name: '第二章', chapterId: 'c2', assetIds: [] }, { id: 'custom', name: '预告片', assetIds: [] }], editActiveTimelineId: 't1' };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => { const result = await native(command, args); if (command === 'load_projects') return result.map(project => ({ ...project, creationCategory: '故事表达' })); return result; };
  }), '主题设定');
  try {
    await page.addStyleTag({ content: fs.readFileSync('src/editAssetChapters.css', 'utf8') + fs.readFileSync('src/editTimelineSwitcher.css', 'utf8') });
    const workflow = page.getByRole('navigation', { name: '项目工作流' });
    await workflow.getByRole('button', { name: '剪辑', exact: true }).click();
    const sidebar = page.getByRole('navigation', { name: '素材目录', exact: true });
    const cards = page.locator('.edit-bin-card');
    const names = () => cards.locator(':scope > strong').allTextContents();
    const selectNode = id => sidebar.locator(`[data-edit-asset-node="${id}"]`).click();
    const timeline = page.getByLabel('切换章节时间线', { exact: true });
    await sidebar.waitFor();
    assert.equal(await cards.count(), 7);
    await selectNode('chapter:c1');
    assert.deepEqual((await names()).sort(), ['两章共用参考', '公共角色', '本章视频', '第一章截图'].sort());
    assert.equal(await timelineValue(page), 't1');
    await selectTimeline(page, 't2');
    assert.deepEqual((await names()).sort(), ['两章共用参考', '公共角色', '本章视频', '第一章截图'].sort());
    assert.match(await sidebar.locator('[aria-current="true"]').first().innerText(), /第 1 章/);
    // 公共素材恒共享到各章，目录栏不再提供“包含公共素材”开关。
    assert.equal(await sidebar.getByLabel('包含公共素材').count(), 0);
    assert.equal(await cards.count(), 4);
    await selectNode('chapter:c2');
    assert.deepEqual((await names()).sort(), ['两章共用参考', '公共角色', '第二章图片', '第二章编辑结果'].sort());
    await page.getByLabel('搜索剪辑素材').fill('第二章图片');
    assert.deepEqual(await names(), ['第二章图片']);
    await page.getByLabel('搜索剪辑素材').fill('');
    assert.equal(await sidebar.locator('[data-edit-asset-node="library:edit"]').count(), 0);
    await sidebar.locator('[data-edit-asset-group="library"]').click();
    await selectNode('library:unassigned');
    assert.deepEqual(await names(), ['第1章-无归属']);
    await cards.first().click();
    await page.getByRole('button', { name: '管理章节归属', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '素材章节归属', exact: true });
    await dialog.getByLabel('第 1 章 · 雪路上睁眼', { exact: true }).check();
    await dialog.getByLabel('第 2 章 · 血引开卷', { exact: true }).check();
    await dialog.getByRole('button', { name: '保存', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await cards.count(), 0);
    assert.equal(await timelineValue(page), 't2');
    await selectNode('chapter:c1');
    assert.ok((await names()).includes('第1章-无归属'));

    // A source from chapter 1 can still be dragged onto the active chapter 2 timeline.
    const dragData = await page.evaluateHandle(() => new DataTransfer());
    await cards.filter({ hasText: '第一章截图' }).dispatchEvent('dragstart', { dataTransfer: dragData });
    assert.equal(await dragData.evaluate(data => data.getData('application/x-ai-director-edit-media')), '第一章截图');
    const aiAssetPayload = JSON.parse(await dragData.evaluate(data => data.getData('application/x-ai-director-assets')));
    assert.equal(aiAssetPayload.length, 1);
    assert.equal(aiAssetPayload[0].id, aiAssetPayload[0].name);
    const transfer = await page.evaluateHandle(() => { const data = new DataTransfer(); data.setData('application/x-ai-director-edit-media', '第一章截图'); return data; });
    await page.locator('.edit-video-track').first().dispatchEvent('drop', { dataTransfer: transfer });
    await page.waitForFunction(() => fixtureContent.mediaLibrary.editTimelines.find(t => t.id === 't2').assetIds.length === 1);
    assert.equal(await timelineValue(page), 't2');
    assert.match(await sidebar.locator('[aria-current="true"]').first().innerText(), /第 1 章/);

    const navBounds = await sidebar.boundingBox();
    const gridBounds = await page.locator('.edit-bin-grid').boundingBox();
    const trackBounds = await page.locator('.edit-timeline-area').boundingBox();
    assert.ok(navBounds.x + navBounds.width <= gridBounds.x);
    assert.ok(trackBounds.x <= navBounds.x && trackBounds.width > gridBounds.width);
    const splitter = page.getByRole('separator', { name: '调整素材目录栏宽度' });
    await splitter.focus(); await splitter.press('ArrowRight');
    assert.equal(await splitter.getAttribute('aria-valuenow'), '180');
    // 折叠后类型图标与分类下拉仍然可用，不会失去筛选入口。
    const chapterToggle = page.getByRole('button', { name: '收起素材目录栏' });
    await chapterToggle.click();
    assert.equal(await chapterToggle.evaluate(button => button.closest('.edit-bin-heading') !== null), true);
    assert.equal((await sidebar.boundingBox())?.width ?? 0, 0);
    const fallback = page.locator('.edit-bin-filter');
    await fallback.waitFor();
    assert.equal(await fallback.getByRole('button', { name: '编辑', exact: true }).count(), 0);
    await fallback.getByRole('button', { name: '其他', exact: true }).click();
    await page.getByLabel('搜索剪辑素材').fill('第二章编辑结果');
    assert.deepEqual(await names(), ['第二章编辑结果']);
    await page.getByRole('group', { name: '按类型筛选素材', exact: true }).getByRole('button', { name: '只看图片', exact: true }).click();
    assert.deepEqual(await names(), ['第二章编辑结果']);
    await page.getByRole('group', { name: '按类型筛选素材', exact: true }).getByRole('button', { name: '只看图片', exact: true }).click();
    await page.getByLabel('搜索剪辑素材').fill('');
    await page.getByRole('button', { name: '展开素材目录栏' }).click();
    assert.equal(await fallback.count(), 0);
    await page.screenshot({ path: 'tmp/edit-asset-chapters.png' });
    for (const width of [1280, 1100]) {
      await page.setViewportSize({ width, height: 900 });
      await sidebar.locator('[data-edit-asset-node="chapter:c1"]').waitFor();
      const bounds = await page.locator('.edit-media-bin').evaluate(element => ({ scroll: element.scrollWidth, client: element.clientWidth }));
      assert.equal(bounds.scroll, bounds.client);
      await page.screenshot({ path: `tmp/edit-asset-chapters-${width}.png` });
    }
    await page.setViewportSize({ width: 1600, height: 1000 });
    await selectNode('chapter:c1');
    await workflow.getByRole('button', { name: '素材库', exact: true }).click();
    await workflow.getByRole('button', { name: '剪辑', exact: true }).click();
    assert.match(await sidebar.locator('[aria-current="true"]').first().innerText(), /第 1 章/);
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.locator('.project-card').first().dblclick();
    await workflow.getByRole('button', { name: '剪辑', exact: true }).click();
    assert.match(await sidebar.locator('[aria-current="true"]').first().innerText(), /第 1 章/);
    assert.equal(await timelineValue(page), 't2');
    await selectNode('library:public');
    assert.deepEqual(await names(), ['公共角色']);
    await cards.first().click();
    await page.getByRole('button', { name: '管理章节归属', exact: true }).click();
    await dialog.getByLabel('设为公共素材').uncheck();
    await dialog.getByRole('button', { name: '保存', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await cards.count(), 0);
    await selectNode('library:unassigned');
    await cards.first().click(); await page.getByRole('button', { name: '管理章节归属', exact: true }).click();
    await dialog.getByRole('button', { name: '恢复自动归属', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(await names(), ['公共角色']);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
