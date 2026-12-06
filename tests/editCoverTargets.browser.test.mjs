import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { selectTimeline, timelineValue } from './editTimelineSwitcher.helpers.mjs';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('project, chapter and independent timeline covers keep separate drafts and export the correct image', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    const image = color => {
      const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 90;
      const context = canvas.getContext('2d'); context.fillStyle = color; context.fillRect(0, 0, 160, 90);
      return canvas.toDataURL();
    };
    window.coverFiles = { 'project.png': image('#254a86'), 'chapter.png': image('#267847'), 'custom.png': image('#85462c'), 'import.png': image('#986ba0') };
    fixtureSelected = 'C:/source/封面.png';
    fixtureContent.creationCategory = '故事表达';
    fixtureContent.outline = [{ id: 'c1', title: '启程', description: '' }, { id: 'c2', title: '归来', description: '' }];
    fixtureContent.mediaLibrary = {
      // Legacy project cover and prompt migrate lazily without being assigned to a chapter.
      projectCover: { url: 'https://fixture.test/project.png', originalPath: 'https://fixture.test/project.png', timelineId: 'old', updatedAt: 'legacy' },
      editCoverDraft: { serviceId: '', model: '', prompt: '旧项目封面提示词' },
      assets: ['chapter', 'custom'].map(name => ({ id: name, name: `${name}图片`, kind: 'image', source: '本地导入', prompt: '', url: `https://fixture.test/${name}.png`, originalPath: `https://fixture.test/${name}.png` })),
      editTimelines: [
        { id: 'chapter-one', chapterId: 'c1', name: '启程', assetIds: ['chapter'] },
        { id: 'chapter-two', chapterId: 'c2', name: '归来', assetIds: [] },
        { id: 'custom', name: '预告片', assetIds: ['custom'] },
      ], editActiveTimelineId: 'chapter-one',
    };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => {
      if (command === 'save_edit_screenshot') {
        fixtureCalls.push({ command, args: structuredClone(args) });
        const name = `capture-${fixtureCalls.length}.png`; coverFiles[name] = args.input.dataUrl;
        return { id: name, originalPath: `https://fixture.test/${name}`, thumbnailPath: `https://fixture.test/${name}`, byteSize: 512 };
      }
      if (command === 'import_local_media') return [{ path: 'https://fixture.test/import.png', originalPath: 'https://fixture.test/import.png', byteSize: 512 }];
      if (command === 'copy_media_file' || command === 'export_edit_timeline') { fixtureCalls.push({ command, args: structuredClone(args) }); return; }
      if (command === 'read_image_attachment') return { dataUrl: coverFiles[args.path.split('/').pop()] };
      const result = await native(command, args);
      if (command === 'load_projects') return result.map(project => ({ ...project, creationCategory: '故事表达', coverPath: fixtureContent.mediaLibrary.projectCover?.originalPath }));
      return result;
    };
  }), '主题设定');
  try {
    await page.route('https://fixture.test/*.png', async route => {
      const data = await page.evaluate(name => coverFiles[name], route.request().url().split('/').pop());
      await route.fulfill({ contentType: 'image/png', body: Buffer.from(data.split(',')[1], 'base64') });
    });
    await page.addStyleTag({ content: fs.readFileSync('src/editCover.css', 'utf8') });
    const workflow = page.getByRole('navigation', { name: '项目工作流' });
    await workflow.getByRole('button', { name: '剪辑', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '封面管理', exact: true });
    const open = () => page.getByRole('button', { name: '封面管理', exact: true }).click();
    const close = () => dialog.getByRole('button', { name: '关闭封面窗口' }).click();
    const timeline = page.getByLabel('切换章节时间线', { exact: true });
    await open();
    await dialog.getByRole('img', { name: '原封面预览' }).waitFor();
    assert.equal(await dialog.getByLabel('章节封面', { exact: true }).inputValue(), 'chapter:c1');
    assert.equal(await dialog.getByLabel('同时设为项目封面', { exact: true }).isChecked(), false);
    const screenshot = await dialog.getByRole('img', { name: '原封面预览' }).getAttribute('src');
    await dialog.getByLabel('封面提示词').fill('第一章独立提示词');
    await dialog.getByLabel('从素材库选择封面').selectOption('chapter');
    await dialog.getByRole('button', { name: '设为第 1 章 · 启程封面', exact: true }).click();
    await dialog.getByRole('status').filter({ hasText: '已设为第 1 章' }).waitFor();
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.projectCover.originalPath), 'https://fixture.test/project.png');
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.editCovers['chapter:c1'].image.originalPath), 'https://fixture.test/chapter.png');

    await dialog.getByRole('button', { name: '项目封面', exact: true }).click();
    await dialog.getByRole('img', { name: '已用封面预览' }).waitFor();
    assert.equal(await dialog.getByLabel('封面提示词').inputValue(), '旧项目封面提示词');
    await dialog.getByLabel('封面提示词').fill('项目独立提示词');
    await dialog.getByLabel('章节封面', { exact: true }).selectOption('chapter:c1');
    assert.equal(await dialog.getByLabel('封面提示词').inputValue(), '第一章独立提示词');
    assert.equal(await dialog.getByRole('img', { name: '原封面预览' }).getAttribute('src'), 'https://fixture.test/chapter.png');

    // A different destination still captures from the current editor timeline.
    await dialog.getByLabel('章节封面', { exact: true }).selectOption('chapter:c2');
    await dialog.getByRole('img', { name: '原封面预览' }).waitFor();
    await dialog.getByLabel('封面提示词').fill('第二章独立提示词');
    await dialog.getByRole('button', { name: '导入图片', exact: true }).click();
    await dialog.getByRole('img', { name: '原封面预览' }).waitFor();
    await page.waitForFunction(() => document.querySelector('[alt="原封面预览"]')?.src.endsWith('import.png'));
    assert.match(await dialog.locator('.edit-cover-context').innerText(), /截取来源：第 1 章 · 启程/);
    await dialog.getByRole('button', { name: '设为第 2 章 · 归来封面', exact: true }).click();
    await dialog.getByRole('status').filter({ hasText: '已设为第 2 章' }).waitFor();
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.editCovers['chapter:c2'].timelineId), 'chapter-two');
    await dialog.getByLabel('时间线封面', { exact: true }).selectOption('timeline:custom');
    await dialog.getByRole('img', { name: '原封面预览' }).waitFor();
    await dialog.getByLabel('从素材库选择封面').selectOption('custom');
    await dialog.getByLabel('封面提示词').fill('预告片独立提示词');
    await dialog.getByLabel('同时设为项目封面', { exact: true }).check();
    await dialog.getByRole('button', { name: '设为预告片封面', exact: true }).click();
    await dialog.getByRole('status').filter({ hasText: '并更新项目封面' }).waitFor();
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.projectCover.originalPath), 'https://fixture.test/custom.png');
    await close();

    // Current chapter cover takes precedence over the distinct project cover.
    await page.getByRole('button', { name: '导出视频', exact: true }).click();
    const exportDialog = page.getByRole('dialog', { name: '导出视频' });
    assert.equal(await exportDialog.locator('.edit-export-cover img').getAttribute('src'), 'https://fixture.test/chapter.png');
    await exportDialog.getByLabel('同时导出封面图片', { exact: false }).check();
    await exportDialog.getByPlaceholder('选择 MP4 文件路径').fill('C:/exports/chapter-one.mp4');
    await exportDialog.getByRole('button', { name: '开始导出', exact: true }).click();
    await exportDialog.getByRole('status').filter({ hasText: '视频与封面已导出' }).waitFor();
    assert.equal(await page.evaluate(() => fixtureCalls.filter(call => call.command === 'copy_media_file').at(-1).args.sourcePath), 'https://fixture.test/chapter.png');
    await exportDialog.getByRole('button', { name: '取消', exact: true }).click();
    await selectTimeline(page, 'custom');
    await open();
    assert.equal(await dialog.getByLabel('时间线封面', { exact: true }).inputValue(), 'timeline:custom');
    assert.equal(await dialog.getByLabel('封面提示词').inputValue(), '预告片独立提示词');
    assert.equal(await dialog.getByLabel('同时设为项目封面', { exact: true }).isChecked(), false);
    await close();
    await selectTimeline(page, 'chapter-two');
    await open();
    // Empty timelines support managing existing covers and imports.
    assert.equal(await dialog.getByLabel('章节封面', { exact: true }).inputValue(), 'chapter:c2');
    assert.equal(await dialog.getByLabel('封面提示词').inputValue(), '第二章独立提示词');
    assert.equal(await dialog.getByRole('button', { name: '重新截取', exact: true }).isDisabled(), true);
    await close();
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.locator('.project-card img.project-cover-image').first().waitFor();
    assert.equal(await page.locator('.project-card img.project-cover-image').first().getAttribute('src'), 'https://fixture.test/custom.png');

    // Rename, reorder and delete chapters on reload: covers stay with stable IDs.
    await page.evaluate(() => { fixtureContent.outline = [{ ...fixtureContent.outline[1], title: '新的归来' }]; });
    await page.locator('.project-card').first().dblclick();
    await workflow.getByRole('button', { name: '剪辑', exact: true }).click();
    await selectTimeline(page, 'chapter-two');
    await open();
    assert.equal(await dialog.getByLabel('封面提示词').inputValue(), '第二章独立提示词');
    await dialog.getByRole('button', { name: '已用封面', exact: true }).click();
    assert.equal(await dialog.getByRole('img', { name: '已用封面预览' }).getAttribute('src'), 'https://fixture.test/import.png');
    await page.screenshot({ path: 'tmp/edit-cover-management.png' });
    for (const [width, height] of [[1280, 800], [920, 640], [600, 800]]) {
      await page.setViewportSize({ width, height });
      const bounds = await dialog.evaluate(element => ({ width: element.getBoundingClientRect().width, scroll: element.scrollWidth, client: element.clientWidth }));
      assert.ok(bounds.width <= width);
      assert.equal(bounds.scroll, bounds.client);
      await page.screenshot({ path: `tmp/edit-cover-management-${width}.png` });
    }
    await close();
    await selectTimeline(page, 'chapter-one');
    await open();
    assert.equal(await dialog.getByLabel('时间线封面', { exact: true }).inputValue(), 'timeline:chapter-one');
    assert.equal(await dialog.getByLabel('封面提示词').inputValue(), '第一章独立提示词');
    await dialog.getByRole('button', { name: '已用封面', exact: true }).click();
    assert.equal(await dialog.getByRole('img', { name: '已用封面预览' }).getAttribute('src'), 'https://fixture.test/chapter.png');
    assert.ok(screenshot.includes('capture-'));
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
