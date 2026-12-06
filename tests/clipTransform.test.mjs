import assert from "node:assert/strict";
import test from "node:test";
import { changeClipScale, clipRotationHandle, defaultClipTransform, draggedClipRotation, normalizeClipTransform, pointInRotatedFrame, previewDeltaToProject, projectPositionToPreview, rotatePoint, scaleClipTransform } from "../src/clipTransform.ts";

test("new clips start at 100% with linked scaling", () => {
  assert.deepEqual(normalizeClipTransform(), defaultClipTransform);
});

test("legacy single-scale clips preserve size and position", () => {
  assert.deepEqual(normalizeClipTransform({ scale: 1.5, x: 10, y: -20 }, { width: 1920, height: 1080 }), { ...defaultClipTransform, fit: "contain", scaleX: 1.5, scaleY: 1.5, x: 192, y: -216 });
});

test("independent scaling changes only the selected dimension", () => {
  const transform = { ...defaultClipTransform, linked: false };
  assert.deepEqual(changeClipScale(transform, "scaleX", 2), { ...transform, scaleX: 2 });
  assert.deepEqual(changeClipScale(transform, "scaleY", 0.5), { ...transform, scaleY: 0.5 });
});

test("linked edits preserve the existing width-height ratio in either direction", () => {
  const transform = { ...defaultClipTransform, scaleX: 2, scaleY: 1 };
  assert.deepEqual(changeClipScale(transform, "scaleX", 3), { ...transform, scaleX: 3, scaleY: 1.5 });
  assert.deepEqual(changeClipScale(transform, "scaleY", 1.5), { ...transform, scaleX: 3, scaleY: 1.5 });
});

test("enabling the link preserves the stretched shape", () => {
  const transform = normalizeClipTransform({ scaleX: 2, scaleY: 0.5, linked: false, x: 3, y: 4 });
  assert.deepEqual(normalizeClipTransform({ ...transform, linked: true }), { ...transform, linked: true });
});

test("corner resizing and wheel zoom preserve proportions even with link off", () => {
  const transform = { ...defaultClipTransform, scaleX: 2, scaleY: 1, linked: false };
  assert.deepEqual(scaleClipTransform(transform, 1.5), { ...transform, scaleX: 3, scaleY: 1.5 });
});

test("both scale limits preserve proportions when linked", () => {
  const transform = { ...defaultClipTransform, scaleX: 2, scaleY: 1 };
  assert.deepEqual(changeClipScale(transform, "scaleY", 4), { ...transform, scaleX: 4, scaleY: 2 });
  assert.deepEqual(scaleClipTransform(transform, 0), { ...transform, scaleX: 0.5, scaleY: 0.25 });
});

test("invalid values cannot corrupt saved transforms", () => {
  assert.deepEqual(normalizeClipTransform({ scaleX: Infinity, scaleY: -3, x: NaN, y: Infinity }), { ...defaultClipTransform, fit: "contain", scaleY: 0.25 });
  assert.deepEqual(changeClipScale(defaultClipTransform, "scaleX", NaN), defaultClipTransform);
  assert.deepEqual(scaleClipTransform(defaultClipTransform, NaN), defaultClipTransform);
});

test("legacy percentages convert to project pixels using the actual resolution", () => {
  const converted = normalizeClipTransform({ x: -4.7, y: 2.5 }, { width: 2560, height: 1440 });
  assert.equal(converted.x, -120);
  assert.equal(converted.y, 36);
  assert.equal(converted.positionUnit, "px");
});

test("pixel positions are integer values and cannot be converted twice", () => {
  const converted = normalizeClipTransform({ positionUnit: "px", x: 1.4, y: -2.7 });
  assert.equal(converted.x, 1);
  assert.equal(converted.y, -3);
  assert.deepEqual(normalizeClipTransform(converted, { width: 3840, height: 2160 }), converted);
});

test("one project pixel scales with preview size, not the window resolution", () => {
  const canvas = { width: 1920, height: 1080 };
  assert.deepEqual(projectPositionToPreview({ x: 1, y: -1 }, canvas, canvas), { x: 1, y: -1 });
  assert.deepEqual(projectPositionToPreview({ x: 1, y: -1 }, canvas, { width: 960, height: 540 }), { x: 0.5, y: -0.5 });
  assert.deepEqual(projectPositionToPreview({ x: 192, y: 108 }, canvas, { width: 480, height: 270 }), { x: 48, y: 27 });
});

test("preview dragging accounts for project resolution and view zoom", () => {
  const canvas = { width: 1920, height: 1080 };
  const preview = { width: 960, height: 540 };
  assert.deepEqual(previewDeltaToProject({ x: 10, y: -20 }, canvas, preview, 1), { x: 20, y: -40 });
  assert.deepEqual(previewDeltaToProject({ x: 10, y: -20 }, canvas, preview, 2), { x: 10, y: -20 });
  const position = { x: 125, y: -48 };
  const delta = projectPositionToPreview(position, canvas, preview);
  const restored = previewDeltaToProject(delta, canvas, preview, 1);
  assert.ok(Math.abs(restored.x - position.x) < 1e-10);
  assert.ok(Math.abs(restored.y - position.y) < 1e-10);
});

test("a collapsed preview cannot produce invalid drag positions", () => {
  assert.deepEqual(previewDeltaToProject({ x: 20, y: 20 }, { width: 1920, height: 1080 }, { width: 0, height: 0 }, 1), { x: 0, y: 0 });
});

test("old clips start unrotated and new angles are integer degrees", () => {
  assert.equal(normalizeClipTransform({ x: 0, y: 0 }).rotation, 0);
  assert.equal(normalizeClipTransform({ x: 0, y: 0, rotation: 45.3 }).rotation, 45);
  assert.equal(normalizeClipTransform({ x: 0, y: 0, rotation: -90.8 }).rotation, -91);
  assert.equal(normalizeClipTransform({ x: 0, y: 0, rotation: Infinity }).rotation, 0);
});

test("horizontal rotation dragging changes one degree per two screen pixels", () => {
  assert.equal(draggedClipRotation(0, 90), 45);
  assert.equal(draggedClipRotation(0, -180), -90);
  assert.equal(draggedClipRotation(45, 20), 55);
  assert.equal(draggedClipRotation(45, 0), 45);
  assert.ok(Number.isInteger(draggedClipRotation(0, 7.5)));
});

test("clockwise rotation and inverse rotation keep handle geometry consistent", () => {
  const point = rotatePoint({ x: 40, y: 20 }, 90);
  assert.ok(Math.abs(point.x + 20) < 1e-10);
  assert.ok(Math.abs(point.y - 40) < 1e-10);
  const restored = rotatePoint(point, -90);
  assert.ok(Math.abs(restored.x - 40) < 1e-10);
  assert.ok(Math.abs(restored.y - 20) < 1e-10);
});

test("hit testing follows the rotated rectangle instead of its old bounds", () => {
  const frame = { centerX: 100, centerY: 100, width: 80, height: 40, rotation: 90 };
  assert.equal(pointInRotatedFrame({ x: 100, y: 130 }, frame), true);
  assert.equal(pointInRotatedFrame({ x: 130, y: 100 }, frame), false);
  const rotated = rotatePoint({ x: 35, y: 15 }, 45);
  assert.equal(pointInRotatedFrame({ x: 100 + rotated.x, y: 100 + rotated.y }, { ...frame, rotation: 45 }), true);
});

test("rotation changes preserve position and non-uniform scale", () => {
  const transform = { ...defaultClipTransform, scaleX: 2, scaleY: 0.5, x: 10, y: -20 };
  assert.deepEqual(normalizeClipTransform({ ...transform, rotation: 90 }), { ...transform, rotation: 90 });
  assert.equal(scaleClipTransform({ ...transform, rotation: 90 }, 1.5).rotation, 90);
});

test("the rotation handle stays below the frame and remains reachable near the panel edge", () => {
  const frame = { centerX: 100, centerY: 100, width: 80, height: 40, rotation: 0 };
  const handle = clipRotationHandle(frame, { width: 300, height: 300 });
  assert.equal(handle.x, 100);
  assert.equal(handle.y, 152);
  assert.equal(handle.lineTop, 120);
  assert.equal(handle.lineHeight, 20);
  const clamped = clipRotationHandle({ ...frame, centerY: 290, rotation: 45 }, { width: 300, height: 300 });
  assert.equal(clamped.y, 284);
  assert.equal(clamped.lineHeight, 0);
});
