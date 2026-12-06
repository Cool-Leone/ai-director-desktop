import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/infiniteCanvasFlow.ts'], bundle: true, write: false, platform: 'node', format: 'esm' });
const { referenceCanvasToFlow, mergeReferenceFlowPositions, canConnectCanvasNodes, resolveCanvasNodePrompt, canvasVideoImageInputs, canvasSegmentsNear, organizeReferenceCanvas, cloneCanvasItems } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

test('organize lays out connected nodes in layers and separates unconnected nodes using measured sizes', () => {
  const canvas = { items: [
    { id: 'a', x: 10, y: 10 }, { id: 'b', type: 'image-generation', x: 20, y: 20, referenceIds: ['a'] },
    { id: 'c', type: 'video-generation', x: 30, y: 30, inputNodeIds: ['b'] },
    { id: 'd', type: 'text', x: 40, y: 40 }, { id: 'e', type: 'text', x: 50, y: 50 },
    { id: 'missing', x: 1000, y: 1000 },
  ], view: { x: 3, y: 4, zoom: 1 } };
  const sizes = new Map([['a', { width: 100, height: 120, sourceY: 50 }], ['b', { width: 400, height: 500, targetY: 160, sourceY: 160 }], ['c', { width: 300, height: 200, targetY: 100 }], ['d', { width: 200, height: 150 }], ['e', { width: 200, height: 150 }]]);
  const result = organizeReferenceCanvas(canvas, new Set(['a']), new Set(['a']), sizes);
  const [a, b, c, d, e, missing] = result.items;
  assert.ok(b.x >= a.x + 100 && c.x >= b.x + 400);
  assert.equal(a.y + 50, b.y + 160);
  assert.equal(b.y + 160, c.y + 100);
  assert.ok(d.y >= b.y + 500 && e.y === d.y && e.x >= d.x + 200);
  assert.deepEqual(b.referenceIds, ['a']);
  assert.deepEqual(c.inputNodeIds, ['b']);
  assert.deepEqual(missing, canvas.items[5]);
  assert.deepEqual(result.view, canvas.view);
  assert.deepEqual(organizeReferenceCanvas(result, new Set(['a']), new Set(['a']), sizes).items, result.items);
});

test('flow conversion preserves unavailable assets and existing project metadata', () => {
  const canvas = {
    items: [{ id: 'a', x: 10, y: 20, scale: 1.3 }, { id: 'missing', x: 300, y: 400 }, { id: 'b', x: -5, y: 30 }],
    view: { x: 7, y: 8, zoom: .75 }, hiddenIds: ['hidden'], updatedAt: 42,
  };
  const flow = referenceCanvasToFlow(canvas, new Set(['a', 'b']));
  assert.deepEqual(flow.nodes.map(node => node.id), ['a', 'b']);
  assert.deepEqual(flow.nodes[0].data, { assetId: 'a', scale: 1.3 });
  assert.equal(flow.nodes[1].data.scale, 1);
  flow.nodes[0].position = { x: 90, y: 100 };
  const result = mergeReferenceFlowPositions(canvas, flow.nodes, { x: 4, y: 5, zoom: 2 });
  assert.deepEqual(result.items, [{ id: 'a', x: 90, y: 100, scale: 1.3 }, canvas.items[1], canvas.items[2]]);
  assert.deepEqual(result.view, { x: 4, y: 5, zoom: 2 });
  assert.deepEqual(result.hiddenIds, ['hidden']);
  assert.equal(result.updatedAt, 42);
  assert.equal(canvas.items[0].x, 10);
});



test('node connections persist, reject cycles, and resolve live text', () => {
  const text = { id: 't', type: 'text', x: 0, y: 0, text: '画一只猫' };
  const image = { id: 'i', type: 'image-generation', x: 1, y: 0, inputNodeIds: ['t'] };
  const video = { id: 'v', type: 'video-generation', x: 2, y: 0, inputNodeIds: ['i'], referenceIds: ['a'] };
  const canvas = { items: [text, image, video, { id: 'a', x: 0, y: 1 }], view: { x: 0, y: 0, zoom: 1 } };
  assert.deepEqual(referenceCanvasToFlow(canvas, new Set(['a']), new Set(['a'])).edges.map(e => e.id).sort(), ['node:i:v', 'node:t:i', 'reference:a:v']);
  assert.equal(canConnectCanvasNodes(canvas, 'v', 't'), false);
  assert.equal(canConnectCanvasNodes(canvas, 't', 'v'), true);
  assert.equal(canConnectCanvasNodes(canvas, 't', 'i'), false);
  assert.equal(resolveCanvasNodePrompt(canvas, image, '水彩'), '画一只猫\n\n水彩');
  assert.throws(() => resolveCanvasNodePrompt(canvas, video, ''), /尚未生成结果/);
  assert.throws(() => resolveCanvasNodePrompt(canvas, video, '', true), /尚未生成结果/);
  image.generatedImagePath = 'result.png';
  assert.throws(() => resolveCanvasNodePrompt(canvas, video, ''), /尚不支持/);
  assert.equal(resolveCanvasNodePrompt(canvas, video, '动作', true), '动作');
  assert.deepEqual(canvasVideoImageInputs(canvas, video), [{ id: 'i', name: '图片节点', path: 'result.png' }]);
  image.generatedImagePath = 'new.png';
  assert.equal(canvasVideoImageInputs(canvas, video)[0].path, 'new.png');
  video.inputNodeIds = [];
  assert.deepEqual(canvasVideoImageInputs(canvas, video), []);
  text.text = '';
  assert.throws(() => resolveCanvasNodePrompt(canvas, image, ''), /为空/);
});


test('screen-space cut intersections cover crossings, endpoints and near misses', () => {
  const p = (x, y) => ({ x, y });
  assert.equal(canvasSegmentsNear(p(0, 0), p(10, 10), p(0, 10), p(10, 0)), true);
  assert.equal(canvasSegmentsNear(p(0, 0), p(10, 0), p(10, 0), p(20, 0)), true);
  assert.equal(canvasSegmentsNear(p(0, 0), p(10, 0), p(0, 3), p(10, 3)), true);
  assert.equal(canvasSegmentsNear(p(0, 0), p(10, 0), p(0, 6), p(10, 6)), false);
  assert.equal(canvasSegmentsNear(p(0, 0), p(0, 0), p(5, 0), p(10, 0)), false);
});


test('audio generation accepts asset connections without allowing cycles or duplicates', () => {
  const canvas = { items: [{ id: 'asset', x: 0, y: 0 }, { id: 'audio', type: 'audio-generation', x: 1, y: 0 }, { id: 'other', type: 'audio-generation', x: 2, y: 0, inputNodeIds: ['audio'] }], view: { x: 0, y: 0, zoom: 1 } };
  assert.equal(canConnectCanvasNodes(canvas, 'asset', 'audio'), true);
  assert.equal(canConnectCanvasNodes(canvas, 'other', 'audio'), false);
  canvas.items[1].inputNodeIds = ['asset'];
  assert.equal(canConnectCanvasNodes(canvas, 'asset', 'audio'), false);
});


test('cloning copies settings and internal connections but not outputs or external node links', () => {
  const items = [
    { id: 'a', x: 0, y: 0 },
    { id: 't', type: 'text', x: 5, y: 10, text: 'hello', inputNodeIds: ['a', 'outside'] },
    { id: 'g', type: 'image-generation', x: 15, y: 20, prompt: 'test', referenceIds: ['a', 'outside'], inputNodeIds: ['t'], generatedImagePath: 'result.png', generatedVideoHistory: [{path:'old',createdAt:1}], musicAudioPath:'old.wav' },
  ];
  let i = 0; const copy = cloneCanvasItems(items, {x: 40, y: 30}, () => String(++i));
  assert.equal(copy[0].assetId, 'a');
  assert.deepEqual(copy[1].inputNodeIds, [copy[0].id]);
  assert.deepEqual(copy[2].inputNodeIds, [copy[1].id]);
  assert.deepEqual(copy[2].referenceIds, ['a', 'outside']);
  assert.deepEqual(copy[2].referenceNodeIds, {a: copy[0].id});
  assert.equal(copy[2].generatedImagePath, undefined); assert.equal(copy[2].generatedVideoHistory, undefined); assert.equal(copy[2].musicAudioPath, undefined);
  assert.equal(copy[2].prompt, 'test'); assert.equal(copy[2].x, 55);
  const flow = referenceCanvasToFlow({items: [...items, ...copy], view:{x:0,y:0,zoom:1}}, new Set(['a']), new Set(['a']));
  assert.ok(flow.edges.some(edge => edge.source === copy[0].id && edge.target === copy[2].id));
});
