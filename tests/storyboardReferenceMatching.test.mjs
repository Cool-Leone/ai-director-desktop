import assert from 'node:assert/strict';
import test from 'node:test';
import { storyboardMentionsAsset } from '../src/storyboardReferenceMatching.ts';

test('a shot mentioning the three village boys matches their group portrait', () => {
  const prompt = '36–38s｜特写·俯视·固定｜三名五灵村少年笑出声；陆青禾握紧陶壶。';
  for (const name of ['三名五灵村少年', '三名五灵村少年群像', '三名五灵村少年群像图']) {
    assert.equal(storyboardMentionsAsset(prompt, { name, category: 'character' }), true);
  }
  assert.equal(storyboardMentionsAsset(prompt, { name: '两百余名五灵村居民群像', category: 'character' }), false);
  assert.equal(storyboardMentionsAsset(prompt, { name: '陆青禾', category: 'character' }), true);
});

test('group aliases retain count, place and role and do not guess synonyms', () => {
  const asset = { name: '三名五灵村少年群像', category: 'character' };
  for (const prompt of ['十三名五灵村少年围观', '两名五灵村少年笑出声', '三名五行村少年笑出声', '三名五灵村居民笑出声', '五灵村少年笑出声']) {
    assert.equal(storyboardMentionsAsset(prompt, asset), false, prompt);
  }
  assert.equal(storyboardMentionsAsset('十三名五灵村少年围观；三名五灵村少年笑出声', asset), true);
  assert.equal(storyboardMentionsAsset('１３名村民', { name: '3名村民群像', category: 'character' }), false);
});

test('names and nicknames remain normalized and English names respect word boundaries', () => {
  assert.equal(storyboardMentionsAsset('三名五灵村少年笑出声', { name: '村中少年', nickname: '三名五灵村少年群像图', category: 'character' }), true);
  assert.equal(storyboardMentionsAsset('ＡＬＥＸ enters.', { name: 'Alex', category: 'character' }), true);
  assert.equal(storyboardMentionsAsset('Alexander enters.', { name: 'Alex', category: 'character' }), false);
  assert.equal(storyboardMentionsAsset('五灵村西侧药圃夜景', { name: '五灵村西侧药圃', category: 'scene' }), true);
  assert.equal(storyboardMentionsAsset('三名五灵村少年', { name: '三名五灵村少年群像', category: 'scene' }), false);
  assert.equal(storyboardMentionsAsset('陆青禾', { name: '陆青禾', category: 'audio' }), false);
  assert.equal(storyboardMentionsAsset('众少年', { name: '群像图', category: 'character' }), false);
});
