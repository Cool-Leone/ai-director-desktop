import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { learningFixture } from './learningClips.browser.fixture.mjs';

const names = page => page.locator('.media-library-card > strong').allTextContents();
const categories = page => page.getByRole('region', { name: /^(素材库|素材回收站)$/ }).getByRole('group', { name: '素材分类筛选', exact: true });
const workflow = page => page.getByRole('navigation', { name: '项目工作流' });

test('preview dialog is single-mode: no tabs or in-dialog library, prompt panel visible, editing tools available', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 64;
    window.fixtureImage = canvas.toDataURL();
    const asset = (id, kind = 'image', source = 'AI 图片生成') => ({ id, name: id, kind, source, prompt: '', url: fixtureImage, originalPath: `D:/fixture/${id}.png` });
    fixtureContent.mediaLibrary = {
      renamedAssetNames: { '编辑结果': '编辑结果' },
      assets: [asset('角色原图'), asset('场景原图'), asset('道具原图'), asset('角色视频', 'video'),
        asset('无关图片'), asset('预演截图', 'image', '2D 预演截图'), asset('导入图片', 'image', '本地导入'),
        { ...asset('对话图片'), chatOrigin: { sessionId: 'chat', title: '对话' } },
        asset('编辑结果', 'image', '图片编辑'), asset('编辑音频', 'audio', '素材编辑'), asset('编辑视频', 'video', '素材编辑')],
      visualAssets: [
        { id: 'hero', name: '角色', category: 'character', description: '', imageAssetId: '角色原图', imageVersionIds: ['角色原图', '角色视频', '编辑结果'] },
        { id: 'scene', name: '场景', category: 'scene', description: '', imageAssetId: '场景原图' },
        { id: 'prop', name: '道具', category: 'prop', description: '', imageAssetId: '道具原图' },
        { id: 'sound', name: '环境音', category: 'audio', description: '', audioPath: 'D:/fixture/ambient.wav' },
      ],
    };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => command === 'read_image_attachment' ? { dataUrl: fixtureImage } : native(command, args);
  }));
  try {
    await page.addStyleTag({ content: fs.readFileSync('src/imageEditing.css', 'utf8') });
    await workflow(page).getByRole('button', { name: '素材库', exact: true }).click();
    await categories(page).getByRole('button', { name: '角色', exact: true }).click();
    await page.locator('.media-library-card').first().dblclick();
    const editor = page.getByRole('dialog', { name: '素材预览与编辑', exact: true });
    // 单一预览模式：没有模式切换 tab，也没有弹窗内的项目素材库。
    assert.equal(await editor.locator('.image-workbench-tabs').count(), 0);
    assert.equal(await editor.locator('.image-workbench-library').count(), 0);
    assert.equal(await editor.locator('.image-workbench-body.preview').count(), 1);
    assert.equal(await editor.getByLabel('素材提示词').isVisible(), true);
    await editor.getByRole('button', { name: '旋转', exact: true }).waitFor();
    await editor.getByLabel('关闭素材编辑').click();
    await categories(page).getByRole('button', { name: '全部', exact: true }).click();
    await page.locator('.media-library-card').filter({ hasText: '无关图片' }).dblclick();
    // 单一预览模式同样适用于其他素材，编辑工具与提示词面板都在。
    assert.equal(await editor.locator('.image-edit-tools').isVisible(), true);
    assert.equal(await editor.getByLabel('素材提示词').isVisible(), true);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('Edit contains only saved results across media types, provenance, trash and reload; unclassified originals stay in All', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    const asset = (id, source, kind = 'image') => ({ id, name: id, kind, source, prompt: '',
      url: `https://fixture.test/${id}.png`, originalPath: `D:/fixture/assets/${id}.png` });
    fixtureContent.mediaLibrary = {
      assets: [asset('原图', 'AI 图片生成'), { ...asset('未分类', 'AI 图片生成'), imageEdit: { cursor: 1 } },
        asset('导入原图', '本地导入'), asset('历史编辑', '图片编辑'), asset('重绘结果', 'AI 图片处理 · 局部重绘'),
        asset('剪辑视频', '素材编辑', 'video'), asset('剪辑音频', '素材编辑', 'audio'), asset('视频截帧', '视频截图'),
        { ...asset('带旧来源的编辑', '素材编辑'), chatOrigin: { sessionId: 'old', title: '原对话' }, previsSources: [{ chapterId: 'chapter', shotId: 'shot', shotNumber: '01', kind: 'image' }] },
        { ...asset('新编辑', '自定义来源'), editorGenerated: true }],
      renamedAssetNames: { '原图': '原图', '历史编辑': '历史编辑' },
      visualAssets: [{ id: 'hero', name: '角色', category: 'character', description: '', imageAssetId: '原图', imageVersionIds: ['原图', '历史编辑'] }],
    };
  }));
  try {
    await workflow(page).getByRole('button', { name: '素材库', exact: true }).click();
    assert.ok((await names(page)).includes('未分类'));
    assert.equal(await categories(page).getByRole('button', { name: '其他', exact: true }).count(), 1);
    assert.equal(await categories(page).getByRole('button', { name: '编辑', exact: true }).count(), 0);
    const expected = ['未分类', '重绘结果', '剪辑视频', '剪辑音频', '视频截帧', '带旧来源的编辑', '新编辑'].sort();
    await categories(page).getByRole('button', { name: '其他', exact: true }).click();
    assert.deepEqual((await names(page)).sort(), expected);
    assert.equal(await page.locator('.media-library-title small').innerText(), '其他 7 项');
    await page.getByLabel('搜索素材', { exact: true }).fill('剪辑');
    assert.deepEqual((await names(page)).sort(), ['剪辑视频', '剪辑音频'].sort());
    await page.getByLabel('搜索素材', { exact: true }).fill('');
    for (const label of ['场景', '道具', '视频', '音频', '对话', '导入']) {
      await categories(page).getByRole('button', { name: label, exact: true }).click();
      assert.equal((await names(page)).some(name => expected.includes(name)), false, label);
    }
    await categories(page).getByRole('button', { name: '角色', exact: true }).click();
    assert.deepEqual((await names(page)).sort(), ['历史编辑', '原图'].sort());
    await page.locator('.media-library-card').filter({ hasText: '历史编辑' }).hover();
    await page.getByLabel('移入回收站 历史编辑', { exact: true }).click();
    assert.equal((await names(page)).length, 1);
    await categories(page).getByRole('button', { name: '其他', exact: true }).click();
    await page.getByLabel('打开回收站', { exact: true }).click();
    assert.deepEqual(await names(page), ['历史编辑']);
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await page.locator('.project-card').first().dblclick();
    await workflow(page).getByRole('button', { name: '素材库', exact: true }).click();
    await categories(page).getByRole('button', { name: '角色', exact: true }).click();
    await page.getByLabel('打开回收站', { exact: true }).click();
    await page.locator('.media-library-card').first().hover();
    await page.getByLabel('恢复 历史编辑', { exact: true }).click();
    assert.deepEqual((await names(page)).sort(), ['历史编辑', '原图'].sort());
    assert.equal(await page.locator('.media-library-title small').innerText(), '角色 2 项');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('edits stay in preview without adding saved copies or closing prompts', { timeout: 120000 }, async () => {
  const { browser, page, errors } = await learningFixture(page => page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 192;
    canvas.getContext('2d').fillRect(0, 0, 320, 192);
    window.fixtureImage = canvas.toDataURL();
    fixtureContent.mediaLibrary = { assets: [{ id: 'original', name: '角色原图', kind: 'image', url: fixtureImage, originalPath: 'D:/fixture/original.png', source: 'AI 图片生成', prompt: '' }],
      visualAssets: [{ id: 'hero', name: '角色原图', category: 'character', description: '', imageAssetId: 'original', imageVersionIds: ['original'] }] };
    const native = fixtureInvoke;
    window.fixtureInvoke = async (command, args) => {
      if (command === 'read_image_attachment') return { dataUrl: fixtureImage };
      if (command === 'save_edit_screenshot') return { id: args.input.fileId, originalPath: `D:/fixture/${args.input.fileId}.png`, thumbnailPath: fixtureImage, byteSize: 100 };
      return native(command, args);
    };
  }));
  try {
    await page.addStyleTag({ content: fs.readFileSync('src/imageEditing.css', 'utf8') });
    await workflow(page).getByRole('button', { name: '素材库', exact: true }).click();
    await page.locator('.media-library-card').first().dblclick();
    const editor = page.getByRole('dialog', { name: '素材预览与编辑', exact: true });
    // 单一预览模式，无弹窗内素材库/分类筛选。
    assert.equal(await editor.locator('.image-workbench-library').count(), 0);
    assert.equal(await editor.locator('.image-workbench-tabs').count(), 0);
    await editor.getByRole('button', { name: '旋转', exact: true }).waitFor();
    await page.waitForFunction(() => !document.querySelector('.image-edit-tools button[title="向右旋转 90°"]')?.disabled);
    await editor.getByRole('button', { name: '旋转', exact: true }).click();
    await page.waitForFunction(() => {
      const canvas = document.querySelector('.image-edit-canvas-wrap canvas');
      return canvas && canvas.width === 192 && canvas.height === 320;
    });
    assert.equal(await editor.getByRole('button', { name: '保存编辑', exact: true }).count(), 0);
    assert.equal(await editor.getByRole('alertdialog').count(), 0);
    await editor.getByLabel('关闭素材编辑').click();
    await editor.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => fixtureContent.mediaLibrary.assets.length), 1);
    await categories(page).getByRole('button', { name: '角色', exact: true }).click();
    assert.equal((await names(page)).length, 1);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
