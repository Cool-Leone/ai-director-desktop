import test from 'node:test';
import assert from 'node:assert/strict';
import {archiveLearningVideos,referenceVideoAsset} from '../src/learningVideoAssets.ts';
test('archives project video copies once, matches Windows paths and preserves assets after reference removal',()=>{
  const video={path:'D:/project/assets/a.mp4',originalPath:'C:/source/a.mp4',name:'参考视频',byteSize:123};
  const assets=archiveLearningVideos([], [video]);
  assert.equal(assets.length,1);
  assert.equal(assets[0].localPath,video.path);
  assert.equal(assets[0].source,'参考视频导入');
  assert.equal(assets[0].byteSize,123);
  assert.equal(archiveLearningVideos(assets,[video]),assets);
  assert.equal(archiveLearningVideos(assets,[]),assets);
  const existing=[{...assets[0],id:'existing',localPath:'d:\\PROJECT\\assets\\a.mp4'}];
  assert.equal(archiveLearningVideos(existing,[video]),existing);
  assert.equal(referenceVideoAsset(existing,video).id,'existing');
});
test('archives video clips by actual path and keeps them after reference removal or retry',()=>{
  const video={path:'D:/project/assets/a.mp4',originalPath:'C:/source/a.mp4',name:'参考视频.mp4',byteSize:123,clips:[{shot:1,start:0,end:1,path:'D:/project/assets/clips/a-1.mp4',byteSize:50},{shot:2,start:1,end:2,path:'D:/project/assets/clips/a-2.mp4',byteSize:60}]};
  const assets=archiveLearningVideos([], [video]);
  assert.equal(assets.length,3);
  assert.equal(assets[1].kind,'video');
  assert.equal(assets[1].name,'参考视频_镜头001.mp4');
  assert.equal(assets[1].originalPath,video.clips[0].path);
  assert.equal(assets[1].sourceAssetId,assets[0].id);
  assert.equal(assets[2].byteSize,60);
  assert.equal(archiveLearningVideos(assets,[video]),assets);
  assert.equal(archiveLearningVideos(assets,[]),assets);
});
