import assert from 'node:assert/strict';
import test from 'node:test';
import { createProjectSaveController } from '../src/projectSaveController.ts';

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

test('coalesces rapid edits into the latest snapshot and flush waits for it', async () => {
  const firstWrite = deferred();
  const writes = [];
  const saver = createProjectSaveController(async snapshot => {
    writes.push(snapshot);
    if (writes.length === 1) await firstWrite.promise;
  }, () => {}, 10000);
  saver.update({ value: 1 });
  const flushing = saver.flush();
  await Promise.resolve();
  saver.update({ value: 2 });
  saver.update({ value: 3 });
  firstWrite.resolve();
  await flushing;
  assert.deepEqual(writes, [{ value: 1 }, { value: 3 }]);
  assert.equal(saver.dirty, false);
});

test('debounced edits issue one write and failed writes remain retryable', async () => {
  const writes = [];
  const states = [];
  let fail = true;
  const saver = createProjectSaveController(async snapshot => {
    writes.push(snapshot);
    if (fail) throw new Error('disk full');
  }, state => states.push(state), 15);
  saver.update(1);
  saver.update(2);
  await new Promise(resolve => setTimeout(resolve, 35));
  assert.deepEqual(writes, [2]);
  assert.ok(states.includes('error'));
  fail = false;
  await saver.flush();
  assert.deepEqual(writes, [2, 2]);
  assert.equal(saver.dirty, false);
});
