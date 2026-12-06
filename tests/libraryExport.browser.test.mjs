import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('library exports mixed original assets, supports batch, cancel and partial failure', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(async page => {
    await page.evaluate(() => {
      fixtureContent.mediaLibrary = { assets: [
        { id: 'first', kind: 'image', name: '裴北棠', url: 'C:/fixture/thumb.jpg', thumbnailPath: 'C:/fixture/thumb.jpg', originalPath: 'C:/fixture/original.png', localPath: 'C:/fixture/thumb.jpg', source: 'AI 生成', prompt: '' },
        { id: 'second', kind: 'image', name: '裴北棠 · 版本 2', url: 'C:/fixture/thumb2.jpg', thumbnailPath: 'C:/fixture/thumb2.jpg', originalPath: 'C:/fixture/original2.webp', source: 'AI 生成', prompt: '' },
        { id: 'missing', kind: 'image', name: '缺失原图', url: 'C:/fixture/thumb3.jpg', thumbnailPath: 'C:/fixture/thumb3.jpg', localPath: 'C:/fixture/thumb3.jpg', source: 'AI 生成', prompt: '' },
        { id: 'video', kind: 'video', name: '视频', url: 'C:/fixture/preview.mp4', localPath: 'C:/fixture/preview.mp4', originalPath: 'C:/fixture/original.mp4', source: '导入', prompt: '' },
        { id: 'audio', kind: 'audio', name: '音频', url: 'C:/fixture/sound.wav', localPath: 'C:/fixture/sound.wav', source: '导入', prompt: '' },
      ] };
      fixtureSelected = 'C:/exports';
      const native = fixtureInvoke;
      window.fixtureInvoke = async (command, args) => {
        if (command === 'export_library_assets') {
          fixtureCalls.push({ command, args: structuredClone(args) });
          if (window.exportBlock) await new Promise(resolve => { window.finishExport = resolve; });
          if (window.exportFail) throw Error('文件夹不可写');
          return { exported: args.assets.filter(image => image.sourcePath).length, failed: args.assets.filter(image => !image.sourcePath).map(image => image.name + '：没有本地原文件') };
        }
        return native(command, args);
      };
    });
  });
  try {
    await page.getByRole('button', { name: '素材库', exact: true }).click();
    const card = name => page.locator('.media-library-card').filter({ has: page.locator('strong', { hasText: new RegExp(`^${name}$`) }) });
    const exports = () => page.evaluate(() => fixtureCalls.filter(call => call.command === 'export_library_assets'));
    async function exportFrom(name) {
      await card(name).click({ button: 'right' });
      await page.getByRole('menuitem', { name: '导出到本地…', exact: true }).click();
    }
    await exportFrom('裴北棠');
    await page.getByRole('status').filter({ hasText: '已导出 1 项素材' }).waitFor();
    assert.deepEqual((await exports())[0].args, { directory: 'C:/exports', assets: [{ kind: 'image', name: '裴北棠', sourcePath: 'C:/fixture/original.png' }] });
    await page.getByRole('button', { name: '打开文件夹', exact: true }).click();
    await page.waitForFunction(() => fixtureCalls.some(call => call.command === 'open_export_directory' && call.args.directory === 'C:/exports'));

    await page.getByLabel('重命名 裴北棠', { exact: true }).click();
    await page.getByRole('textbox', { name: '素材名称', exact: true }).fill('裴北棠新名字');
    await page.getByRole('dialog', { name: '重命名素材' }).getByRole('button', { name: '保存', exact: true }).click();
    await card('裴北棠新名字').click();
    await card('裴北棠 · 版本 2').click({ modifiers: ['Control'] });
    await page.evaluate(() => { window.exportBlock = true; });
    await exportFrom('裴北棠新名字');
    await page.waitForFunction(() => !!window.finishExport);
    await card('裴北棠新名字').click({ button: 'right' });
    assert.equal(await page.getByRole('menuitem', { name: '导出中…', exact: true }).isDisabled(), true);
    await page.keyboard.press('Escape');
    await page.evaluate(() => { exportBlock = false; finishExport(); });
    await page.getByRole('status').filter({ hasText: '已导出 2 项素材' }).waitFor();
    assert.deepEqual((await exports())[1].args.assets, [
      { name: '裴北棠新名字', kind: 'image', sourcePath: 'C:/fixture/original.png' },
      { name: '裴北棠 · 版本 2', kind: 'image', sourcePath: 'C:/fixture/original2.webp' },
    ]);
    await page.evaluate(() => { fixtureSelected = null; });
    await exportFrom('裴北棠新名字');
    assert.equal((await exports()).length, 2);
    await page.evaluate(() => { fixtureSelected = 'C:/exports'; });
    await card('缺失原图').click({ modifiers: ['Control'] });
    await exportFrom('裴北棠新名字');
    await page.getByRole('status').filter({ hasText: '已导出 1 项素材，1 项未导出' }).waitFor();
    assert.equal((await exports())[2].args.assets.find(image => image.name === '缺失原图').sourcePath, null);
    await page.getByText('查看失败项', { exact: true }).click();
    await page.getByText('缺失原图：没有本地原文件', { exact: true }).waitFor();

    await card('视频').click();
    await card('音频').click({ modifiers: ['Control'] });
    await card('裴北棠新名字').click({ modifiers: ['Control'] });
    await exportFrom('视频');
    await page.getByRole('status').filter({ hasText: '已导出 3 项素材' }).waitFor();
    assert.deepEqual((await exports())[3].args.assets, [
      { name: '裴北棠新名字', kind: 'image', sourcePath: 'C:/fixture/original.png' },
      { name: '视频', kind: 'video', sourcePath: 'C:/fixture/original.mp4' },
      { name: '音频', kind: 'audio', sourcePath: 'C:/fixture/sound.wav' },
    ]);
    await card('裴北棠新名字').click();
    await page.evaluate(() => { window.exportFail = true; });
    await exportFrom('裴北棠新名字');
    await page.getByRole('status').filter({ hasText: '导出素材失败：Error: 文件夹不可写' }).waitFor();
    assert.equal(await page.getByRole('button', { name: '打开文件夹', exact: true }).count(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
