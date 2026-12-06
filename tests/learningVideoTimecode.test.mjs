import assert from "node:assert/strict";
import test from "node:test";
import { learningVideoDurationTimecode, learningVideoTimecode, learningVideoSeekTime, learningVideoFrameTime } from "../src/learningVideoTimecode.ts";

test('duration timecodes subtract frame boundaries across seconds and minutes', () => {
  assert.equal(learningVideoDurationTimecode(0, 10.36, 25), '00:10:09');
  assert.equal(learningVideoDurationTimecode(48.16, 60, 25), '00:11:21');
  assert.equal(learningVideoDurationTimecode(10.36, 23.44, 25), '00:13:02');
  assert.equal(learningVideoDurationTimecode(0, 60, 25), '01:00:00');
  assert.equal(learningVideoDurationTimecode(2, 1, 25), '00:00:00');
});

test("learning timecodes show the current frame without advancing early", () => {
  for (const [seconds, expected] of [
    [0, "00:00:00"],
    [15.083, "00:15:01"],
    [23 / 24, "00:00:23"],
    [1, "00:01:00"],
    [59 + 23 / 24, "00:59:23"],
    [59.999, "00:59:23"],
    [3600, "60:00:00"],
  ]) assert.equal(learningVideoTimecode(seconds), expected);
});

test('source frame rates carry from their last frame to the next second',()=>{
  for(const fps of [24,25,30,50,60]) {
    assert.equal(learningVideoTimecode((fps-1)/fps,fps),`00:00:${fps-1}`);
    assert.equal(learningVideoTimecode(0.999,fps),`00:00:${fps-1}`);
    assert.equal(learningVideoTimecode(1,fps),'00:01:00');
    assert.equal(learningVideoTimecode(60,fps),'01:00:00');
    for(let frame=0;frame<fps*3;frame++) {
      const time=learningVideoSeekTime(frame/fps,fps);
      assert.equal(learningVideoTimecode(time,fps),learningVideoTimecode(frame/fps,fps));
    }
  }
  assert.equal(learningVideoTimecode(37.848005,25),'00:37:21');
  assert.equal(learningVideoTimecode(37.848005,24),'00:37:20');
});

test('clip offsets seek inside the intended frame after microsecond conversion',()=>{
  const local=learningVideoSeekTime(16.68-16.64,25);
  assert.ok(Math.floor(local*1e6)/1e6>=.04);
  assert.equal(learningVideoTimecode(local,25),'00:00:01');
  assert.equal(learningVideoSeekTime(.039,25),.039,'genuine positions before a frame boundary are preserved');
  assert.equal(learningVideoFrameTime(16.666666,24),400/24,'WebView rounding cannot place a cut boundary in the preceding shot');
  assert.equal(learningVideoFrameTime(16.665,24),16.665);
});
