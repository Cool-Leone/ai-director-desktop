import assert from 'node:assert/strict';
import test from 'node:test';
import { retainChatAssetOrigins } from '../src/chatAssetOrigins.ts';

const asset = (id, kind, url, extra = {}) => ({ id, kind, url, name: id, source: 'AI 生成', prompt: '', ...extra });
const chat = { activeChatId: 'current', messages: [
  { role: 'user', text: '生成雨夜场景', attachments: [{ path: 'D:/refs/input.png' }] },
  { role: 'assistant', text: '', generatedImages: ['D:/project/original.png'], generatedVideos: [{ localPath: 'D:/project/video.mp4', sourceUrl: 'https://cdn.test/Video.mp4' }], generatedAudio: { id: 'music-id', path: 'D:/project/music.wav' } },
], chatHistory: [{ id: 'old', title: '历史场景', messages: [
  { role: 'user', text: '生成山门' }, { role: 'assistant', text: '', generatedImages: ['https://cdn.test/Historic.png'] },
] }] };

test('matches recorded outputs across archives, Windows paths and history, excluding reference inputs and unrelated generations', () => {
  const assets = [asset('cached', 'image', 'thumb', { originalPath: 'd:\\PROJECT\\original.png' }), asset('video', 'video', 'https://cdn.test/Video.mp4'), asset('music-id', 'audio', 'thumb'),
    asset('old-image', 'image', 'thumb', { originUrl: 'https://cdn.test/Historic.png', prompt: '完整生成提示词' }), asset('input', 'image', 'D:/refs/input.png'), asset('other', 'image', 'https://cdn.test/historic.png'), asset('board', 'video', 'D:/project/board.mp4')];
  const result = retainChatAssetOrigins(assets, chat);
  assert.equal(result.length, assets.length);
  assert.deepEqual(result.slice(0, 3).map(item => item.chatOrigin), Array(3).fill({ sessionId: 'current', title: '生成雨夜场景' }));
  assert.deepEqual(result[3].chatOrigin, { sessionId: 'old', title: '历史场景' });
  assert.equal(result[3].prompt, '完整生成提示词');
  assert.equal(result[0].prompt, '生成雨夜场景');
  assert.ok(result.slice(4).every(item => !item.chatOrigin));
  assert.equal(retainChatAssetOrigins(result, chat), result);
});

test('retains provenance after history deletion and fills missing session IDs on old projects', () => {
  const assets = [asset('image', 'image', 'D:/project/original.png', { chatOrigin: { title: '旧标题' } })];
  const recovered = retainChatAssetOrigins(assets, chat);
  assert.equal(recovered[0].chatOrigin.sessionId, 'current');
  assert.equal(retainChatAssetOrigins(recovered, { messages: [], chatHistory: [] }), recovered);
});

test('late web video imports retain the originating chat, and storyboard tasks stay outside the chat category', () => {
  const assets = [asset('web', 'video', 'web.mp4'), asset('shot', 'video', 'shot.mp4')];
  const result = retainChatAssetOrigins(assets, chat, [{ chatSessionId: 'old', resultAssetId: 'web', title: '任务', prompt: '网页视频提示词' }, { resultAssetId: 'shot', title: '分镜任务', prompt: '分镜提示词' }]);
  assert.deepEqual(result[0].chatOrigin, { sessionId: 'old', title: '历史场景' });
  assert.equal(result[0].prompt, '网页视频提示词');
  assert.equal(result[1], assets[1]);
  const removed = retainChatAssetOrigins(assets, undefined, [{ chatSessionId: 'removed', resultAssetId: 'web', title: '已删除对话的任务', prompt: '雨夜' }]);
  assert.equal(removed[0].chatOrigin.sessionId, 'removed');
});

test('legacy chat audio retains its category when the original conversation is missing', () => {
  const assets = ['本地-YuE2 · 歌曲创作', '本地-YuE2 · 纯音乐', '本地-YuE2 · 歌曲翻唱', '火山音频 · 音频生成']
    .map((source, i) => asset(`music-${i}`, 'audio', `D:/project/music-${i}.wav`, { source }));
  const result = retainChatAssetOrigins(assets, { messages: [], chatHistory: [] });
  assert.ok(result.every(item => item.chatOrigin?.title === '音频生成对话'));
  assert.ok(result.every(item => !item.chatOrigin.sessionId));
  assert.equal(retainChatAssetOrigins(result), result);
  const withHistory = retainChatAssetOrigins([asset('music-id', 'audio', 'thumb', { source: '本地-YuE2 · 歌曲创作' })], chat);
  assert.equal(withHistory[0].chatOrigin.sessionId, 'current');
});

test('audio filenames, draft text, imported sources and unrelated audio do not establish chat provenance', () => {
  const assets = ['本地导入', '音频资产', '素材编辑', 'AI 分镜生成', '歌曲创作', '纯音乐', '音频生成'].map((source, i) =>
    asset(`audio-${i}`, 'audio', 'D:/project/歌曲创作.wav', { source, musicDraft: { mode: 'song' }, name: '歌曲创作' }));
  assert.equal(retainChatAssetOrigins(assets), assets);
});
