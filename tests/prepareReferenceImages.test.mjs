import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareReferenceImages } from '../src/prepareReferenceImages.ts';

test('local project reference uses the backend result and never calls browser compression', async () => {
  const result = await prepareReferenceImages([{ name: '人物', path: 'C:\\project\\assets\\image.jpg', dataUrl: 'stale-preview' }], async path => {
    assert.equal(path, 'C:\\project\\assets\\image.jpg');
    return { dataUrl: 'validated-file', byteSize: 100 };
  }, async () => { assert.fail('must not recompress validated file'); });
  assert.equal(result[0].dataUrl, 'validated-file');
  assert.equal(result[0].referencePrepared, true);
});

test('temporary data image is compressed once and reused by the web task', async () => {
  let calls = 0;
  const read = async () => { assert.fail('no file to read'); };
  const compress = async () => { calls++; return 'compressed'; };
  const prepared = await prepareReferenceImages([{ dataUrl: 'original', paths: [] }], read, compress);
  const web = await prepareReferenceImages(prepared, read, compress);
  assert.equal(calls, 1);
  assert.equal(web[0].dataUrl, 'compressed');
});

test('missing or changed local files fail visibly instead of sending stale attachment data', async () => {
  await assert.rejects(prepareReferenceImages([{ path: 'C:\\missing.png', dataUrl: 'stale' }], async () => { throw new Error('file changed'); }, async () => 'fallback'), /file changed/);
});
