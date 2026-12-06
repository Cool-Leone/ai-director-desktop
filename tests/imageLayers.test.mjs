import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/imageEditing.ts'], bundle: true, format: 'esm', write: false });
const { appendImageOperation, imageLayers, renderImageEdits } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const stroke = color => ({ kind: 'brush', points: [{ x: 1, y: 1 }, { x: 3, y: 3 }], color, width: 2 });

test('text changes preserve the original operation and support undo and redo', () => {
  const original = { kind: 'text', point: { x: 5, y: 8 }, text: 'before', color: '#f00', size: 20 };
  let doc = { sourceId: 'source', copyId: 'copy', operations: [], cursor: 0 };
  doc = appendImageOperation(doc, original);
  doc = appendImageOperation(doc, { kind: 'layerChange', target: 0, text: 'after' });
  assert.equal(imageLayers(doc.operations)[0].operation.text, 'after');
  assert.equal(imageLayers(doc.operations.slice(0, 1))[0].operation.text, 'before');
  assert.equal(imageLayers(JSON.parse(JSON.stringify(doc)).operations)[0].operation.text, 'after');
  assert.equal(original.text, 'before');
});

test('layer edits survive serialization, undo, redo and history branches', () => {
  let doc = { sourceId: 'source', copyId: 'copy', operations: [], cursor: 0 };
  for (const operation of [stroke('#f00'), stroke('#00f'), { kind: 'layerChange', target: 0, order: 'up' }, { kind: 'layerChange', target: 0, visible: false, opacity: 0.4, dx: 4, dy: -2 }]) doc = appendImageOperation(doc, operation);
  assert.deepEqual(imageLayers(JSON.parse(JSON.stringify(doc)).operations).map(({ id, visible, opacity, dx, dy }) => ({ id, visible, opacity, dx, dy })), [
    { id: 1, visible: true, opacity: 1, dx: 0, dy: 0 }, { id: 0, visible: false, opacity: 0.4, dx: 4, dy: -2 },
  ]);
  assert.equal(imageLayers(doc.operations.slice(0, doc.cursor - 1))[1].visible, true);
  doc = appendImageOperation({ ...doc, cursor: doc.cursor - 1 }, { kind: 'layerChange', target: 1, deleted: true });
  assert.deepEqual(imageLayers(doc.operations).map(layer => layer.id), [0]);
});

test('destructive canvas operations flatten prior layers and start a new segment', () => {
  const operations = [stroke('#f00'), { kind: 'layerChange', target: 0, visible: false }, { kind: 'crop', x: 0, y: 0, width: 4, height: 4 }, stroke('#00f')];
  assert.deepEqual(imageLayers(operations).map(layer => layer.id), [3]);
  const calls = [];
  const context = () => ({ save() {}, restore() {}, translate() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() { calls.push(this.strokeStyle); }, drawImage() {} });
  const originalDocument = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: context }) };
  try { renderImageEdits({ naturalWidth: 8, naturalHeight: 8 }, operations); } finally { globalThis.document = originalDocument; }
  assert.deepEqual(calls, ['#00f']);
});
