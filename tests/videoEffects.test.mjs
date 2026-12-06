import assert from "node:assert/strict";
import test from "node:test";
import { setVideoFadeShortcut, upsertVideoEffectKeyframe, videoEffectKeyframeAtTime, videoEffectValuesAtTime, videoEffectsAtTime } from "../src/videoEffects.ts";

test("video fades use the selected edge color and clip-local time", () => {
  const effects = { opacity: 50, fadeInColor: "white", fadeInDuration: 2, fadeOutColor: "black", fadeOutDuration: 3 };
  assert.deepEqual(videoEffectsAtTime(effects, 0, 10), { opacity: 0.5, color: "white", amount: 1 });
  assert.deepEqual(videoEffectsAtTime(effects, 1, 10), { opacity: 0.5, color: "white", amount: 0.5 });
  assert.deepEqual(videoEffectsAtTime(effects, 5, 10), { opacity: 0.5, color: null, amount: 0 });
  assert.deepEqual(videoEffectsAtTime(effects, 10, 10), { opacity: 0.5, color: "black", amount: 1 });
});

test("missing effects leave the source fully visible", () => {
  assert.deepEqual(videoEffectsAtTime(undefined, 0, 5), { opacity: 1, color: null, amount: 0 });
});

test("effect values interpolate numeric channels and switch colors at their own keyframes", () => {
  const effects = { opacity: 100, fadeInColor: "white", fadeInDuration: 2, effectKeyframes: [
    { time: 2, effects: { opacity: 50, fadeInColor: "black", fadeInDuration: 4 } },
    { time: 4, effects: { opacity: 0 } },
  ] };
  assert.equal(videoEffectsAtTime(effects, 1, 6).opacity, 0.75);
  assert.equal(videoEffectsAtTime(effects, 1, 6).color, "white");
  assert.ok(Math.abs(videoEffectsAtTime(effects, 1, 6).amount - 2 / 3) < 1e-10);
  assert.deepEqual(videoEffectsAtTime(effects, 2, 6), { opacity: 0.5, color: "black", amount: 0.5 });
  assert.equal(videoEffectValuesAtTime(effects, 3, 6).opacity, 25);
  assert.equal(videoEffectValuesAtTime(effects, 5, 6).opacity, 0);
});

test("effect keyframes merge independent channels and preserve an explicit no-color value", () => {
  const opacity = upsertVideoEffectKeyframe([], 1, { opacity: 75 });
  const merged = upsertVideoEffectKeyframe(opacity, 1, { fadeOutColor: null });
  assert.deepEqual(videoEffectKeyframeAtTime(merged, 1)?.effects, { opacity: 75, fadeOutColor: null });
  assert.equal(videoEffectValuesAtTime({ fadeOutColor: "white", fadeOutDuration: 2, effectKeyframes: merged }, 1, 5).fadeOutColor, null);
});

test("fade shortcuts use a half-second default and preserve duration when changing color", () => {
  const enabled = setVideoFadeShortcut(undefined, 4, "in", "white");
  assert.equal(enabled.fadeInDuration, 0.5);
  const changed = setVideoFadeShortcut({ ...enabled, fadeInDuration: 1.25 }, 4, "in", "black");
  assert.equal(changed.fadeInDuration, 1.25);
  assert.equal(changed.fadeInColor, "black");
  assert.deepEqual(setVideoFadeShortcut(changed, 4, "in", null), { ...changed, fadeInColor: null, fadeInDuration: 0 });
});

test("fade shortcuts replace only their own keyframed channels", () => {
  const effects = { fadeInColor: "white", fadeInDuration: 1, fadeOutColor: "black", fadeOutDuration: 1,
    effectKeyframes: [
      { time: 1, effects: { opacity: 50, fadeInColor: "black", fadeInDuration: 2 } },
      { time: 2, effects: { fadeOutDuration: 1.5, fadeInColor: null } },
      { time: 3, effects: { fadeInDuration: 0.5 } },
    ] };
  const result = setVideoFadeShortcut(effects, 4, "in", "black");
  assert.equal(result.fadeInDuration, 1);
  assert.deepEqual(result.effectKeyframes, [
    { time: 1, effects: { opacity: 50 } },
    { time: 2, effects: { fadeOutDuration: 1.5 } },
  ]);
  assert.equal(videoEffectValuesAtTime(result, 2, 4).fadeInColor, "black");
  assert.ok(Math.abs(setVideoFadeShortcut({ fadeOutColor: "black", fadeOutDuration: 0.9 }, 1, "in", "white").fadeInDuration - 0.1) < 1e-10);
});
