import assert from 'node:assert/strict';
import test from 'node:test';
import { insertStoryboardSupplement, removeStoryboardSupplement, storyboardShotNumbers } from '../src/storyboardShots.ts';

const originals = () => [
  { id: 'one', prompt: 'original', referenceAssetIds: ['reference'], imageAssetId: 'image', videoAssetIds: ['video'] },
  { id: 'two', prompt: 'second' },
];

test('inserts complete independent shots at the end of their group and preserves original numbers', () => {
  const legacy = originals();
  let shots = insertStoryboardSupplement(legacy, 'one', 'a');
  shots = insertStoryboardSupplement(shots, 'one', 'b');
  shots = insertStoryboardSupplement(shots, 'a', 'c');
  shots = insertStoryboardSupplement(shots, 'two', 'two-a');
  assert.deepEqual(shots.map(shot => shot.id), ['one', 'a', 'b', 'c', 'two', 'two-a']);
  assert.deepEqual(storyboardShotNumbers(shots), ['01', '01a', '01b', '01c', '02', '02a']);
  const added = shots[1];
  assert.equal(added.prompt, '');
  assert.equal(added.parentShotId, 'one');
  assert.deepEqual(added.referenceAssetIds, ['reference']);
  assert.equal(added.imageAssetId, undefined);
  assert.equal(added.videoAssetIds, undefined);
  added.referenceAssetIds.push('another');
  assert.deepEqual(shots[0].referenceAssetIds, ['reference']);
  assert.deepEqual(legacy, originals());
});

test('save and restore preserve suffix reservations even after deleting all supplements', () => {
  let shots = insertStoryboardSupplement(originals(), 'one', 'a');
  shots = insertStoryboardSupplement(shots, 'one', 'b');
  shots = removeStoryboardSupplement(shots, 'a');
  assert.deepEqual(storyboardShotNumbers(shots), ['01', '01b', '02']);
  shots = removeStoryboardSupplement(shots, 'b');
  shots = JSON.parse(JSON.stringify(shots));
  shots = insertStoryboardSupplement(shots, 'one', 'c');
  assert.deepEqual(storyboardShotNumbers(shots), ['01', '01c', '02']);
  assert.deepEqual(removeStoryboardSupplement(shots, 'one'), shots);
});

test('inherits the clicked supplement references and continues past z without collisions', () => {
  let shots = originals();
  for (let i = 0; i < 26; i++) shots = insertStoryboardSupplement(shots, 'one', `extra-${i}`);
  shots[1] = { ...shots[1], referenceAssetIds: ['different'] };
  shots = insertStoryboardSupplement(shots, shots[1].id, 'extra-aa');
  assert.equal(shots[26].shotNumber, '01z');
  assert.equal(shots[27].shotNumber, '01aa');
  assert.deepEqual(shots[27].referenceAssetIds, ['different']);
  assert.equal(shots[28].shotNumber, '02');
  assert.equal(new Set(shots.map(shot => shot.shotNumber)).size, shots.length);
});
