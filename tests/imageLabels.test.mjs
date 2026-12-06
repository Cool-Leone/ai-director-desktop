import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/imageEditing.ts'], bundle: true, format: 'esm', write: false });
const { appendImageOperation, nextImageLabelNumber, drawImageOperation } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const label = (number, style = 'outline') => ({ kind: 'label', number, style, point: { x: 20, y: 20 }, color: '#ef4444', size: 30 });

test('label numbering follows history, survives serialization and can be reset', () => {
  let doc = { sourceId: 'source', copyId: 'copy', operations: [], cursor: 0 };
  assert.equal(nextImageLabelNumber(doc), 1);
  doc = appendImageOperation(doc, label(1));
  doc = appendImageOperation(doc, label(2, 'filled'));
  assert.equal(nextImageLabelNumber(JSON.parse(JSON.stringify(doc))), 3);
  doc = { ...doc, cursor: 1 };
  assert.equal(nextImageLabelNumber(doc), 2);
  doc = appendImageOperation(doc, label(2));
  doc = appendImageOperation(doc, { kind: 'resetLabels' });
  assert.equal(nextImageLabelNumber(doc), 1);
  assert.equal(nextImageLabelNumber({ ...doc, cursor: doc.cursor - 1 }), 3);
  doc = appendImageOperation(doc, label(1));
  assert.equal(nextImageLabelNumber(JSON.parse(JSON.stringify(doc))), 2);
});

test('label styles draw a circle and a centered number', () => {
  for (const style of ['outline', 'filled']) {
    const calls = [];
    const ctx = Object.fromEntries(['save', 'restore', 'beginPath', 'arc', 'stroke', 'fill', 'fillText'].map(name => [name, (...args) => calls.push([name, ...args])]));
    drawImageOperation(ctx, label(12, style));
    assert.ok(calls.some(call => call[0] === 'arc'));
    assert.ok(calls.some(call => call[0] === (style === 'filled' ? 'fill' : 'stroke')));
    assert.ok(calls.some(call => call[0] === 'fillText' && call[1] === '12'));
  }
});
