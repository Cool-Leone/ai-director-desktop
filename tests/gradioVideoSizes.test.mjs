import assert from "node:assert/strict";
import test from "node:test";
import { gradioVideoSizeByResolution, gradioVideoMaxPixels, gradioVideoRequestSettings, normalizeGradioVideoSettings } from "../src/gradioVideoSizes.ts";

const resolutions = ["auto", "480p", "720p", "1080p"];
const fixedSampling = { steps: 6, engine: "selflift", lowresScale: 0.5, transitionStep: 5 };

test("fixed MiniMax tiers stay 32-aligned, within the area limit, and near their ratio", () => {
  for (const [ratio, tiers] of Object.entries(gradioVideoSizeByResolution)) {
    const [w, h] = ratio.split(":").map(Number);
    for (const resolution of resolutions) {
      const { width, height } = tiers[resolution];
      assert.equal(width % 32, 0);
      assert.equal(height % 32, 0);
      assert.ok(width * height <= gradioVideoMaxPixels);
      assert.ok(width >= 32 && height >= 32);
      assert.ok(Math.abs((width / height) / (w / h) - 1) < 0.03, `${ratio} ${resolution} ratio drift`);
    }
  }
});

test("16:9 auto and 720p use the agreed fixed pixels", () => {
  assert.deepEqual(gradioVideoSizeByResolution["16:9"].auto, { width: 960, height: 544 });
  assert.deepEqual(gradioVideoSizeByResolution["16:9"]["720p"], { width: 1344, height: 768 });
  assert.deepEqual(gradioVideoSizeByResolution["9:16"].auto, { width: 544, height: 960 });
  assert.deepEqual(gradioVideoSizeByResolution["21:9"]["720p"], { width: 1536, height: 672 });
});

test("saved legacy sampling values are ignored and every request uses the fixed recipe", () => {
  const settings = normalizeGradioVideoSettings("21:9", 6, 2, "continuum", 0.75, 9);
  assert.deepEqual(settings, { ratio: "21:9", sizeIndex: 1, ...fixedSampling });

  assert.deepEqual(gradioVideoRequestSettings("gradio-minimax-h3", settings, "auto"), {
    aspectRatio: "21:9", width: 1120, height: 480, ...fixedSampling,
  });
  assert.deepEqual(gradioVideoRequestSettings("gradio-minimax-h3", settings, "480p"), {
    aspectRatio: "21:9", width: 992, height: 416, ...fixedSampling,
  });
  assert.deepEqual(gradioVideoRequestSettings("gradio-minimax-h3", settings, "720p"), {
    aspectRatio: "21:9", width: 1536, height: 672, ...fixedSampling,
  });
  assert.deepEqual(gradioVideoRequestSettings("openai-video", settings, "auto"), {});
});

test("auto ratio falls back to the 16:9 auto recipe", () => {
  const settings = normalizeGradioVideoSettings("3:4");
  assert.deepEqual(gradioVideoRequestSettings("gradio-minimax-h3", settings, "auto"), {
    aspectRatio: "16:9", width: 960, height: 544, ...fixedSampling,
  });
  assert.deepEqual(gradioVideoRequestSettings("gradio-minimax-h3", settings, "720p"), {
    aspectRatio: "16:9", width: 1344, height: 768, ...fixedSampling,
  });
});
