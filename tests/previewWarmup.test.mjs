import assert from "node:assert/strict";
import test from "node:test";
import { previewHandoffTime, upcomingPreviewClipIds, warmAudioClipIds } from "../src/previewWarmup.ts";

test("preview warms only the next two clips while the current clip finishes", () => {
  const clips = [
    { id: "current", start: 0, duration: 10 },
    { id: "overlap", start: 8, duration: 4 },
    { id: "next", start: 12, duration: 5 },
    { id: "later", start: 20, duration: 5 },
  ];
  assert.deepEqual(upcomingPreviewClipIds(clips, "current", 0), []);
  assert.deepEqual(upcomingPreviewClipIds(clips, "current", 9.5), ["overlap", "next"]);
  assert.deepEqual(upcomingPreviewClipIds(clips, "current", 10.5), ["overlap", "next"]);
});

test("audio warmup keeps overlapping active clips and bounds future clips", () => {
  const clips = [
    { id: "a", start: 0, duration: 10 },
    { id: "b", start: 3, duration: 8 },
    { id: "c", start: 6, duration: 4 },
    { id: "d", start: 7, duration: 4 },
    { id: "far", start: 20, duration: 4 },
  ];
  assert.deepEqual([...warmAudioClipIds(clips, 5)], ["a", "b", "c", "d"]);
  assert.deepEqual([...warmAudioClipIds(clips, 11)], []);
});

test("adjacent clips reuse the warmed first frame only within one frame of the boundary", () => {
  assert.equal(previewHandoffTime(14, 14, 14.02, 25), 14);
  assert.equal(previewHandoffTime(14, 14, 14.1, 25), 14.1);
  assert.equal(previewHandoffTime(14, 13.98, 14.01, 25), 14.01);
});
