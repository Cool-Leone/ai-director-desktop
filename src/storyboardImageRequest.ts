import { annotateReferenceSubjects, cleanGeneratedReferenceBlocks } from "./videoReferencePrompt.ts";
import { storyboardShotNumbers, type StoryboardShot } from "./storyboardShots.ts";
import { storyboardVideoReferences } from "./storyboardVideoReferences.ts";

export function storyboardImageContinuity<T extends { id: string; kind: string; url: string; originalPath?: string; localPath?: string; thumbnailPath?: string }>(shots: readonly StoryboardShot[], shotId: string, assets: readonly T[], deletedIds: readonly string[] = []) {
  const index = shots.findIndex(shot => shot.id === shotId);
  if (index <= 0 || shots[index].continuePreviousImage === false) return undefined;
  const previous = shots[index - 1];
  return { prompt: previous.prompt, shotNumber: storyboardShotNumbers(shots)[index - 1], images: storyboardVideoReferences(previous, assets, deletedIds).poses };
}

export function storyboardImagePrompt(prompt: string, referenceNames: readonly string[], prefix = "", continuity?: { prompt: string; shotNumber: string; imageNumbers: number[] }) : string {
  const names = referenceNames.map(name => name.replace(/\s+/g, " ").trim() || "参考图片");
  const original = cleanGeneratedReferenceBlocks(prompt);
  const mapping = names.map((name, index) => `图片${index + 1}是${name}`).join("\n");
  const previous = continuity ? `连续性要求：上一镜仅作为前情和视觉设定参考，延续人物造型、场景布局和光影；以本镜剧情为准推进画面，避免直接复刻上一镜的构图和动作。${continuity.imageNumbers.length ? `上一镜勾选的分镜图为${continuity.imageNumbers.map(number => `图片${number}`).join("、")}，按此顺序参考。` : "上一镜未勾选可用图片，仅参考前情文字。"}\n\n上一镜（第${continuity.shotNumber}镜）前情：\n${cleanGeneratedReferenceBlocks(continuity.prompt)}` : "";
  return [prefix.trim(), mapping, previous, continuity ? "本镜分镜提示词：" : "", names.length ? annotateReferenceSubjects(original, names) : original].filter(Boolean).join("\n\n");
}
