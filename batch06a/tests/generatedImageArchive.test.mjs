import assert from 'node:assert/strict';
import test from 'node:test';
import { cacheImageBatch, cacheImageWithBrowser, downloadImageInBrowser, imageNameAllocator, imagePreviewDescription, isUnarchivedImage, referenceImageLocation, uniqueGeneratedImageNames } from '../src/generatedImageArchive.ts';

test('chat reference previews retain local files before and after hydration', () => {
  for (const path of ['C:\\project\\assets\\reference.png', 'D:/refs/reference.png', '/project/reference.png', '\\\\server\\share\\reference.png']) {
    for (const preview of [undefined, 'data:image/png;base64,AA==']) {
      const location = referenceImageLocation(path, preview);
      assert.equal(location.originalPath, path);
      assert.equal(isUnarchivedImage({ kind: 'image', ...location }), false);
    }
  }
  assert.equal(referenceImageLocation('library-reference'), null);
  for (const path of ['library-reference', 'https://example.com/reference.png']) {
    const location = referenceImageLocation(path, 'data:image/png;base64,AA==');
    assert.equal(location.originalPath, undefined);
    assert.equal(isUnarchivedImage({ kind: 'image', ...location }), true);
  }
});

test('archive notices distinguish remote previews from received image data', () => {
  assert.equal(imagePreviewDescription({ url: 'https://example.com/image.png' }), '仅可在线预览');
  assert.equal(imagePreviewDescription({ url: 'data:image/png;base64,AA==' }), '仅保留图片数据预览');
});

test('numbering continues above existing numbers after deletion and explicit renames', () => {
  const allocate = imageNameAllocator(['AI 图片 168', 'AI 图片 3', '人物', 'AI 图片 200']);
  assert.equal(allocate(), 'AI 图片 201');
  assert.equal(allocate(), 'AI 图片 202');
});

test('automatic duplicates are repaired without changing identities or user names', () => {
  const assets = [{ id: 'a', kind: 'image', name: 'AI 图片 168' }, { id: 'b', kind: 'image', name: 'AI 图片 168' }, { id: 'c', kind: 'image', name: 'AI 图片 170' }];
  const repaired = uniqueGeneratedImageNames(assets);
  assert.deepEqual(repaired.map(a => a.name), ['AI 图片 168', 'AI 图片 171', 'AI 图片 170']);
  assert.deepEqual(repaired.map(a => a.id), ['a', 'b', 'c']);
  assert.deepEqual(uniqueGeneratedImageNames(repaired), repaired);
  assert.equal(uniqueGeneratedImageNames(assets, { b: '我命名的人物' })[1].name, assets[1].name);
});

test('online preview alone is not a local archive', () => {
  const image = { kind: 'image', url: 'https://cdn.example/image.png' };
  assert.equal(isUnarchivedImage(image), true);
  assert.equal(isUnarchivedImage({ ...image, originalPath: 'project/assets/image.png' }), false);
  assert.equal(isUnarchivedImage({ ...image, kind: 'video' }), false);
});

test('browser download is saved locally without native network access', async () => {
  const sources = [];
  const result = await cacheImageWithBrowser('https://cdn.example/image.png', async source => { sources.push(source); return 'saved'; }, async () => 'data:image/png;base64,AA==');
  assert.equal(result, 'saved');
  assert.deepEqual(sources, ['data:image/png;base64,AA==']);
});

test('browser network failure falls back, local write failure does not repeat downloads', async () => {
  const sources = [];
  assert.equal(await cacheImageWithBrowser('https://cdn.example/image.png', async source => { sources.push(source); return 'saved'; }, async () => { throw new Error('CORS'); }), 'saved');
  assert.deepEqual(sources, ['https://cdn.example/image.png']);
  sources.length = 0;
  await assert.rejects(cacheImageWithBrowser('https://cdn.example/image.png', async source => { sources.push(source); throw new Error('disk full'); }, async () => 'data:image/png;base64,AA=='), /disk full/);
  assert.equal(sources.length, 1);
});

test('one failed image retains successful archives and duplicates are processed once', async () => {
  const visited = [];
  const result = await cacheImageBatch(['first', 'broken', 'last', 'first'], async url => { visited.push(url); if (url === 'broken') throw new Error('timeout'); return url + '.png'; });
  assert.deepEqual(visited, ['first', 'broken', 'last']);
  assert.deepEqual(result.successes.map(item => item.originUrl), ['first', 'last']);
  assert.match(result.errors.broken, /timeout/);
});

test('browser download validates image bytes and HTTP status before local storage', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), { headers: { 'content-type': 'application/octet-stream' } });
    assert.match(await downloadImageInBrowser('https://cdn.example/image.png'), /^data:image\/png;base64,/);
    globalThis.fetch = async () => new Response('<html>Error</html>', { headers: { 'content-type': 'image/png' } });
    await assert.rejects(downloadImageInBrowser('https://cdn.example/image.png'), /不是 PNG/);
    globalThis.fetch = async () => new Response('', { status: 403 });
    await assert.rejects(downloadImageInBrowser('https://cdn.example/image.png'), /HTTP 403/);
    globalThis.fetch = async () => new Response('', { headers: { 'content-length': String(31 * 1024 * 1024) } });
    await assert.rejects(downloadImageInBrowser('https://cdn.example/image.png'), /超过 30MB/);
  } finally { globalThis.fetch = original; }
});
