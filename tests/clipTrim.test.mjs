import assert from "node:assert/strict";
import test from "node:test";
import { calculateClipTrim } from "../src/clipTrim.ts";

test("right trimming limits video to its source frames and can restore them", () => {
  const base = { edge: "right", start: 0, duration: 10, frameRate: 25, sourceStartFrame: 0, sourceFrameCount: 250, fullSourceFrameCount: 250, sourceDuration: 10 };
  const shortened = calculateClipTrim({ ...base, desiredEdge: 5 });
  assert.deepEqual(shortened, { start: 0, duration: 5, sourceStartFrame: 0, sourceFrameCount: 125 });
  const restored = calculateClipTrim({ ...base, ...shortened, desiredEdge: 20, sourceDuration: 5 });
  assert.equal(restored.duration, 10);
  assert.equal(restored.sourceFrameCount, 250);
});

test("left trimming advances timeline and source while preserving the end", () => {
  const trimmed = calculateClipTrim({ edge: "left", start: 0, duration: 10, desiredEdge: 2, frameRate: 25, sourceStartFrame: 0, sourceFrameCount: 250, fullSourceFrameCount: 250, sourceDuration: 10 });
  assert.deepEqual(trimmed, { start: 2, duration: 8, sourceStartFrame: 50, sourceFrameCount: 200 });
  assert.equal(trimmed.start + trimmed.duration, 10);
});

test("audio cannot extend past its measured source and retains one frame", () => {
  const input = { edge: "right", start: 1, duration: 3, frameRate: 25, sourceStart: 2, fullSourceDuration: 5 };
  assert.equal(calculateClipTrim({ ...input, desiredEdge: 12 }).duration, 3);
  assert.equal(calculateClipTrim({ ...input, desiredEdge: 1 }).duration, 1 / 25);
});

test("trimmed video at another speed stays within the source", () => {
  const trimmed = calculateClipTrim({ edge: "right", start: 0, duration: 5, desiredEdge: 10, frameRate: 25, sourceStartFrame: 50, sourceFrameCount: 100, fullSourceFrameCount: 250, sourceDuration: 4 });
  assert.equal(trimmed.duration, 10);
  assert.equal(trimmed.sourceStartFrame, 50);
  assert.equal(trimmed.sourceFrameCount, 200);
});
