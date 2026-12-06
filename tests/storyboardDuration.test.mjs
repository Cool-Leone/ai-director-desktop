import assert from "node:assert/strict";
import test from "node:test";
import { storyboardPromptMaximumSeconds, storyboardVideoSeconds } from "../src/storyboardDuration.ts";

test("all video paths read explicit totals outside the heading and keep heading totals first", () => {
  for (const parse of [storyboardVideoSeconds]) {
    for (const total of ["总时长10s", "总时长10秒", "总时长：１０秒", "总时长 10 S"]) {
      const prompt = `【修改后分镜提示词｜镜号04｜接饼·识毒·囚车内·日】\n${total}｜人物：沈青梧、帘外婆子（主体为0S）\n场景背景：日间囚车内。\n0–3s：近景\n3–10s：远景`;
      assert.equal(Number(parse(prompt)), 10);
      assert.equal(Number(parse(`【镜号04｜30–42s】\n本镜${total}。\n0–3s：近景`)), 10);
    }
    assert.equal(Number(parse("【镜号04｜总时长12s】\n总时长10秒")), 12);
    assert.throws(() => parse("【镜号04｜总时长几秒】\n总时长10秒"));
    assert.throws(() => parse("【镜号04｜30–42s】\n总时长多少秒"));
    for (const total of ["总时长0秒", "总时长0s"]) assert.throws(() => parse(`【镜号04】\n${total}`));
  }
});

test("auto reads each shot total independently, rather than internal cut times", () => {
  assert.equal(storyboardVideoSeconds("# 【段落01｜0–9s｜总时长9s｜开场·药圃劳作】\n0–2s｜远景\n2–4s｜特写\n4–6s｜近景\n6–9s｜近景"), "9");
  assert.equal(storyboardVideoSeconds("【修改后分镜提示词，唯一改写来源】\n# 【镜号01｜0–10s｜总时长10s｜药圃内·日】\n0–3s｜远景\n3–10s｜近景"), "10");
  assert.equal(storyboardVideoSeconds("# 【段落02｜9–18s｜总时长9s｜村口】"), "9");
  assert.equal(storyboardVideoSeconds("# 【段落01｜0–12s｜总时长12s｜开场】\n0–3s｜远景\n3–5s｜特写"), "12");
  assert.equal(storyboardVideoSeconds("# 【段落02｜12–25s｜总时长13s｜村口】\n12–14s｜特写"), "13");
  assert.equal(storyboardVideoSeconds("\n## 【段落03｜总时长：１５秒｜村口】"), "15");
});

test("falls back to the header range when the total is absent", () => {
  for (const separator of ["-", "–", "—", "~", "～", "至"]) {
    assert.equal(storyboardVideoSeconds(`## 【段落02｜12${separator}25s｜村口】`), "13");
  }
  assert.equal(storyboardVideoSeconds("# 【段落02｜12秒–25秒｜村口】"), "13");
});

test("manual duration overrides the prompt and can be reverted to auto", () => {
  const prompt = "# 【段落01｜总时长12s】";
  assert.equal(storyboardVideoSeconds(prompt, "8"), "8");
  assert.equal(storyboardVideoSeconds(prompt, ""), "12");
  assert.equal(storyboardVideoSeconds("无时长", "15"), "15");
});

test("rejects missing, malformed, fractional and unsupported durations", () => {
  for (const prompt of ["", "# 分镜\n0–3s｜远景\n3–12s｜特写", "# 总时长几s｜0–12s", "# 总时长0s", "# 总时长3s", "# 总时长31s", "# 总时长12.5s", "# 【25–12s】"]) {
    assert.throws(() => storyboardVideoSeconds(prompt));
  }
  assert.throws(() => storyboardVideoSeconds("# 总时长12s", "3"));
});

test("the prompt ceiling is 30 seconds while each video path keeps its own maximum", () => {
  assert.equal(storyboardVideoSeconds("# 总时长16s"), "16");
  assert.equal(storyboardVideoSeconds("# 总时长30s"), "30");
  assert.throws(() => storyboardVideoSeconds("# 总时长16s", "", 4, 15), /超出当前视频服务的 15 秒上限/);
  assert.equal(storyboardVideoSeconds("# 总时长15s", "", 4, 15), "15");
  assert.equal(storyboardPromptMaximumSeconds, 30);
});
