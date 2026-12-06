import assert from "node:assert/strict";
import test from "node:test";
import { editPropertyPanel } from "../src/editPropertyPanel.ts";

test("no selection has no active property panel", () => {
  assert.equal(editPropertyPanel([]), null);
});

test("videos and images use the video property panel", () => {
  assert.equal(editPropertyPanel(["video"]), "video");
  assert.equal(editPropertyPanel(["image"]), "video");
  assert.equal(editPropertyPanel(["video", "image"]), "video");
});

test("audio clips use the audio property panel", () => {
  assert.equal(editPropertyPanel(["audio"]), "audio");
  assert.equal(editPropertyPanel(["audio", "audio"]), "audio");
});

test("text clips use the text property panel", () => {
  assert.equal(editPropertyPanel(["text"]), "text");
});

test("selections spanning multiple panel types are mixed", () => {
  assert.equal(editPropertyPanel(["video", "audio"]), "mixed");
  assert.equal(editPropertyPanel(["image", "text"]), "mixed");
  assert.equal(editPropertyPanel(["audio", "text", "video"]), "mixed");
});
