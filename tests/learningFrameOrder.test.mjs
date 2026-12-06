import assert from 'node:assert/strict';
import test from 'node:test';
import { numberedLearningFrames } from '../src/learningFrameOrder.ts';
import { learningShotRows } from '../src/learningShotRows.ts';

test('legacy capture numbering remains stable for saved documents', () => {
  const frames = [
    {shot:2,start:10,end:20,time:15,path:'b',supplemental:false},
    {shot:1,start:0,end:10,time:7,path:'extra',supplemental:true},
    {shot:1,start:0,end:10,time:3,path:'a',supplemental:false},
  ];
  assert.deepEqual(numberedLearningFrames(frames).map(f=>[f.path,f.shot]), [['a',1],['extra',2],['b',3]]);
  assert.deepEqual(frames.map(f=>f.shot),[2,1,1]);
});

test('shot rows use only video clips, sort by source time and preserve prompt keys', () => {
  const clips = [
    {shot:3,start:20,end:30,path:'c.mp4'},
    {shot:1,start:0,end:10,path:'a.mp4'},
    {shot:2,start:10,end:20,path:'b.mp4'},
  ];
  const rows = learningShotRows({clips,frames:[{shot:1,start:0,end:5,time:2,path:'old.jpg'}]});
  assert.deepEqual(rows.map(r=>r.number),['01','02','03']);
  assert.deepEqual(rows.map(r=>r.clip.path),['a.mp4','b.mp4','c.mp4']);
  assert.equal(rows[0].key,'1:0:10');
  const after = learningShotRows({clips:clips.filter(clip=>clip.path!=='b.mp4')});
  assert.deepEqual(after.map(r=>r.number),['01','02']);
  assert.deepEqual(after.map(r=>r.key),[rows[0].key,rows[2].key]);
  assert.deepEqual(learningShotRows({frames:[{path:'old.jpg'}]}),[]);
  assert.deepEqual(learningShotRows({clips:[],frames:[{path:'old.jpg'}]}),[]);
  assert.deepEqual(clips.map(clip=>clip.shot),[3,1,2]);
});

test('saved draft ranges take priority and reuse only matching generated clips', () => {
  const clips = [
    {shot:1,start:0,end:1,path:'first.mp4'},
    {shot:2,start:1,end:3,path:'outdated.mp4'},
  ];
  const draftShots = [{index:1,start:0,end:1},{index:2,start:1,end:2},{index:3,start:2,end:3}];
  const rows = learningShotRows({path:'source.mp4', clips, draftShots});
  assert.deepEqual(rows.map(row=>[row.number,row.start,row.end,row.clip?.path]), [
    ['01',0,1,'first.mp4'],['02',1,2,undefined],['03',2,3,undefined],
  ]);
  const rendered = learningShotRows({clips:draftShots.map(range=>({shot:range.index,start:range.start,end:range.end,path:'rendered.mp4'}))});
  assert.deepEqual(rows.map(row=>row.key),rendered.map(row=>row.key));
  assert.deepEqual(learningShotRows({clips,draftShots:[]}),[]);
});
