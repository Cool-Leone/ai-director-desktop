import assert from "node:assert/strict";
import test from "node:test";
import { storyboardImageContinuity, storyboardImagePrompt } from "../src/storyboardImageRequest.ts";

test("continuity uses the immediately previous row's selected images in selection order", () => {
  const shots = [{ id: "a", prompt: "上一镜", imageAssetIds: ["new", "one", "two"], poseReferenceAssetIds: ["two", "one", "deleted", "unrelated"] }, { id: "b", prompt: "本镜" }];
  const assets = ["new", "one", "two", "deleted", "unrelated"].map(id => ({ id, kind: "image", url: id, localPath: id }));
  const result = storyboardImageContinuity(shots, "b", assets, ["deleted"]);
  assert.deepEqual(result.images.map(image => image.id), ["two", "one"]);
  assert.equal(result.prompt, "上一镜");
  assert.equal(result.shotNumber, "01");
  assert.equal(storyboardImageContinuity(shots, "a", assets), undefined);
  assert.equal(storyboardImageContinuity([shots[0], { ...shots[1], continuePreviousImage: false }], "b", assets), undefined);
  assert.deepEqual(storyboardImageContinuity([{ ...shots[0], poseReferenceAssetIds: [] }, shots[1]], "b", assets).images, []);
});

test("continuity separates previous context from the current shot and correctly maps uploaded images", () => {
  const result = storyboardImagePrompt("陆青铭站起。", ["角色·陆青铭", "上一镜连续性参考图1"], "国漫风格", { prompt: "陆青铭坐下。", shotNumber: "01", imageNumbers: [2] });
  assert.ok(result.startsWith("国漫风格\n\n图片1是角色·陆青铭\n图片2是上一镜连续性参考图1"));
  assert.ok(result.includes("上一镜勾选的分镜图为图片2"));
  assert.ok(result.includes("上一镜（第01镜）前情：\n陆青铭坐下。"));
  assert.ok(result.endsWith("本镜分镜提示词：\n\n陆青铭@图片1站起。"));
  const textOnly = storyboardImagePrompt("本镜", [], "", { prompt: "前情", shotNumber: "01", imageNumbers: [] });
  assert.ok(textOnly.includes("仅参考前情文字"));
});

test("image references map in upload order and preserve prefix and shot text", () => {
  const prompt = "苏木晴将止血草收入药篓。";
  const result = storyboardImagePrompt(prompt, ["角色·苏木晴", "道具·止血草", "道具·药篓"], "电影质感");
  assert.equal(result, "电影质感\n\n图片1是角色·苏木晴\n图片2是道具·止血草\n图片3是道具·药篓\n\n苏木晴@图片1将止血草@图片2收入药篓@图片3。");
});

test("text-only generation preserves the prompt without reference instructions", () => {
  const prompt = "五灵村药圃，黄昏";
  assert.equal(storyboardImagePrompt(prompt, []), prompt);
});

test("a single reference receives a mapping and names cannot inject extra lines", () => {
  const result = storyboardImagePrompt("提示词", ["场景·药圃\n黄昏"]);
  assert.ok(result.includes("图片1是场景·药圃 黄昏\n"));
});

test("prefix remains first without references and is not annotated", () => {
  assert.equal(storyboardImagePrompt("黄昏药圃", [], "电影质感"), "电影质感\n\n黄昏药圃");
  assert.ok(storyboardImagePrompt("陆青铭站在溪边", ["角色·陆青铭"], "陆青铭头顶标注姓名").startsWith("陆青铭头顶标注姓名\n\n图片1是角色·陆青铭"));
});

test("dialogue and existing markers are preserved without duplicate annotations", () => {
  const result = storyboardImagePrompt("陆青铭@图片1说：“苏木晴，过来。”苏木晴走近。", ["角色·陆青铭", "角色·苏木晴"]);
  assert.ok(result.endsWith("陆青铭@图片1说：“苏木晴，过来。”苏木晴@图片2走近。"));
});

test("old verbose mapping is removed before building the concise mapping", () => {
  const old = "参考图片对应关系（按上传顺序）：\n图片1：角色·陆青铭\n请使用对应参考图保持人物外观、场景和道具一致，画面内容遵循下方分镜提示词。\n\n陆青铭站在溪边。";
  assert.equal(storyboardImagePrompt(old, ["角色·陆青铭"], "电影质感"), "电影质感\n\n图片1是角色·陆青铭\n\n陆青铭@图片1站在溪边。");
});
