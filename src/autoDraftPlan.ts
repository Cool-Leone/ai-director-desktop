export type AutoDraftStage = "framework" | "outline" | "content" | "script";
export type AutoDraftResumePoint = { stage: AutoDraftStage; chapterIndex: number };
type DraftContent = {
  framework?: string;
  frameworkSections?: Record<string, string>;
  outlineBatchState?: { completedChapters: number; totalChapters: number };
  outline: { id: string; content?: string; script?: string }[];
};

export function autoDraftPlan(content: DraftContent, chapterCount: number, mode: "preserve" | "overwrite", resume: AutoDraftResumePoint = { stage: "framework", chapterIndex: 0 }) {
  const order: Record<AutoDraftStage, number> = { framework: 0, outline: 1, content: 2, script: 3 };
  const includes = (stage: AutoDraftStage) => order[stage] >= order[resume.stage];
  const hasFramework = Boolean(content.framework?.trim()) || Object.values(content.frameworkSections ?? {}).some(value => Boolean(value?.trim()));
  const starterOutline = content.outline.length === 2 && content.outline[0].id === "outline-1" && content.outline[1].id === "outline-2";
  const framework = Number(includes("framework") && (mode === "overwrite" || !hasFramework));
  const pendingOutline = Boolean(content.outlineBatchState && content.outlineBatchState.completedChapters < content.outlineBatchState.totalChapters);
  const outlineCompletedOnResume = resume.stage === "outline" && resume.chapterIndex >= chapterCount
    && content.outlineBatchState?.completedChapters === chapterCount && content.outline.length === chapterCount;
  const outline = Number(includes("outline") && !outlineCompletedOnResume && (mode === "overwrite" || !content.outline.length || starterOutline || pendingOutline));
  // A new outline replaces the chapters; until it returns, use the requested count.
  const chapters = outline ? Array.from({ length: chapterCount }, () => ({ content: "", script: "" })) : content.outline;
  const bodies = includes("content") ? chapters.filter((chapter, index) => (resume.stage !== "content" || index >= resume.chapterIndex)
    && (mode === "overwrite" || !chapter.content?.trim())).length : 0;
  const scripts = includes("script") ? chapters.filter((chapter, index) => (resume.stage !== "script" || index >= resume.chapterIndex)
    && (mode === "overwrite" || !chapter.script?.trim())).length : 0;
  return { framework, outline, bodies, scripts, total: framework + outline + bodies + scripts };
}
