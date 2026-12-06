import assert from "node:assert/strict";
import test from "node:test";
import { alignClipDuration, alignTimelineTime, formatTimelineTimecode, matchedVideoDuration, matchedVideoFrameCount, matchedVideoSpeed, parseTimelineTimecode, remapTimelineFrameTime, retimeClipTime, timelineFrame, timelineTime, videoDurationAtSpeed, videoSpeedMultiplier } from "../src/timelineFrames.ts";

test("source duration lands on the selected timeline frame grid", () => {
  const sourceDuration = 361 / 24;
  assert.equal(timelineFrame(sourceDuration, 25), 376);
  assert.equal(alignClipDuration(sourceDuration, 25), 376 / 25);
  assert.equal(alignClipDuration(sourceDuration, 30), 451 / 30);
});

test("frame rate changes preserve time then align to the new frame grid", () => {
  const start = timelineTime(101, 24);
  const converted = alignTimelineTime(start, 25);
  assert.equal(timelineFrame(converted, 25), 105);
  assert.equal(converted, 105 / 25);
});

test("clips occupy at least one timeline frame", () => {
  assert.equal(alignClipDuration(0.01, 25), 1 / 25);
  assert.equal(timelineFrame(Number.NaN, 25), 0);
});

test("a video keeps its source frame count when the timeline frame rate changes", () => {
  const frames = matchedVideoFrameCount(360, 15, 24);
  assert.equal(matchedVideoDuration(frames, 24), 15);
  assert.equal(matchedVideoDuration(frames, 60), 6);
  assert.equal(matchedVideoSpeed(15, frames, 60), 2.5);
  assert.equal(matchedVideoFrameCount(undefined, 15, 24), 360);
  assert.equal(remapTimelineFrameTime(15, 24, 60), 6);
});

test("speed and duration use the timeline frame grid", () => {
  assert.equal(videoDurationAtSpeed(300, 2, 25), 6);
  assert.equal(videoSpeedMultiplier(300, 6, 25), 2);
  assert.equal(videoDurationAtSpeed(300, 1.5, 25), 8);
  assert.equal(retimeClipTime(3, 12, 6, 25), 1.52);
  assert.equal(retimeClipTime(12, 12, 6, 25), 6);
});

test("timecode input formats and parses timeline frames", () => {
  assert.equal(formatTimelineTimecode(15.375, 24), "00:00:15:09");
  assert.equal(formatTimelineTimecode(3661.5, 24), "01:01:01:12");
  assert.equal(parseTimelineTimecode("00:00:15:09", 24), 369);
  assert.equal(parseTimelineTimecode("00:15:09", 24), 369);
  assert.equal(parseTimelineTimecode("00:00:15:24", 24), null);
  assert.equal(parseTimelineTimecode("00:60:00:00", 24), null);
});
