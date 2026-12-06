import assert from "node:assert/strict";
import test from "node:test";
import { removeVideoTrack, restoreVideoClipAudio } from "../src/timelineTracks.ts";

test("restoring video audio preserves independently edited detached clips and other video properties", () => {
  const timeline = { assetIds: ["video", "other"],
    videoClipPlacements: { video: { start: 2, track: 0, duration: 4, reverse: true, volumeDb: -6, audioDetached: true }, other: { start: 8, track: 0, audioDetached: true } },
    audioAssetIds: ["detached"], audioClipPlacements: { detached: { start: 10, track: 2, duration: 2, sourceStart: 1, volumeDb: -12 } },
    clipSourceAssetIds: { detached: "saved-wav" }, audioTrackSettings: { 2: { muted: true } } };
  const original = structuredClone(timeline);
  const restored = { ...timeline, ...restoreVideoClipAudio(timeline, "video") };
  assert.deepEqual(restored, { ...original, videoClipPlacements: { ...original.videoClipPlacements, video: { ...original.videoClipPlacements.video, audioDetached: false } } });
  assert.equal(restored.audioClipPlacements, timeline.audioClipPlacements);
  assert.deepEqual(timeline, original);
  assert.equal(restoreVideoClipAudio(restored, "video"), null);
});

test("removing an empty middle track shifts clips, settings, and solo target", () => {
  const result = removeVideoTrack({
    assetIds: ["main", "upper"],
    videoClipPlacements: { main: { start: 0, track: 0 }, upper: { start: 4, track: 2 } },
    videoTrackSettings: { 1: { locked: true }, 2: { muted: true } },
    videoSoloTrack: 2,
  }, 1, 3);
  assert.deepEqual(result?.removedAssetIds, []);
  assert.deepEqual(result?.changes.assetIds, ["main", "upper"]);
  assert.deepEqual(result?.changes.videoClipPlacements?.upper, { start: 4, track: 1 });
  assert.deepEqual(result?.changes.videoTrackSettings, { 1: { muted: true } });
  assert.equal(result?.changes.videoSoloTrack, 1);
  assert.equal(result?.changes.videoTrackCount, 2);
});

test("removing an occupied track drops its timeline clips and clears its solo target", () => {
  const result = removeVideoTrack({
    assetIds: ["main", "middle", "upper"],
    videoClipPlacements: { middle: { start: 3, track: 1 }, upper: { start: 5, track: 2 } },
    videoTrackSettings: { 1: { hidden: true }, 2: { muted: true } },
    videoSoloTrack: 1,
  }, 1, 3);
  assert.deepEqual(result?.removedAssetIds, ["middle"]);
  assert.deepEqual(result?.changes.assetIds, ["main", "upper"]);
  assert.equal(result?.changes.videoClipPlacements?.middle, undefined);
  assert.deepEqual(result?.changes.videoClipPlacements?.upper, { start: 5, track: 1 });
  assert.deepEqual(result?.changes.videoTrackSettings, { 1: { muted: true } });
  assert.equal(result?.changes.videoSoloTrack, null);
});

test("the main track and temporary new track cannot be removed", () => {
  const timeline = { assetIds: ["main"] };
  assert.equal(removeVideoTrack(timeline, 0, 2), null);
  assert.equal(removeVideoTrack(timeline, 2, 2), null);
});

test("removing a track only removes its clip instance when a source is reused", () => {
  const result = removeVideoTrack({
    assetIds: ["clip-one", "clip-two"],
    clipSourceAssetIds: { "clip-one": "source-video", "clip-two": "source-video" },
    videoClipPlacements: { "clip-one": { start: 0, track: 0 }, "clip-two": { start: 4, track: 1 } },
  }, 1, 2);
  assert.deepEqual(result?.removedAssetIds, ["clip-two"]);
  assert.deepEqual(result?.changes.assetIds, ["clip-one"]);
  assert.deepEqual(result?.changes.videoClipPlacements, { "clip-one": { start: 0, track: 0 } });
});
