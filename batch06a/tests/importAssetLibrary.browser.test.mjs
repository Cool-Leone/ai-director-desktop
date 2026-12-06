import assert from 'node:assert/strict';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

test('local imports stay exclusive across categories, types, trash, import actions and project reload', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(async page => page.evaluate(() => {
    const asset = (id, kind, source, extra = {}) => ({ id, name: id, kind, source, url: `https://fixture.test/${id}.${kind === 'image' ? 'png' : kind === 'video' ? 'mp4' : 'wav'}`, originalPath: `D:/fixture/assets/local-imports/${id}`, prompt: '', ...extra });
    fixtureContent.mediaLibrary = {
      assets: [asset('生成图片', 'image', 'AI 图片生成'), asset('导入角色图', 'image', '本地导入'), asset('导入音频', 'audio', '本地导入', { libraryCategory: 'import' }), asset('导入视频', 'video', '本地导入', { libraryCategory: 'import' }), asset('参考图', 'image', '导入参考图'), asset('参考视频', 'video', '参考视频导入')],
      visualAssets: [{ id: 'character', name: '导入角色', category: 'character', description: '', imageAssetId: '导入角色图' }],
    };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => {
      if (command === 'import_local_media' && args.input.files) {
        fixtureCalls.push({ command, args: structuredClone(args) });
        return args.input.files.map(file => ({ path: `https://fixture.test/${file.name}`, originalPath: `D:/fixture/assets/local-imports/${file.name}`, byteSize: 123 }));
      }
      return native(command, args);
    };
  }));
  try {
    await page.getByRole('button', { name: '素材库', exact: true }).click();
    const categories = page.getByRole('group', { name: '素材分类筛选', exact: true });
    const labels = await categories.locator('.media-category-control > button:first-child').allTextContents();
    assert.equal(labels[labels.indexOf('对话') + 1], '导入');
    const cards = page.locator('.media-library-card');
    const names = () => cards.locator(':scope > strong').allTextContents();
    assert.deepEqual(await names(), ['生成图片', '导入角色', '导入音频', '导入视频', '参考图', '参考视频']);
    await categories.getByRole('button', { name: '角色', exact: true }).click();
    assert.deepEqual(await names(), ['导入角色']);
    for (const name of ['场景', '道具', '音频', '视频', '对话']) {
      await categories.getByRole('button', { name, exact: true }).click();
      assert.equal(await cards.count(), 0, name);
      assert.match(await page.locator('.media-library-title small').textContent(), /0 项/);
    }
    assert.equal(await categories.getByRole('button', { name: '编辑', exact: true }).count(), 0);
    await categories.getByRole('button', { name: '导入', exact: true }).click();
    // 只有本地文件导入进「导入」；聊天参考图/拉片参考视频留在「其他」，不与导入混在一起。
    assert.deepEqual(await names(), ['导入视频', '导入音频']);
    assert.equal(await page.locator('.media-library-title small').textContent(), '导入 2 项');
    const filters = page.getByRole('group', { name: '导入素材类型筛选', exact: true });
    for (const [name, count] of [['图片', 0], ['视频', 1], ['音频', 1]]) {
      await page.getByRole('button', { name: '打开导入筛选', exact: true }).click();
      await filters.getByRole('button', { name, exact: true }).click();
      await page.keyboard.press('Escape');
      assert.equal(await cards.count(), count);
    }
    await cards.first().hover();
    await page.getByLabel('移入回收站 导入音频', { exact: true }).click();
    assert.equal(await cards.count(), 0);
    await page.getByLabel('打开回收站', { exact: true }).click();
    assert.deepEqual(await names(), ['导入音频']);
    assert.equal(await page.getByRole('button', { name: '导入素材', exact: true }).count(), 0);
    await cards.first().hover();
    await page.getByLabel('恢复 导入音频', { exact: true }).click();
    await categories.getByRole('button', { name: '导入', exact: true }).click();
    assert.deepEqual(await names(), ['导入音频']);
    await page.evaluate(() => { fixtureSelected = ['C:/source/新图片.png', 'C:/source/新视频.mp4', 'C:/source/新音频.wav']; });
    await page.getByRole('button', { name: '打开导入筛选', exact: true }).click();
    await page.getByRole('button', { name: '导入素材', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.media-library-card').length === 6);
    // 素材库页导入的素材留在「其他」，与参考图/参考视频一起按时间倒序显示。
    assert.deepEqual((await names()).slice(0, 3), ['新音频.wav', '新视频.mp4', '新图片.png']);
    assert.equal(await categories.getByRole('button', { name: '其他', exact: true }).getAttribute('aria-pressed'), 'true');
    await page.getByLabel('搜索素材', { exact: true }).fill('新视频');
    assert.deepEqual(await names(), ['新视频.mp4']);
    await page.getByLabel('搜索素材', { exact: true }).fill('');

    await page.locator('.media-library-content').evaluate(element => {
      const data = new DataTransfer();
      data.items.add(new File(['test audio'], '拖入音频.wav', { type: 'audio/wav' }));
      element.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }));
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
    });
    await page.waitForFunction(() => document.querySelectorAll('.media-library-card').length === 7);
    assert.equal((await names())[0], '拖入音频.wav');
    assert.equal(await page.evaluate(() => fixtureCalls.some(call => call.command === 'import_local_media' && call.args.input.files?.[0].dataUrl.startsWith('data:audio/wav;base64,'))), true);
    page.once('dialog', dialog => { assert.match(dialog.message(), /不支持导入/); void dialog.accept(); });
    await page.locator('.media-library-content').evaluate(element => {
      const data = new DataTransfer(); data.items.add(new File(['text'], '错误.txt'));
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
    });
    await page.getByRole('button', { name: '打开其他筛选', exact: true }).click();
    await page.getByRole('button', { name: '导入素材', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await cards.count(), 7);
    const layout = await page.evaluate(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const inspector = box('.media-inspector'), hint = box('.media-import-hint'), grid = box('.media-library-grid');
      return { hintAboveGrid: hint.bottom <= grid.top, hintRightOfInspector: hint.left >= inspector.right };
    });
    assert.deepEqual(layout, { hintAboveGrid: true, hintRightOfInspector: true });
    await page.screenshot({ path: 'tmp/import-asset-library.png' });
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.locator('.project-card').first().dblclick();
    await page.getByRole('button', { name: '素材库', exact: true }).click();
    await categories.getByRole('button', { name: '全部', exact: true }).click();
    assert.equal(await cards.count(), 10);
    await categories.getByRole('button', { name: '导入', exact: true }).click();
    assert.equal(await cards.count(), 2);
    await categories.getByRole('button', { name: '其他', exact: true }).click();
    assert.equal(await cards.count(), 7);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
