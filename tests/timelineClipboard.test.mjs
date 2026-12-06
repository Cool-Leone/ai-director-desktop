import assert from "node:assert/strict";
import test from "node:test";
import { nextAvailableClipStart } from "../src/timelineClipboard.ts";

test("paste skips occupied time on the same track", () => {
  const clips = [{ start: 0, duration: 5 }, { start: 8, duration: 4 }];
  assert.equal(nextAvailableClipStart(0, 3, clips), 5);
  assert.equal(nextAvailableClipStart(4, 4, clips), 12);
});

test("paste keeps an open gap or a clip boundary", () => {
  const clips = [{ start: 0, duration: 5 }, { start: 10, duration: 4 }];
  assert.equal(nextAvailableClipStart(5, 4, clips), 5);
  assert.equal(nextAvailableClipStart(14, 4, clips), 14);
});
