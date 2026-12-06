import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runStoryboardVideoBatch } from '../src/storyboardVideoBatch.ts';

test('video batches submit in order one second apart, cap at twenty and refill individual slots', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  const starts = [];
  const pending = new Map();
  let peak = 0;
  let completed = false;
  const batch = runStoryboardVideoBatch(Array.from({ length: 23 }, (_, i) => i), item => {
    starts.push({ item, time: Date.now() });
    return new Promise(resolve => {
      pending.set(item, () => { pending.delete(item); resolve(); });
      peak = Math.max(peak, pending.size);
    });
  }).then(() => { completed = true; });
  await setImmediate();
  assert.deepEqual(starts, [{ item: 0, time: 0 }]);
  for (let i = 1; i < 20; i++) {
    t.mock.timers.tick(999);
    await setImmediate();
    assert.equal(starts.length, i);
    t.mock.timers.tick(1);
    await setImmediate();
    assert.equal(starts.length, i + 1);
  }
  t.mock.timers.tick(10000);
  await setImmediate();
  assert.equal(starts.length, 20);
  assert.equal(pending.size, 20);

  // A later shot finishing first frees just one slot, without waiting for the first shot.
  pending.get(7)();
  await setImmediate();
  assert.deepEqual(starts.at(-1), { item: 20, time: 29000 });
  assert.equal(pending.size, 20);
  pending.get(2)();
  pending.get(15)();
  await setImmediate();
  assert.equal(starts.length, 21);
  for (const expected of [22, 23]) {
    t.mock.timers.tick(1000);
    await setImmediate();
    assert.equal(starts.length, expected);
  }
  assert.deepEqual(starts.map(start => start.item), Array.from({ length: 23 }, (_, i) => i));
  assert.ok(starts.slice(1).every((start, i) => start.time - starts[i].time >= 1000));
  assert.equal(peak, 20);
  assert.equal(completed, false);
  for (const finish of [...pending.values()]) finish();
  await batch;
  assert.equal(completed, true);
});

test('failed video jobs free their slots and the batch waits for remaining results', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  const started = [];
  let finishLast;
  const failure = new Error('provider failed');
  const batch = runStoryboardVideoBatch([0, 1, 2], async item => {
    started.push(item);
    if (item === 0) throw failure;
    if (item === 2) await new Promise(resolve => { finishLast = resolve; });
  });
  const rejected = assert.rejects(batch, error => error === failure);
  await setImmediate();
  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(1000);
    await setImmediate();
  }
  assert.deepEqual(started, [0, 1, 2]);
  finishLast();
  await rejected;
});
