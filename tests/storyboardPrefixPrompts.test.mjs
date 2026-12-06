import assert from "node:assert/strict";
import test from "node:test";
import { storyboardGenerationPrefix } from "../src/storyboardPrefixPrompts.ts";
import { storyboardImagePrompt } from "../src/storyboardImageRequest.ts";
import { videoReferencePrompt } from "../src/videoReferencePrompt.ts";

test("existing image and formal video prefixes keep their original scope", () => {
  const settings = { storyboardImagePrefixPrompt: "原图片前置词", storyboardVideoPrefixPrompt: "正式视频前置词" };
  assert.equal(storyboardGenerationPrefix(settings, "image"), "原图片前置词");
  assert.equal(storyboardGenerationPrefix(settings, "video"), "正式视频前置词");
  assert.equal(storyboardGenerationPrefix(settings, "position-video"), "");
  assert.equal(storyboardGenerationPrefix(undefined, "image"), "");
});

test("image, position and formal video requests use only their own prefixes", () => {
  const settings = {
    storyboardSharedPrefixPrompt: "  共用画风  ",
    storyboardImagePrefixPrompt: " 分镜构图 ",
    storyboardPositionPrefixPrompt: " 站位调度 ",
    storyboardVideoPrefixPrompt: "正式镜头",
  };
  assert.equal(storyboardImagePrompt("本镜内容", [], storyboardGenerationPrefix(settings, "image")), "共用画风\n\n分镜构图\n\n本镜内容");
  assert.equal(videoReferencePrompt("本镜内容", [], 0, storyboardGenerationPrefix(settings, "position-video")), "共用画风\n\n站位调度\n\n本镜内容");
  assert.equal(videoReferencePrompt("本镜内容", [], 0, storyboardGenerationPrefix(settings, "video")), "正式镜头\n\n本镜内容");
  assert.equal(storyboardGenerationPrefix({ ...settings, storyboardPositionPrefixPrompt: "" }, "position-video"), "共用画风");
  assert.equal(storyboardGenerationPrefix({ ...settings, storyboardSharedPrefixPrompt: "" }, "image"), "分镜构图");
});
