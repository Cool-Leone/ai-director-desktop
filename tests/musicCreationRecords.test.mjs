import assert from 'node:assert/strict';
import test from 'node:test';
import { recoverMusicDraft, recoverMusicAssetRecords } from '../src/musicCreationRecords.ts';

const draft = { mode: 'song', prompt: '钢琴，温柔女声', lyrics: '[Intro]\n[Verse 1]\n少年走过山岗\n[Chorus 1]\n希望在前方\n[Outro]', audioPath: '' };
const asset = { id: 'music-one', kind: 'audio', url: 'D:/project/song.flac', prompt: draft.prompt };
const conversation = [
  { musicRequestId: 'request-one', musicDraft: draft },
  { musicRequestId: 'request-one', generatedAudio: { id: asset.id, path: asset.url, requestId: 'request-one' } },
];

test('recovers the original lyrics from a matching output and request in an archived conversation', () => {
  const assets = [asset];
  const recovered = recoverMusicAssetRecords(assets, [[], conversation]);
  assert.deepEqual(recovered[0].musicDraft, draft);
  assert.notEqual(recovered, assets);
  assert.notEqual(recovered[0].musicDraft, draft);
  assert.equal(assets[0].musicDraft, undefined);
  assert.equal(recoverMusicAssetRecords(recovered, [conversation]), recovered);
});

test('preserves the asset snapshot even after conversations change or disappear', () => {
  const recorded = { ...asset, musicDraft: { ...draft } };
  assert.equal(recoverMusicDraft(recorded, []), recorded.musicDraft);
  assert.equal(recoverMusicDraft(recorded, [[{ ...conversation[0], musicDraft: { ...draft, lyrics: '后来的歌词' } }, conversation[1]]]), recorded.musicDraft);
});

test('prefers an exact output id and refuses ambiguous paths or style-only matches', () => {
  const other = [{ musicRequestId: 'other', musicDraft: { ...draft, lyrics: '另一首歌' } }, { generatedAudio: { id: 'other', path: asset.url, requestId: 'other' } }];
  assert.deepEqual(recoverMusicDraft(asset, [conversation, other]), draft);
  assert.equal(recoverMusicDraft({ ...asset, id: 'unknown' }, [conversation, other]), undefined);
  assert.equal(recoverMusicDraft({ ...asset, id: 'unknown', url: 'D:/other.flac' }, [conversation]), undefined);
  assert.equal(recoverMusicDraft(asset, [[conversation[1]]]), undefined);
  assert.equal(recoverMusicDraft(asset, [[{ musicDraft: draft, musicRequestId: 'unrelated' }, conversation[1]]]), undefined);
});

test('recovers a snapshot stored with the result and preserves cover source and line breaks', () => {
  const cover = { ...draft, mode: 'cover', audioPath: 'D:\\music\\原曲.wav' };
  assert.deepEqual(recoverMusicDraft(asset, [[{ generatedAudio: { id: asset.id, path: asset.url, draft: cover } }]]), cover);
  assert.deepEqual(recoverMusicDraft({ ...asset, id: 'old-id', url: 'd:\\PROJECT\\song.flac' }, [conversation]), draft);
});

test('does not change unrelated media or invent missing lyrics', () => {
  const items = [{ ...asset, kind: 'image' }, { ...asset, id: 'imported', url: 'D:/import.flac' }];
  assert.equal(recoverMusicAssetRecords(items, [conversation]), items);
  assert.equal(recoverMusicDraft(asset, [[{ ...conversation[0], musicDraft: { mode: 'song', prompt: '', lyrics: null } }, conversation[1]]]), undefined);
});
