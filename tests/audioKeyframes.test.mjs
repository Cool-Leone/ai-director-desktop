import assert from "node:assert/strict";
import test from "node:test";
import { audioFadeGainAtTime, audioGainAtTime, interpolateAudioParameters, upsertAudioKeyframe, visibleAudioKeyframes } from "../src/audioKeyframes.ts";

test("audio keyframes interpolate each parameter independently", () => {
  const frames = upsertAudioKeyframe(upsertAudioKeyframe([], 0, { volumeDb: -12 }), 2, { volumeDb: 0, fadeIn: 1 });
  const parameters = interpolateAudioParameters({ volumeDb: 0, fadeIn: 0, fadeOut: 0 }, frames, 1, 4);
  assert.equal(parameters.volumeDb, -6);
  assert.equal(parameters.fadeIn, 0.5);
});

test("audio fades clamp to clip duration and out of range frames are hidden", () => {
  assert.deepEqual(visibleAudioKeyframes([{ time: -1, volumeDb: 0 }, { time: 1, fadeIn: 9 }, { time: 4, fadeOut: 1 }], 3), [{ time: 1, fadeIn: 3 }]);
  assert.equal(audioGainAtTime({ volumeDb: 0, fadeIn: 2, fadeOut: 2 }, 1, 3), 0.5);
});

test("a one-second fade reveals the waveform from silence to full strength", () => {
  const parameters = { volumeDb: -6, fadeIn: 1, fadeOut: 0 };
  assert.equal(audioFadeGainAtTime(parameters, 0, 4), 0);
  assert.equal(audioFadeGainAtTime(parameters, 0.5, 4), 0.5);
  assert.equal(audioFadeGainAtTime(parameters, 1, 4), 1);
  assert.equal(audioGainAtTime(parameters, 0, 4), 0);
  assert.ok(Math.abs(audioGainAtTime(parameters, 1, 4) - 10 ** (-6 / 20)) < 1e-10);
});
