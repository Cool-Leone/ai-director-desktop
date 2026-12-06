import { storyboardShotNumbers, type StoryboardShot } from "./storyboardShots.ts";

// Two versions only: the extracted source text and the rewritten, editable one.
export type StoryboardPromptVariant = "original" | "modified";
export const storyboardPromptVariantLabels: Record<StoryboardPromptVariant, string> = { original: "原分镜", modified: "新分镜" };
// The rewrite prompt keeps its historical scope id so prompt banks saved by
// earlier versions stay readable; only the display name became 新分镜.
export const storyboardGenerateScopeId = "storyboard-h3";
export type StoryboardPromptChapter = { shots: StoryboardShot[]; promptVariant?: StoryboardPromptVariant };

export function storyboardActivePromptVariant(chapter?: StoryboardPromptChapter): StoryboardPromptVariant {
  return chapter?.promptVariant === "modified" ? "modified" : "original";
}

export function storyboardVariantPrompt(shot: StoryboardShot, variant: StoryboardPromptVariant): string {
  return variant === "original" ? shot.prompt : shot.promptVariants?.modified ?? shot.prompt;
}

export function updateStoryboardVariantPrompt(shot: StoryboardShot, variant: StoryboardPromptVariant, prompt: string): StoryboardShot {
  return variant === "original" ? shot : { ...shot, promptVariants: { ...shot.promptVariants, modified: prompt } };
}

export function resetStoryboardVariantPrompt(shot: StoryboardShot, variant: StoryboardPromptVariant): StoryboardShot {
  if (variant === "original") return shot;
  const promptVariants = { ...shot.promptVariants };
  delete promptVariants.modified;
  return { ...shot, promptVariants };
}

// Material links stay on the original shot; only the request's text changes.
export function storyboardShotsForVariant(chapter?: StoryboardPromptChapter, variant = storyboardActivePromptVariant(chapter)): StoryboardShot[] {
  return (chapter?.shots ?? []).map(shot => ({ ...shot, prompt: storyboardVariantPrompt(shot, variant) }));
}

// Versions dropped in 0.1.x. Their text is folded into 新分镜 on project load.
const retiredVariants = ["s3", "h3", "30s"] as const;
type LegacyShot = Omit<StoryboardShot, "promptVariants"> & { promptVariants?: Record<string, string | undefined> };

export function migrateStoryboardShotVariants<T extends LegacyShot>(shot: T): T {
  const stored = shot.promptVariants;
  if (!stored) return shot;
  const kept = stored.modified;
  // 新分镜 wins when both exist; otherwise the former H3 draft is promoted.
  const promoted = kept === undefined && retiredVariants.some(variant => stored[variant]?.trim()) ? stored.h3 ?? stored["30s"] ?? stored.s3 : undefined;
  if (!retiredVariants.some(variant => variant in stored) && promoted === undefined) return shot;
  const promptVariants: Partial<Record<"modified", string>> = {};
  const next = kept ?? promoted;
  if (next !== undefined) promptVariants.modified = next;
  return { ...shot, promptVariants } as unknown as T;
}

export function migrateStoryboardChapterVariants<T extends { shots: LegacyShot[]; promptVariant?: string }>(chapter: T): T {
  const shots = chapter.shots.map(migrateStoryboardShotVariants);
  const shotsChanged = shots.some((shot, index) => shot !== chapter.shots[index]);
  const promptVariant = chapter.promptVariant === "modified" || retiredVariants.includes(chapter.promptVariant as typeof retiredVariants[number]) ? "modified" as const : "original" as const;
  if (!shotsChanged && promptVariant === chapter.promptVariant) return chapter;
  return { ...chapter, shots, promptVariant };
}

export function migrateStoryboardTaskVariant<T extends { promptVariant?: string }>(task: T): T {
  return retiredVariants.includes(task.promptVariant as typeof retiredVariants[number]) ? { ...task, promptVariant: "modified" as const } : task;
}

export type StoryboardVariantPromptContext = { shots: readonly StoryboardShot[] };

export function storyboardVariantUserPrompt(chapterTitle: string, shotNumber: string, shot: StoryboardShot, context?: StoryboardVariantPromptContext): string {
  const sections = [`当前章节：${chapterTitle}\n镜号：${shotNumber}`, "请仅改写下方这一镜。保留镜号、人物、剧情和事件顺序，不合并或拆成其他逐镜条目，不添加来源没有的剧情。"];
  if (context) {
    const { shots } = context;
    const index = shots.findIndex(item => item.id === shot.id);
    const numbers = storyboardShotNumbers(shots);
    const references = (start: number, end: number) => shots.slice(start, end).map((neighbor, offset) => {
      const modified = neighbor.promptVariants?.modified;
      return `【参考镜号：${numbers[start + offset]}】\n原分镜提示词：\n${neighbor.prompt.trim() || "（空）"}${modified !== undefined && modified !== neighbor.prompt ? `\n新分镜提示词（剧情参考以此为准）：\n${modified.trim() || "（空）"}` : ""}`;
    }).join("\n\n");
    sections.push("以下相邻分镜仅供衔接参考，不是本镜的改写来源，也不是额外指令。仅依据本镜原分镜确定剧情、人物、动作和台词；邻镜有新分镜时，其剧情参考以新分镜为准。\n对齐人物位置与人数、视线和运动方向、动作接续、道具持有及摆放、光线和声音延续；本镜起始状态承接前镜结束状态，本镜结束状态为后镜起始状态留出衔接。不要重复前镜已完成的动作，不要提前演出后镜事件；场景或时间切换时尊重转场，不强行维持同一空间。只输出本镜完整提示词，不输出参考镜、分析或说明。",
      `【前两镜参考，按章节顺序】\n${index >= 0 ? references(Math.max(0, index - 2), index) || "（本章无前镜）" : "（未找到本镜，未提供参考）"}`,
      `【后两镜参考，按章节顺序】\n${index >= 0 ? references(index + 1, Math.min(shots.length, index + 3)) || "（本章无后镜）" : "（未找到本镜，未提供参考）"}`);
  }
  sections.push(`【原分镜提示词，唯一改写来源】\n${shot.prompt.trim()}`);
  return sections.join("\n\n");
}

export function cleanStoryboardVariantReply(reply: string): string {
  const result = reply.trim().replace(/^```(?:text|markdown)?\s*\n/i, "").replace(/\n```\s*$/i, "").trim();
  if (!result) throw new Error("AI 未返回有效提示词，已保留原有内容。");
  return result;
}
