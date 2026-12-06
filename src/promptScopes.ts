import { storyboardGenerateScopeId } from "./storyboardPromptVariants.ts";

// Single source of truth for prompt scope ids. UI tabs, template transfer and
// the Rust file store must agree on these ids or templates land in the wrong
// folder (or are rejected on import).
export const promptScopeIds = [
  "chat",
  "framework",
  "outline",
  "outline-single",
  "detail-outline",
  "chapter-content",
  "chapter-script",
  "visual-assets",
  "storyboard",
  "storyboard-h3",
  "storyboard-s3",
  "storyboard-30s",
] as const;
export type PromptScopeId = (typeof promptScopeIds)[number];

// Legacy storyboard variants are still accepted when importing old packs, but
// they no longer get their own folders: their text was folded into 新分镜.
export const retiredPromptScopeIds: readonly PromptScopeId[] = ["storyboard-s3", "storyboard-30s"];
export const activePromptScopeIds: readonly PromptScopeId[] = promptScopeIds.filter(
  (scopeId) => !retiredPromptScopeIds.includes(scopeId),
);

export const promptScopeLabels: Record<PromptScopeId, string> = {
  chat: "对话",
  framework: "故事框架",
  outline: "全章节大纲",
  "outline-single": "单章节大纲",
  "detail-outline": "章节细纲",
  "chapter-content": "正文",
  "chapter-script": "脚本",
  "visual-assets": "视觉资产",
  storyboard: "原分镜",
  "storyboard-h3": "新分镜",
  "storyboard-s3": "旧版分镜 S3",
  "storyboard-30s": "旧版分镜 30 秒",
};

export const promptScopeFolderNames: Record<PromptScopeId, string> = {
  chat: "对话",
  framework: "故事框架",
  outline: "章节大纲",
  "outline-single": "章节大纲",
  "detail-outline": "章节细纲",
  "chapter-content": "正文",
  "chapter-script": "脚本",
  "visual-assets": "视觉资产",
  storyboard: "原分镜",
  "storyboard-h3": "新分镜",
  "storyboard-s3": "新分镜（旧）",
  "storyboard-30s": "新分镜（旧）",
};

export function isPromptScopeId(value: string): value is PromptScopeId {
  return (promptScopeIds as readonly string[]).includes(value);
}

export function promptScopeLabel(scopeId: string): string {
  return isPromptScopeId(scopeId) ? promptScopeLabels[scopeId] : scopeId;
}

export function promptScopeFolder(scopeId: string): string {
  return isPromptScopeId(scopeId) ? promptScopeFolderNames[scopeId] : "其他";
}

// The settings UI groups several scopes into one tab. Keep that mapping here
// as well so the file folders follow the same grouping.
export type PromptCategory = "chat" | "framework" | "outline" | "detail-outline" | "content" | "asset" | "storyboard" | "storyboard-new" | "script";
export const promptCategoryIds: Record<PromptCategory, readonly string[]> = {
  chat: ["chat"],
  framework: ["framework"],
  outline: ["outline", "outline-single"],
  "detail-outline": ["detail-outline"],
  content: ["chapter-content"],
  script: ["chapter-script"],
  asset: ["visual-assets"],
  storyboard: ["storyboard"],
  "storyboard-new": [storyboardGenerateScopeId],
};
export const promptCategoryLabels: Record<PromptCategory, string> = {
  chat: "对话",
  framework: "故事框架",
  outline: "章节大纲",
  "detail-outline": "章节细纲",
  content: "正文",
  script: "脚本",
  asset: "视觉资产",
  storyboard: "原分镜",
  "storyboard-new": "新分镜",
};
