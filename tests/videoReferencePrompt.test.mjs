import assert from "node:assert/strict";
import test from "node:test";
import { videoReferencePrompt } from "../src/videoReferencePrompt.ts";

test("video reference mappings follow sent image order and preserve the original prompt", () => {
  const prompt = "# 【镜号05｜总时长13s】\n陆青禾走进药圃。";
  const result = videoReferencePrompt(prompt, [
    "角色·陆青禾",
    "角色·苏木晴",
    "角色·赵石川",
    "角色·三名五灵村少年群像",
    "场景·五灵村西侧药圃",
  ]);
  assert.match(result, /图片1是角色·陆青禾\n图片2是角色·苏木晴\n图片3是角色·赵石川\n图片4是角色·三名五灵村少年群像\n图片5是场景·五灵村西侧药圃/);
  assert.ok(result.endsWith("陆青禾@图片1走进药圃。"));
});

test("generated mapping blocks are replaced instead of duplicated", () => {
  const once = videoReferencePrompt("原始提示词", ["角色·陆青禾", "场景·药圃"]);
  const twice = videoReferencePrompt(once, ["角色·苏木晴", "场景·五灵村西侧药圃"]);
  assert.equal((twice.match(/图片1是/g) ?? []).length, 1);
  assert.equal(twice.includes("参考图对应关系："), false);
  assert.equal(twice.includes("请按上述对应关系"), false);
  assert.match(twice, /图片1是角色·苏木晴\n图片2是场景·五灵村西侧药圃/);
  assert.ok(twice.endsWith("原始提示词"));
});

test("a single reference only needs a mapping when its subject is named", () => {
  assert.equal(videoReferencePrompt("让人物挥手", ["角色·苏木晴"]), "让人物挥手");
  assert.equal(videoReferencePrompt("苏木晴挥手", ["苏木晴"]), "图片1是苏木晴\n\n苏木晴@图片1挥手");
  assert.equal(videoReferencePrompt("苏木晴挥手", ["角色·苏木晴"]), "图片1是角色·苏木晴\n\n苏木晴@图片1挥手");
  assert.equal(videoReferencePrompt("苏木晴挥手", ["苏木晴.png"]), "图片1是苏木晴.png\n\n苏木晴@图片1挥手");
});

test("reference markers are added to visual text without changing dialogue or duplicating markers", () => {
  const prompt = "陆长生举起五色纸灯，手持枣木杖。陆长生说：“五色纸灯在这里。”";
  const result = videoReferencePrompt(prompt, ["道具·五色纸灯", "道具·枣木杖", "角色·陆长生"]);
  assert.ok(result.includes("陆长生@图片3举起五色纸灯@图片1，手持枣木杖@图片2。"));
  assert.ok(result.includes("陆长生@图片3说：“五色纸灯在这里。”"));
  assert.equal(videoReferencePrompt(result, ["道具·五色纸灯", "道具·枣木杖", "角色·陆长生"]), result);
});

test("longer subjects, existing markers, ambiguous names and punctuation are handled conservatively", () => {
  const result = videoReferencePrompt("五色纸灯与纸灯；纸灯@图片2；纸灯@图片二；灯(红)；五色灯。", ["道具·纸灯", "道具·五色纸灯", "道具·灯(红)"]);
  assert.ok(result.endsWith("五色纸灯@图片2与纸灯@图片1；纸灯@图片2；纸灯@图片二；灯(红)@图片3；五色灯。"));
  assert.ok(videoReferencePrompt("陆长生举灯", ["角色·陆长生", "陆长生.png"]).endsWith("陆长生举灯"));
});

test("quoted dialogue is unchanged and original input remains reusable", () => {
  const prompt = '陆长生说："陆长生看五色纸灯"；「陆长生」；『五色纸灯』。';
  const names = ["角色·陆长生", "道具·五色纸灯"];
  assert.ok(videoReferencePrompt(prompt, names).endsWith('陆长生@图片1说："陆长生看五色纸灯"；「陆长生」；『五色纸灯』。'));
  assert.ok(videoReferencePrompt(prompt, [...names].reverse()).includes("陆长生@图片2说"));
  assert.equal(prompt, '陆长生说："陆长生看五色纸灯"；「陆长生」；『五色纸灯』。');
});

test("legacy generated instructions are cleaned when references change or disappear", () => {
  const legacy = "参考图对应关系：\n图1：角色·陆青禾\n请按上述对应关系使用参考图，角色外观参考对应图片，动作与剧情遵循下方分镜提示词。\n\n原始提示词";
  assert.equal(videoReferencePrompt(legacy, []), "原始提示词");
  assert.equal(videoReferencePrompt(legacy, ["苏木晴", "药圃"]), "图片1是苏木晴\n图片2是药圃\n\n原始提示词");
  const current = videoReferencePrompt("原始提示词", ["苏木晴", "药圃"]);
  assert.equal(videoReferencePrompt(current, ["苏木晴"]), "原始提示词");
  assert.equal(videoReferencePrompt(current, []), "原始提示词");
});

test("empty names are normalized and no references leave prompts unchanged", () => {
  assert.equal(videoReferencePrompt("原始提示词", []), "原始提示词");
  assert.match(videoReferencePrompt("原始提示词", ["自定义\n图片.png", ""]), /图片1是自定义 图片.png\n图片2是参考图片/);
});

test("old mapping headers and inline markers migrate without duplication or changing dialogue", () => {
  const old = '图1是角色·陆长生\n图2是道具·枣木杖\n\n陆长生@图1手持枣木杖@图2，说：“枣木杖@图2”。';
  const names = ["角色·陆长生", "道具·枣木杖"];
  const expected = '图片1是角色·陆长生\n图片2是道具·枣木杖\n\n陆长生@图片1手持枣木杖@图片2，说：“枣木杖@图2”。';
  assert.equal(videoReferencePrompt(old, names), expected);
  assert.equal(videoReferencePrompt(expected, names), expected);
  assert.equal(videoReferencePrompt("陆长生@图一站立", names).endsWith("陆长生@图片一站立"), true);
});
test("storyboard prefix precedes reference mapping and leaves subject names in the prefix unchanged", () => {
  const result = videoReferencePrompt("# 【段落01｜总时长9s】\n陆青铭站在药圃。", ["角色·陆青铭", "场景·药圃", "姿势参考"], 1, "  国漫电影3DCG风格，陆青铭保持统一造型。  ");
  assert.ok(result.startsWith("国漫电影3DCG风格，陆青铭保持统一造型。\n\n图片1是角色·陆青铭\n图片2是场景·药圃\n图片3是按剧情发展"));
  assert.ok(result.endsWith("# 【段落01｜总时长9s】\n陆青铭@图片1站在药圃@图片2。"));
  assert.equal(videoReferencePrompt("分镜正文", [], 0, "风格要求"), "风格要求\n\n分镜正文");
});
