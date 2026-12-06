import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyCustomPromptLibrary, hasDuplicateCustomPromptName, importCustomPromptLibrary, importCustomPromptPackage, normalizeCustomPromptLibrary, removeCustomPromptCategory, renameCustomPromptCategory, serializeCustomPromptLibrary, serializeCustomPromptPackage } from '../src/customPromptLibrary.ts';

const prompt = { id: 'one', name: '国创风格', category: '画风', content: '国漫 3DCG\n保留换行和 {{变量}}', cover: '' };
test('library export/import preserves text, cover and empty categories, with new IDs and duplicate names', () => {
  const library = { categories: ['画风', '空分类'], prompts: [prompt] };
  const result = importCustomPromptLibrary('\uFEFF' + serializeCustomPromptLibrary(library), library, () => 'one');
  assert.equal(result.prompts[1].name, '国创风格（2）');
  assert.equal(result.prompts[1].id, 'one-2');
  assert.equal(result.prompts[1].content, prompt.content);
  assert.deepEqual(result.categories, library.categories);
  assert.equal(library.prompts.length, 1);
});

test('asset package export/import keeps categorized files, hashes, cover and names while remapping local IDs', async () => {
  const cover = 'data:image/jpeg;base64,YQ==';
  const library = { categories: ['画风', '空分类'], prompts: [{ ...prompt, cover }] };
  const pack = await serializeCustomPromptPackage(library);
  const manifest = JSON.parse(pack.manifest);
  assert.equal(manifest.format, 'ai-director-custom-prompts-package');
  assert.deepEqual(manifest.categories.map(item => item.name), ['画风', '空分类', '未分类']);
  assert.match(manifest.prompts[0].promptFile, /^画风\//);
  assert.equal(manifest.prompts[0].promptFile, "画风/国创风格/国创风格.txt");
  assert.equal(manifest.prompts[0].enabled, true);
  assert.equal(pack.files[0].content, prompt.content);
  assert.equal(pack.files[0].cover, cover);
  assert.equal(manifest.prompts[0].previewFile, "画风/国创风格/国创风格.jpg");
  assert.equal(pack.files[0].previewPath, manifest.prompts[0].previewFile);
  const imported = await importCustomPromptPackage(pack.manifest, pack.files, library, () => 'new');
  assert.equal(imported.prompts[1].id, 'new');
  assert.equal(imported.prompts[1].name, '国创风格（2）');
  assert.equal(imported.prompts[1].content, prompt.content);
  assert.equal(imported.prompts[1].cover, cover);
  await assert.rejects(() => importCustomPromptPackage(pack.manifest, [{ ...pack.files[0], content: '被篡改' }], library), /校验失败/);
});
test('new libraries start without preset categories and old preset categories migrate to unclassified', () => {
  assert.deepEqual(emptyCustomPromptLibrary(), { categories: [], prompts: [], presetCategoriesRemoved: true });
  const legacy = { categories: ['美术风格', '我的分类'], prompts: [{ ...prompt, category: '美术风格' }, { ...prompt, id: 'two', category: '我的分类' }] };
  assert.deepEqual(normalizeCustomPromptLibrary(legacy), { categories: ['我的分类'], prompts: [{ ...prompt, category: '' }, { ...prompt, id: 'two', category: '我的分类' }], presetCategoriesRemoved: true });
  assert.deepEqual(normalizeCustomPromptLibrary({ categories: ['美术风格'], prompts: [{ ...prompt }], presetCategoriesRemoved: true }).categories, ['美术风格']);
  const imported = importCustomPromptLibrary(serializeCustomPromptLibrary({ categories: ['脚本'], prompts: [{ ...prompt, category: '脚本' }] }), emptyCustomPromptLibrary(), () => 'new');
  assert.deepEqual(imported, { categories: ['脚本'], prompts: [{ ...prompt, id: 'new', category: '脚本' }], presetCategoriesRemoved: true });
});
test('category rename and deletion preserve all prompt content and move deleted categories to unclassified', () => {
  const library = { categories: ['美术风格'], prompts: [prompt] };
  const renamed = renameCustomPromptCategory(library, '美术风格', '画风');
  assert.equal(renamed.prompts[0].category, '画风');
  const removed = removeCustomPromptCategory(renamed, '画风');
  assert.deepEqual(removed.prompts, [{ ...prompt, category: '' }]);
  assert.throws(() => renameCustomPromptCategory(library, '美术风格', '全部'));
});
test('invalid imports are atomic and reject system templates, unsafe covers and unknown categories', () => {
  const library = emptyCustomPromptLibrary();
  const pack = { format: 'ai-director-custom-prompts', version: 1, categories: ['美术风格'], prompts: [prompt] };
  for (const invalid of [
    { ...pack, format: 'ai-director-prompt-templates' },
    { ...pack, version: 2 },
    { ...pack, prompts: [prompt, { ...prompt, cover: 'https://example.com/image.jpg' }] },
    { ...pack, prompts: [{ ...prompt, category: '不存在' }] },
    { ...pack, prompts: [{ ...prompt, content: '' }] },
  ]) assert.throws(() => importCustomPromptLibrary(JSON.stringify(invalid), library));
  assert.equal(library.prompts.length, 0);
  assert.deepEqual(normalizeCustomPromptLibrary(undefined), emptyCustomPromptLibrary());
  assert.equal(normalizeCustomPromptLibrary({ categories: [], prompts: [prompt] }).prompts[0].category, '');
});


test('package folders use safe names and avoid Windows collisions while retaining IDs', async () => {
  const prompts = [
    { ...prompt, id: '1', category: '风格', name: '同名' },
    { ...prompt, id: '2', category: '风格', name: '同名' },
    { ...prompt, id: '3', category: '风格', name: '同名（2）' },
    { ...prompt, id: '4', category: '风格', name: 'A/B' },
    { ...prompt, id: '5', category: '风格', name: 'a_b' },
    { ...prompt, id: '6', category: '风格', name: 'CON.txt' },
    { ...prompt, id: '7', category: '风格', name: '标题. ' },
    { ...prompt, id: '8', category: '风格?', name: '同名' },
    { ...prompt, id: '9', category: '风格*', name: '同名' },
    { ...prompt, id: '10', category: '', name: '同名' },
  ];
  const library = { categories: ['风格', '风格?', '风格*', '未分类?', 'CON'], prompts };
  const pack = await serializeCustomPromptPackage(library);
  const manifest = JSON.parse(pack.manifest);
  assert.deepEqual(manifest.prompts.map(item => item.id), prompts.map(item => item.id));
  assert.deepEqual(manifest.prompts.map(item => item.promptFile), [
    '风格/同名/同名.txt', '风格/同名（2）/同名（2）.txt', '风格/同名（2）（2）/同名（2）（2）.txt',
    '风格/A_B/A_B.txt', '风格/a_b（2）/a_b（2）.txt', '风格/_CON.txt/_CON.txt.txt',
    '风格/标题/标题.txt', '风格_/同名/同名.txt', '风格_（2）/同名/同名.txt', '未分类/同名/同名.txt',
  ]);
  const imported = await importCustomPromptPackage(pack.manifest, pack.files, emptyCustomPromptLibrary(), (() => { let id = 0; return () => `import-${++id}`; })());
  assert.equal(imported.prompts.length, prompts.length);
  assert.deepEqual(imported.prompts.map(item => item.content), prompts.map(item => item.content));
});


test('prompt names are unique ignoring case and outer whitespace, including across categories', () => {
  const prompts = [{ ...prompt, name: 'Test', id: 'a' }, { ...prompt, name: '其他', id: 'b' }];
  assert.equal(hasDuplicateCustomPromptName(prompts, '  test  ', 'new'), true);
  assert.equal(hasDuplicateCustomPromptName(prompts, ' TEST ', 'a'), false);
  assert.equal(hasDuplicateCustomPromptName(prompts, 'Test', 'b'), true);
  assert.equal(hasDuplicateCustomPromptName(prompts, '新名称', 'a'), false);
  const pack = JSON.stringify({ format: 'ai-director-custom-prompts', version: 1, categories: ['画风'], prompts: [{ ...prompt, name: ' TEST ' }, { ...prompt, name: 'test' }] });
  const imported = importCustomPromptLibrary(pack, { categories: ['画风'], prompts, presetCategoriesRemoved: true }, () => 'new');
  assert.deepEqual(imported.prompts.slice(2).map(item => item.name), ['TEST（2）', 'test（3）']);
});


test('old asset package paths remain importable', async () => {
  const cover = 'data:image/jpeg;base64,YQ==';
  const pack = await serializeCustomPromptPackage({ categories: ['画风'], prompts: [{ ...prompt, cover }] });
  const manifest = JSON.parse(pack.manifest);
  manifest.prompts[0].promptFile = '画风/旧目录/prompt.txt';
  manifest.prompts[0].previewFile = '画风/旧目录/preview.jpg';
  const imported = await importCustomPromptPackage(JSON.stringify(manifest), [{ path: '画风/旧目录/prompt.txt', content: prompt.content, cover }], emptyCustomPromptLibrary(), () => 'old');
  assert.equal(imported.prompts[0].name, prompt.name);
  assert.equal(imported.prompts[0].cover, cover);
});
