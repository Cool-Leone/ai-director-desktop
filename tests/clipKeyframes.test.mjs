import assert from "node:assert/strict";
import test from "node:test";
import { clipKeyframePatch, interpolateClipTransform, pasteClipKeyframes, upsertClipKeyframe, visibleClipKeyframes } from "../src/clipKeyframes.ts";

test("fit survives interpolation and preserves legacy keyframed composition", () => {
  const canvas = { width: 720, height: 1280 };
  const frames = [{ time: 1, transform: { scale: 1.5 } }];
  assert.equal(interpolateClipTransform(undefined, undefined, 0, 3, canvas).fit, "cover");
  assert.equal(interpolateClipTransform(undefined, frames, 0.5, 3, canvas).fit, "contain");
  const result = interpolateClipTransform({ fit: "cover", positionUnit: "px", x: 12, y: 8 }, frames, 0.5, 3, canvas);
  assert.equal(result.fit, "cover");
  assert.equal(result.scaleX, 1.25);
  assert.equal(result.x, 12);
});

test("keyframes outside the clip cannot affect playback or appear on the timeline", () => {
  const keyframes = [
    { time: 9.32, scale: 1 },
    { time: 9.6, scale: 1.59 },
    { time: 18.2, scale: 1 },
  ];
  assert.deepEqual(visibleClipKeyframes(keyframes, 14.44), keyframes.slice(0, 2));
  assert.equal(visibleClipKeyframes(keyframes, 14.44).at(-1).scale, 1.59);
});

test("pasted keyframes keep clip-local time when the clip moves", () => {
  const original = [{ time: 9.6, scale: 1.59 }, { time: 18.2, scale: 1 }];
  assert.deepEqual(pasteClipKeyframes(original, 14.44, (time) => Math.round(time * 25) / 25), [{ time: 9.6, scale: 1.59 }]);
});

test("individual channels interpolate independently while legacy full frames remain compatible", () => {
  const frames = upsertClipKeyframe([{ time: 0, transform: { scaleX: 1, scaleY: 1, x: 0, y: 0, rotation: 0 } }], 1, { scaleX: 2 });
  const transform = interpolateClipTransform({ x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 }, frames, 1, 3, { width: 1920, height: 1080 });
  assert.equal(transform.scaleX, 2);
  assert.equal(transform.scaleY, 1);
  assert.equal(transform.x, 0);
});

test("linked scale keys both dimensions; unlinked controls stay independent", () => {
  const transform = { scaleX: 1.5, scaleY: 1.2, x: 20, y: 30, rotation: 15, linked: true, positionUnit: "px" };
  assert.deepEqual(clipKeyframePatch(transform, ["scaleX"]), { scaleX: 1.5, scaleY: 1.2 });
  assert.deepEqual(clipKeyframePatch({ ...transform, linked: false }, ["scaleX"]), { scaleX: 1.5 });
  assert.deepEqual(clipKeyframePatch(transform, ["x"]), { x: 20, positionUnit: "px" });
  assert.deepEqual(clipKeyframePatch(transform, ["rotation"]), { rotation: 15 });
});
