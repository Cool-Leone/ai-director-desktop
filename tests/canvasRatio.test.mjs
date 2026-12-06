import assert from "node:assert/strict";
import test from "node:test";
import { canvasResolution, mediaFitSize, fitCanvasRatioWithin, nearestCanvasRatio } from "../src/canvasRatio.ts";

test("export presets use the short side for every canvas ratio", () => {
  for (const size of [720, 1080, 2160]) {
    assert.deepEqual(canvasResolution("9:16", size), { width: size, height: size / 9 * 16 });
    assert.deepEqual(canvasResolution("16:9", size), { width: size / 9 * 16, height: size });
    assert.deepEqual(canvasResolution("1:1", size), { width: size, height: size });
    assert.deepEqual(canvasResolution("4:3", size), { width: size / 3 * 4, height: size });
    assert.deepEqual(canvasResolution("21:9", size), { width: size / 9 * 21, height: size });
  }
});

test("736 by 1280 covers a portrait canvas with eight pixels cropped on each side", () => {
  assert.deepEqual(mediaFitSize({ width: 720, height: 1280 }, 736 / 1280), { width: 736, height: 1280 });
  assert.deepEqual(mediaFitSize({ width: 360, height: 640 }, 736 / 1280), { width: 368, height: 640 });
  const contained = mediaFitSize({ width: 720, height: 1280 }, 736 / 1280, "contain");
  assert.equal(contained.width, 720);
  assert.ok(contained.height < 1280);
});

test("matches standard landscape and portrait sources", () => {
  assert.equal(nearestCanvasRatio(1920, 1080), "16:9");
  assert.equal(nearestCanvasRatio(1080, 1920), "9:16");
});

test("chooses the closest available ratio for other sources", () => {
  assert.equal(nearestCanvasRatio(2048, 1080), "16:9");
  assert.equal(nearestCanvasRatio(2560, 1080), "21:9");
  assert.equal(nearestCanvasRatio(1200, 1000), "4:3");
});

test("ignores unavailable source dimensions", () => {
  assert.equal(nearestCanvasRatio(0, 1080), null);
  assert.equal(nearestCanvasRatio(Number.NaN, 1080), null);
});

test("preview cache uses the timeline canvas ratio within its size limit", () => {
  assert.deepEqual(fitCanvasRatioWithin(960, 960, "21:9"), { width: 960, height: 412 });
  assert.deepEqual(fitCanvasRatioWithin(960, 960, "9:16"), { width: 540, height: 960 });
});

test("project export and height presets preserve the canvas ratio with even dimensions", () => {
  assert.deepEqual(fitCanvasRatioWithin(1920, 1080, "21:9"), { width: 1920, height: 822 });
  assert.deepEqual(fitCanvasRatioWithin(Infinity, 720, "9:16"), { width: 406, height: 720 });
});
