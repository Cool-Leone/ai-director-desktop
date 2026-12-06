import assert from 'node:assert/strict';
import test from 'node:test';
import { storyboardSourceClip } from '../src/storyboardSourceRanges.ts';

const reference={path:'reference.mp4',originalPath:'reference.mp4',name:'reference',byteSize:1,duration:4,draftShots:[{index:1,start:0,end:1},{index:2,start:1,end:4}]};

test('stable source identity preserves bounds after prompt editing and for supplements',()=>{
  assert.deepEqual(storyboardSourceClip(reference,{id:'learning-shot:2:1:4',prompt:'手动修改提示词'}),{start:1,end:4});
  assert.deepEqual(storyboardSourceClip(reference,{id:'extra',parentShotId:'learning-shot:2:1:4',prompt:''}),{start:1,end:4});
});

test('legacy prompts use explicit source bounds, while stale identities never fall back to a different interval',()=>{
  assert.deepEqual(storyboardSourceClip(reference,{id:'legacy',prompt:'镜头 01｜总时长3s｜原片1.000–4.000s｜片段时长3秒'}),{start:1,end:4});
  assert.deepEqual(storyboardSourceClip(reference,{id:'legacy',prompt:'镜头 02｜1.000–4.000s\n动作'}),{start:1,end:4});
  for(const shot of [
    {id:'learning-shot:2:1:3',prompt:'镜头 02｜1–4s'},
    {id:'unlinked',shotNumber:'02',prompt:'近景，持续3秒'},
    {id:'invalid',prompt:'原片1–5s'},
    {id:'invalid',prompt:'原片4–1s'},
  ]) assert.equal(storyboardSourceClip(reference,shot),undefined);
  assert.equal(storyboardSourceClip(undefined,{id:'legacy',prompt:'原片1–4s'}),undefined);
});
