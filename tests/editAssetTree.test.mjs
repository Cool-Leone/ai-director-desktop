import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildEditAssetTree, classifyEditAsset, editAssetNodeIds, editAssetNodePath, normalizeEditAssetNode,
  parentOf, EDIT_ASSET_CHAPTERS_ALL, EDIT_ASSET_LIBRARY_ALL, EDIT_ASSET_LIBRARY_PUBLIC, EDIT_ASSET_LIBRARY_UNASSIGNED,
} from '../src/editAssetTree.ts';
import { isImportLibraryAsset, isLocalFileImport } from '../src/localMediaImport.ts';

const chapters = [{ id: 'c1', label: '第 1 章' }, { id: 'c2', label: '第 2 章' }];
const asset = (id, kind, extra = {}) => ({ id, kind, ...extra });
const classifyWith = (overrides = {}) => {
  const context = {
    imageCategories: new Map([['char', 'character'], ['scene', 'scene'], ['prop', 'prop']]),
    audioAssetIds: new Set(['audio-asset']),
    previsIds: new Set(['previs-image', 'previs-video']),
    ...overrides,
  };
  return asset => classifyEditAsset({
    id: asset.id, kind: asset.kind,
    editorGenerated: Boolean(asset.editorGenerated),
    imported: Boolean(asset.imported),
    chat: Boolean(asset.chat),
    capture: Boolean(asset.capture),
    libraryCategory: asset.libraryCategory,
    storyboardVideo: asset.storyboardVideo,
  }, context);
};

test('classification is exclusive and follows the library priority order', () => {
  const classify = classifyWith();
  // 编辑结果按主体归类：角色/场景/道具编辑进对应分类，其余进「其他」。
  assert.equal(classify(asset('char', 'image', { editorGenerated: true })), 'character');
  assert.equal(classify(asset('x', 'video', { editorGenerated: true, imported: true })), 'other');
  assert.equal(classify(asset('audio-asset', 'audio')), 'audio');
  // 预演分类已下线：历史预演素材归入「其他」。
  assert.equal(classify(asset('previs-video', 'video')), 'other');
  assert.equal(classify(asset('x', 'image', { chat: true, imported: true })), 'chat');
  assert.equal(classify(asset('x', 'image', { imported: true })), 'import');
  assert.equal(classify(asset('x', 'image', { capture: true })), 'other');
  assert.equal(classify(asset('char', 'image')), 'character');
  assert.equal(classify(asset('scene', 'image')), 'scene');
  assert.equal(classify(asset('plain-video', 'video')), 'video');
  assert.equal(classify(asset('replacement', 'video', { imported: true, libraryCategory: 'other', storyboardVideo: true })), 'video');
  assert.equal(classify(asset('plain-image', 'image')), 'other');
  const overlap = classifyWith({ previsIds: new Set(['char', 'scene', 'prop', 'audio-asset']) });
  assert.equal(overlap(asset('char', 'image', { chat: true })), 'character');
  assert.equal(overlap(asset('scene', 'image', { imported: true })), 'scene');
  assert.equal(overlap(asset('prop', 'image', { capture: true })), 'prop');
  assert.equal(overlap(asset('audio-asset', 'audio')), 'audio');
});

test('only explicitly marked edit imports belong to the import category', () => {
  const editImport = { source: '本地导入', libraryCategory: 'import' };
  const libraryImport = { source: '本地导入', libraryCategory: 'other' };
  const legacyEditImport = { source: '本地导入' };
  const chatReference = { source: '导入参考图' };
  const learningReference = { source: '参考视频导入' };
  assert.equal(isImportLibraryAsset(editImport), true);
  assert.equal(isLocalFileImport(libraryImport), true);
  assert.equal(isImportLibraryAsset(libraryImport), false);
  assert.equal(isImportLibraryAsset(legacyEditImport), false);
  assert.equal(isImportLibraryAsset(chatReference), false);
  assert.equal(isImportLibraryAsset(learningReference), false);
  assert.equal(isImportLibraryAsset({ ...chatReference, libraryCategory: 'import' }), true);
  const classify = classifyWith();
  assert.equal(classify(asset('edit', 'audio', { imported: true, libraryCategory: 'import' })), 'import');
  assert.equal(classify(asset('library', 'audio', { imported: true, libraryCategory: 'other' })), 'other');
});

test('tree splits library categories from chapters and keeps chapter buckets summable', () => {
  const assets = [
    asset('char', 'image'), asset('scene', 'image'), asset('plain-video', 'video'),
    asset('previs-image', 'image'), asset('previs-video', 'video'),
    asset('chat-image', 'image', { chat: true }), asset('import-audio', 'audio', { imported: true }),
    asset('edited', 'video', { editorGenerated: true }), asset('loose', 'image'),
  ];
  const assignments = {
    char: { chapterIds: ['c1'], isPublic: false },
    'previs-video': { chapterIds: ['c1'], isPublic: false },
    'import-audio': { chapterIds: ['c1'], isPublic: false },
    'plain-video': { chapterIds: ['c1', 'c2'], isPublic: false },
    loose: { chapterIds: [], isPublic: true },
  };
  const tree = buildEditAssetTree({
    assets, classify: classifyWith(), chapterOf: id => assignments[id],
    chapters, selected: EDIT_ASSET_LIBRARY_ALL,
  });
  const library = tree.groups[0];
  const chapterGroup = tree.groups[1];
  assert.equal(library.label, '全部素材');
  assert.equal(chapterGroup.label, '全部章节');
  assert.equal(library.count, assets.length);
  // 4 个显式挂章 + 1 个公共素材（公共素材恒共享到各章）。
  assert.equal(chapterGroup.count, 5);
  for (const row of chapterGroup.rows.filter(item => item.depth === 3)) {
    const parent = chapterGroup.rows.find(item => item.id === parentOf(row.id));
    assert.ok(parent, `missing parent for ${row.id}`);
  }
  const chapterOne = chapterGroup.rows.find(item => item.id === 'chapter:c1');
  const chapterOneBuckets = chapterGroup.rows.filter(item => parentOf(item.id) === 'chapter:c1');
  assert.equal(chapterOneBuckets.reduce((total, item) => total + item.count, 0), chapterOne.count);
  assert.deepEqual(chapterOneBuckets.map(item => item.label), ['图片', '视频', '音频']);
  // 预演分类已下线：原预演素材按媒体类型进「图片/视频」桶，不再单列。
  assert.equal(chapterOneBuckets.find(item => item.label === '图片').count, 2);
  assert.equal(chapterOneBuckets.find(item => item.label === '视频').count, 2);
  assert.equal(chapterOneBuckets.find(item => item.label === '音频').count, 1);
  assert.deepEqual(library.rows.filter(item => item.depth === 2).map(item => item.label), ['角色', '场景', '视频', '对话', '导入', '其他', '公共素材']);
  // 只保留有内容的子分类：没有导入图片，就没有「导入 › 图片」。
  assert.deepEqual(library.rows.filter(item => item.depth === 3).map(item => `${item.label}@${parentOf(item.id)}`),
    ['图片@library:chat', '音频@library:import']);
  assert.deepEqual(library.rows.filter(item => item.marker).map(item => item.label), ['公共素材']);
});

test('public assets always share into every chapter and keep their marker', () => {
  const assets = [asset('loose', 'image')];
  const assignments = { loose: { chapterIds: [], isPublic: true } };
  const tree = buildEditAssetTree({
    assets, classify: classifyWith(), chapterOf: id => assignments[id], chapters,
  });
  assert.deepEqual([...tree.nodeIds.get('loose')].sort(), [EDIT_ASSET_LIBRARY_ALL, 'library:other', EDIT_ASSET_LIBRARY_PUBLIC, EDIT_ASSET_CHAPTERS_ALL, 'chapter:c1', 'chapter:c1:image', 'chapter:c2', 'chapter:c2:image'].sort());
  // 公共素材同时进“公共素材”标记节点和全部章节；未归属不该出现。
  assert.ok(!tree.nodeIds.get('loose').has(EDIT_ASSET_LIBRARY_UNASSIGNED));
  assert.deepEqual(tree.groups[0].rows.filter(item => item.marker).map(item => item.label), ['公共素材']);
  assert.equal(tree.groups[1].count, 1);
});

test('chapter nodes survive with zero items but never invent buckets', () => {
  const tree = buildEditAssetTree({
    assets: [asset('char', 'image')], classify: classifyWith(),
    chapterOf: () => undefined, chapters,
  });
  const chapterGroup = tree.groups[1];
  assert.deepEqual(chapterGroup.rows.map(item => item.id), ['chapter:c1', 'chapter:c2']);
  assert.ok(chapterGroup.rows.every(item => item.count === 0 && !item.hasChildren));
});

test('selected node survives a zero count so the tree cannot collapse under the pointer', () => {
  const tree = buildEditAssetTree({
    assets: [], classify: classifyWith(), chapterOf: () => undefined,
    chapters, selected: 'chapter:c1:audio',
  });
  const row = tree.groups[1].rows.find(item => item.id === 'chapter:c1:audio');
  assert.ok(row, 'selected bucket kept');
  assert.equal(row.count, 0);
});

test('multi-chapter assets appear under each chapter but count once in the library', () => {
  const assets = [asset('shared', 'video')];
  const tree = buildEditAssetTree({
    assets, classify: classifyWith(), chapterOf: () => ({ chapterIds: ['c1', 'c2'], isPublic: false }),
    chapters,
  });
  const ids = tree.nodeIds.get('shared');
  assert.ok(ids.has('chapter:c1') && ids.has('chapter:c2'));
  assert.equal(tree.groups[1].count, 1);
  assert.equal(tree.groups[0].count, 1);
  assert.equal(tree.groups[1].rows.filter(item => item.id.startsWith('chapter:') && !item.id.includes(':', 8)).length, 2);
});

test('legacy saved filters map to tree nodes and unknown values fall back to all', () => {
  assert.equal(normalizeEditAssetNode(undefined, chapters), EDIT_ASSET_LIBRARY_ALL);
  assert.equal(normalizeEditAssetNode('all', chapters), EDIT_ASSET_LIBRARY_ALL);
  assert.equal(normalizeEditAssetNode('public', chapters), EDIT_ASSET_LIBRARY_PUBLIC);
  assert.equal(normalizeEditAssetNode('unassigned', chapters), EDIT_ASSET_LIBRARY_ALL);
  assert.equal(normalizeEditAssetNode(EDIT_ASSET_LIBRARY_UNASSIGNED, chapters), EDIT_ASSET_LIBRARY_ALL);
  assert.equal(normalizeEditAssetNode('chapter:c1', chapters), 'chapter:c1');
  assert.equal(normalizeEditAssetNode('chapter:c1:audio', chapters), 'chapter:c1:audio');
  assert.equal(normalizeEditAssetNode('chapter:gone', chapters), EDIT_ASSET_LIBRARY_ALL);
  assert.equal(normalizeEditAssetNode('chapter:c1:music', chapters), EDIT_ASSET_LIBRARY_ALL);
  assert.equal(normalizeEditAssetNode('library:bogus', chapters), EDIT_ASSET_LIBRARY_ALL);
  // 预演筛选的历史存档迁移：「其他」分类 / 章节本身。
  assert.equal(normalizeEditAssetNode('library:previs', chapters), 'library:other');
  assert.equal(normalizeEditAssetNode('library:previs:video', chapters), 'library:other');
  assert.equal(normalizeEditAssetNode('chapter:c1:previs', chapters), 'chapter:c1');
  // 编辑分类已下线：历史筛选迁移到「其他」。
  assert.equal(normalizeEditAssetNode('library:edit', chapters), 'library:other');
  assert.equal(normalizeEditAssetNode(EDIT_ASSET_CHAPTERS_ALL, chapters), EDIT_ASSET_CHAPTERS_ALL);
  assert.equal(normalizeEditAssetNode(EDIT_ASSET_CHAPTERS_ALL, []), EDIT_ASSET_LIBRARY_ALL);
});

test('visual asset references resolve to the owning category, not the video kind', () => {
  const assets = [asset('a', 'image')];
  const classify = classifyWith({ imageCategories: new Map([['a', 'prop']]), previsIds: new Set() });
  const tree = buildEditAssetTree({ assets, classify, chapterOf: () => undefined, chapters });
  assert.ok(tree.nodeIds.get('a').has('library:prop'));
  assert.ok(!tree.nodeIds.get('a').has('library:video'));
});

test('node ids never include a chapter bucket without its chapter', () => {
  const assets = [asset('char', 'image')];
  const ids = editAssetNodeIds(assets[0], {
    assets, classify: classifyWith(), chapterOf: () => ({ chapterIds: ['c1'], isPublic: false }),
    chapters,
  });
  assert.ok(ids.includes('chapter:c1') && ids.includes('chapter:c1:image'));
  assert.equal(ids.filter(id => id.startsWith('chapter:c2')).length, 0);
});

test('node path resolves library, chapter, and bucket labels for the edit scope', () => {
  const tree = buildEditAssetTree({
    assets: [asset('clip', 'video')], classify: classifyWith(),
    chapterOf: () => ({ chapterIds: ['c1'], isPublic: false }), chapters,
  });
  assert.equal(editAssetNodePath(tree.groups, EDIT_ASSET_LIBRARY_ALL), '全部素材');
  assert.equal(editAssetNodePath(tree.groups, 'library:video'), '全部素材 / 视频');
  assert.equal(editAssetNodePath(tree.groups, 'chapter:c1:video'), '全部章节 / 第 1 章 / 视频');
});
