import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('cover workflow captures composed frames, preserves results on failure, persists selection and exports separately', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    const settings = JSON.parse(localStorage.getItem('ai-director-settings'));
    settings.imageApiServices = [
      { id: 'cover-test', name: '封面测试', baseUrl: 'https://geeknow.ai/v1', apiKey: 'test', model: 'gpt-image-2.5-sunburst', apiFormat: 'openai-images' },
      { id: 'text-cover', name: '文字生图测试', baseUrl: 'https://example.com', apiKey: 'test', model: 'text-image', apiFormat: 'openai-chat' },
    ];
    settings.activeImageApiServiceId = 'cover-test';
    localStorage.setItem('ai-director-settings', JSON.stringify(settings));
    fixtureContent.mediaLibrary = {
      assets: [{ id: 'v', name: '原视频', kind: 'video', localPath: 'https://fixture.test/reference.mp4', url: 'https://fixture.test/reference.mp4', source: '本地导入', prompt: '' }],
      videoFrameMetadata: { v: { path: 'https://fixture.test/reference.mp4', frameCount: 72, frameRate: 24 } },
      editTimelines: [{ id: 't', name: '时间线 01', frameRate: 24, canvasRatio: '9:16', assetIds: ['v'], textTrackCount: 1,
        textClips: [{ id: 'title', track: 0, start: 0, duration: 3, text: '封面标题', fontSize: 64, color: '#ffffff' }] }], editActiveTimelineId: 't',
    };
    const canvas = document.createElement('canvas'); canvas.width = 180; canvas.height = 320;
    const context = canvas.getContext('2d'); context.fillStyle = '#2864aa'; context.fillRect(0, 0, 180, 320);
    window.coverImageData = canvas.toDataURL('image/png');
    const original = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => {
      if (command === 'load_api_keys') return { 'cover-test': 'test', 'text-cover': 'test', 'api-test': 'test' };
      if (command === 'run_logged_ai_generation' || command === 'generate_test_image') {
        fixtureCalls.push({ command, args: structuredClone(args) });
        if (window.coverFail) throw Error('封面生成测试失败');
        if (window.coverBlock) return new Promise(resolve => { window.finishCover = () => resolve([coverImageData]); });
        return [coverImageData];
      }
      if (command === 'cache_generated_images' || command === 'save_edit_screenshot') {
        fixtureCalls.push({ command, args: structuredClone(args) });
        const image = { id: 'cover-result', originalPath: 'https://fixture.test/cover.png', thumbnailPath: 'https://fixture.test/cover.png', byteSize: 1024 };
        return command === 'save_edit_screenshot' ? { ...image, originalPath: args.input.dataUrl, thumbnailPath: args.input.dataUrl } : [image];
      }
      if (command === 'copy_media_file' || command === 'export_edit_timeline') { fixtureCalls.push({ command, args: structuredClone(args) }); return; }
      return original(command, args);
    };
  }));
  try {
    const coverData = await page.evaluate(() => coverImageData);
    await page.route('https://fixture.test/cover.png', route => route.fulfill({ contentType: 'image/png', body: Buffer.from(coverData.split(',')[1], 'base64') }));
    await page.addStyleTag({ content: fs.readFileSync('src/editCover.css', 'utf8') + fs.readFileSync('src/editSubtitles.css', 'utf8') });
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: '剪辑', exact: true }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('.edit-preview-media.visible video')].some(v => v.readyState >= 2));
    const timeline = await page.evaluate(() => structuredClone(fixtureContent.mediaLibrary.editTimelines));
    await page.getByRole('button', { name: '生成字幕', exact: true }).waitFor();
    assert.ok(await page.getByRole('button', { name: '封面管理', exact: true }).evaluate(button => ['flex', 'inline-flex'].includes(getComputedStyle(button).display) && getComputedStyle(button).flexDirection === 'row'));
    const open = async () => { await page.getByRole('button', { name: '封面管理', exact: true }).click(); await page.getByRole('button', { name: '项目封面', exact: true }).click(); };
    const dialog = page.getByRole('dialog', { name: '封面管理', exact: true });
    await open();
    await dialog.getByRole('img', { name: '原封面预览' }).waitFor();
    const first = await dialog.getByRole('img', { name: '原封面预览' }).getAttribute('src');
    assert.ok(first.startsWith('data:image/png;'));
    assert.equal(await dialog.getByRole('button', { name: '新封面', exact: true }).isEnabled(), false);
    const dimensions = await dialog.getByRole('img', { name: '原封面预览' }).evaluate(img => [img.naturalWidth, img.naturalHeight]);
    assert.ok(Math.abs(dimensions[0] / dimensions[1] - 9 / 16) < .002);
    // Seeking doesn't overwrite the fixed original until the user explicitly captures again.
    await dialog.getByLabel('封面截取位置').fill('1.2');
    assert.equal(await dialog.getByRole('img', { name: '原封面预览' }).getAttribute('src'), first);
    await dialog.getByRole('button', { name: '重新截取', exact: true }).click();
    await page.waitForFunction(first => document.querySelector('[alt="原封面预览"]')?.src !== first, first);
    await dialog.getByLabel('封面提示词').fill('人物特写，电影海报构图，标题：寒途重生');
    await page.evaluate(() => { coverBlock = true; });
    await dialog.getByRole('button', { name: '生成图片', exact: true }).click();
    await dialog.getByRole('button', { name: '正在生成封面…', exact: true }).waitFor();
    assert.equal(await dialog.getByRole('button', { name: '关闭封面窗口' }).isEnabled(), false);
    await page.evaluate(() => { finishCover(); coverBlock = false; });
    await dialog.getByRole('img', { name: '新封面预览' }).waitFor();
    const generation = await page.evaluate(() => fixtureCalls.find(c => c.command === 'run_logged_ai_generation' || c.command === 'generate_test_image').args.input);
    assert.ok(generation.referenceImages[0].startsWith('data:image/'));
    assert.equal(generation.ratio, '9:16');
    assert.match(generation.prompt, /寒途重生/);
    await page.screenshot({ path: 'tmp/edit-cover-dialog.png' });
    await page.evaluate(() => { coverFail = true; });
    await dialog.getByRole('button', { name: '重新生成图片', exact: true }).click();
    await dialog.getByRole('alert').filter({ hasText: '封面生成测试失败' }).waitFor();
    assert.equal(await dialog.getByRole('img', { name: '新封面预览' }).getAttribute('src'), 'https://fixture.test/cover.png');
    await dialog.getByRole('button', { name: '设为项目封面', exact: true }).click();
    await dialog.getByRole('status').filter({ hasText: '已设为项目封面' }).waitFor();
    assert.deepEqual(await page.evaluate(() => fixtureContent.mediaLibrary.editTimelines), timeline);
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.projectCover.originalPath), 'https://fixture.test/cover.png');
    await page.evaluate(() => { fixtureSavePath = 'C:/exports/cover.png'; });
    await dialog.getByRole('button', { name: '保存图片', exact: true }).click();
    await dialog.getByRole('status').filter({ hasText: '图片已保存' }).waitFor();
    assert.equal(await page.evaluate(() => fixtureCalls.filter(c => c.command === 'copy_media_file').at(-1).args.outputPath), 'C:/exports/cover.png');
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await open();
    await dialog.getByRole('button', { name: '原封面', exact: true }).click();
    await dialog.getByRole('img', { name: '原封面预览' }).waitFor();
    assert.equal(await dialog.getByLabel('封面提示词').inputValue(), '人物特写，电影海报构图，标题：寒途重生');
    assert.equal(await dialog.getByRole('button', { name: '新封面', exact: true }).isEnabled(), true);
    await dialog.getByLabel('封面图片供应商').selectOption('text-cover');
    assert.equal(await dialog.getByText('以原封面作为参考图').locator('input').isEnabled(), false);
    await page.evaluate(() => { coverFail = false; });
    await dialog.getByRole('button', { name: '重新生成图片', exact: true }).click();
    await dialog.getByRole('status').filter({ hasText: '新封面已生成' }).waitFor();
    const textGeneration = await page.evaluate(() => fixtureCalls.filter(c => c.command === 'run_logged_ai_generation' || c.command === 'generate_test_image').at(-1).args.input);
    assert.deepEqual(textGeneration.referenceImages, []);
    assert.equal(textGeneration.ratio, null);
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await page.getByRole('button', { name: '导出视频', exact: true }).click();
    const exportDialog = page.getByRole('dialog', { name: '导出视频' });
    await exportDialog.getByLabel('同时导出封面图片', { exact: false }).check();
    await exportDialog.getByPlaceholder('选择 MP4 文件路径').fill('C:/exports/video.mp4');
    await exportDialog.getByRole('button', { name: '开始导出', exact: true }).click();
    await exportDialog.getByRole('status').filter({ hasText: '视频与封面已导出' }).waitFor();
    assert.equal(await page.evaluate(() => fixtureCalls.filter(c => c.command === 'copy_media_file').at(-1).args.outputPath), 'C:/exports/video-封面.png');
    await exportDialog.getByRole('button', { name: '取消', exact: true }).click();
    // Reopening the project restores the saved provider and generated cover as well.
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.locator('.project-card').first().dblclick();
    await page.getByRole('navigation', { name: '项目工作流' }).getByRole('button', { name: '剪辑', exact: true }).click();
    await open();
    assert.equal(await dialog.getByLabel('封面图片供应商').inputValue(), 'text-cover');
    assert.equal(await dialog.getByLabel('封面图片模型').textContent(), 'text-image');
    await dialog.getByRole('button', { name: '新封面', exact: true }).click();
    await dialog.getByRole('img', { name: '新封面预览' }).waitFor();
    for (const [width, height] of [[1600, 1000], [1280, 800], [920, 640], [853, 533]]) {
      await page.setViewportSize({ width, height });
      const bounds = await dialog.evaluate(element => {
        const rect = element.getBoundingClientRect();
        const body = element.querySelector('.edit-cover-body');
        const footer = element.querySelector('footer').getBoundingClientRect();
        const preview = element.querySelector('.edit-cover-image').getBoundingClientRect();
        const config = element.querySelector('.edit-cover-config').getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, ratio: rect.width / rect.height, overflow: element.scrollWidth > element.clientWidth, verticalOverflow: element.scrollHeight > element.clientHeight, bodyOverflow: body.scrollHeight > body.clientHeight, footerBottom: footer.bottom, previewHeight: preview.height, columns: preview.right < config.left };
      });
      assert.ok(bounds.left >= 0 && bounds.right <= width && bounds.top >= 0 && bounds.bottom <= height);
      assert.equal(bounds.overflow, false);
      assert.equal(bounds.verticalOverflow, false);
      assert.equal(bounds.bodyOverflow, false);
      assert.ok(bounds.ratio >= 1.4 && bounds.columns);
      assert.ok(bounds.footerBottom <= bounds.bottom && bounds.previewHeight >= 100);
      await page.screenshot({ path: `tmp/edit-cover-${width}.png` });
    }
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await page.screenshot({ path: 'tmp/edit-cover-light.png' });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
