import assert from 'node:assert/strict';
import test from 'node:test';
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks';
import { MANJU_DEFAULT_MODEL, manjuDurationOptions, manjuPrice, manjuPrompt, manjuStoryboardSeconds, prepareManjuVideo } from '../src/manjuVideo.ts';

const model = { id: 'public-id', model_id: MANJU_DEFAULT_MODEL, name: 'Seedance 2.0 · 720P · 线路01', product_type: 'video', price: 0.91, pricing_unit: 'per_task', price_version: 'price-1', seconds: 10, duration_options: [4,5,6,7,8,9,10,11,12,13,14,15], accepted_ratios: ['16:9','9:16'], ratio: '16:9', capabilities: { image_reference: true, max_images: 10, max_total_references: 10 } };
const service = { baseUrl: 'https://example.test/open-api/v1', apiKey: 'fixture-key', model: MANJU_DEFAULT_MODEL, videoApiFormat: 'manju', manjuModels: [model] };

test('model capabilities govern duration, including 30-second and discrete models', () => {
  assert.deepEqual(manjuDurationOptions({ ...model, duration_options: [30] }), [30]);
  assert.equal(manjuStoryboardSeconds('# 总时长30s', '', { ...model, duration_options: [30] }), '30');
  assert.equal(manjuStoryboardSeconds('# 总时长8s', '', { ...model, duration_options: [5,10,15] }), '10');
  assert.throws(() => manjuStoryboardSeconds('# 总时长8s', '8', { ...model, duration_options: [5,10,15] }));
  assert.throws(() => manjuStoryboardSeconds('# 总时长16s', '', model));
  assert.throws(() => manjuStoryboardSeconds('# 总时长8s', '', undefined), /刷新模型/);
  assert.equal(manjuPrice(model, 15), '¥0.91 / 次');
  assert.equal(manjuPrice({ ...model, price: 0.1001, pricing_unit: 'per_second' }, 15), '¥1.5015 / 次');
  assert.equal(manjuPrompt('图片1是角色甲\n图片10是场景\n\n甲@图片1走进@图片10。'), '@Image1是角色甲\n@Image10是场景\n\n甲@Image1走进@Image10。');
});

test('preflight validates live capabilities, confirms price changes, and preserves recovery IDs', async () => {
  global.window = { confirm: () => { throw Error('unchanged quote should not prompt'); } };
  let currentModel = structuredClone(model), calls = 0;
  mockIPC(command => { assert.equal(command, 'manju_model_detail'); calls++; return currentModel; });
  try {
    const input = { prompt: '甲@图片1挥手', referenceImages: ['data:image/png;base64,AA=='] };
    const result = await prepareManjuVideo(service, input);
    assert.equal(result.seconds, '10'); assert.equal(result.aspectRatio, '16:9'); assert.equal(result.priceVersion, 'price-1');
    assert.equal(result.prompt, '甲@Image1挥手'); assert.match(result.requestId, /^[\da-f-]{36}$/);
    assert.notEqual((await prepareManjuVideo(service, input)).requestId, result.requestId);
    await assert.rejects(prepareManjuVideo(service, { ...input, seconds: '30' }), /时长/);
    await assert.rejects(prepareManjuVideo(service, { ...input, aspectRatio: '1:1' }), /比例/);
    await assert.rejects(prepareManjuVideo(service, { ...input, referenceImages: Array(11).fill('img') }), /10 张/);
    currentModel = { ...model, price: 1.17, price_version: 'price-2' };
    let confirmed = '';
    window.confirm = message => { confirmed = message; return false; };
    await assert.rejects(prepareManjuVideo(service, input), /取消/);
    assert.match(confirmed, /1.17/);
    window.confirm = () => true;
    assert.equal((await prepareManjuVideo(service, input)).priceVersion, 'price-2');
    const before = calls;
    const recovery = { requestId: result.requestId, manjuResume: true };
    assert.deepEqual(await prepareManjuVideo(service, recovery), recovery);
    assert.equal(calls, before);
  } finally { clearMocks(); delete global.window; }
});
