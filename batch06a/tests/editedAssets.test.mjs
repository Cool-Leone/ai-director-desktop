import assert from 'node:assert/strict';
import test from 'node:test';
import { isEditorGeneratedAsset } from '../src/editedAssets.ts';

test('recognizes saved editor outputs including legacy image, AI, media and screenshot results', () => {
  for (const source of ['图片编辑', '素材编辑', '视频截图', 'AI 图片处理 · 局部重绘', 'AI 图片处理 · 换脸']) {
    assert.equal(isEditorGeneratedAsset({ source }), true, source);
  }
  assert.equal(isEditorGeneratedAsset({ editorGenerated: true, source: '自定义来源' }), true);
});

test('opening an editor, retaining history, renaming or importing never makes an original an edited output', () => {
  for (const source of ['AI 图片生成', '本地导入', '导入参考图', '2D 预演截图', '3D 布景截图', 'AI 站位视频生成', '']) {
    assert.equal(isEditorGeneratedAsset({ source, imageEdit: { cursor: 1 }, mediaEdit: {}, name: '编辑副本', sourceAssetId: 'original' }), false, source);
  }
});
