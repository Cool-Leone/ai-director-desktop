export type WorkspaceWorkflowCommand =
  | { type: "inspect" }
  | { type: "navigate"; workspace: "script" | "design" | "generate" | "edit"; chapterNumber?: number }
  | { type: "full-draft"; mode: "preserve" | "overwrite" }
  | { type: "chapter-body"; chapterNumber?: number }
  | { type: "chapter-script"; chapterNumber?: number };

export function getScriptWorkflowStageIndex(input: {
  hasTheme: boolean;
  hasFramework: boolean;
  hasChapterOutline: boolean;
  isLearningAndReplication: boolean;
  chapters: Array<{ description?: string; detailOutline?: string; content?: string; script?: string }>;
}) {
  if (!input.hasTheme) return 0;
  if (!input.hasFramework && !input.isLearningAndReplication) return 1;
  const hasCompleteChapterOutlines = input.chapters.length > 0 && input.chapters.every(chapter => Boolean(chapter.description?.trim()));
  if (!input.hasChapterOutline && !hasCompleteChapterOutlines && !input.isLearningAndReplication) return 2;
  // 细纲是大纲之后、正文之前的阶段：大纲完成后若无细纲，停留在细纲阶段提示下一步。
  const hasDetailOutline = input.chapters.some(chapter => Boolean(chapter.detailOutline?.trim()));
  const hasContent = input.chapters.some(chapter => chapter.content?.trim());
  if (!hasContent && !hasDetailOutline && !input.isLearningAndReplication) return 3;
  if (!hasContent) return input.isLearningAndReplication ? 1 : 4;
  if (!input.chapters.some(chapter => chapter.script?.trim())) return input.isLearningAndReplication ? 1 : 5;
  return input.isLearningAndReplication ? 1 : 5;
}

const chapterNumberFrom = (text: string) => {
  const match = text.match(/第\s*(\d+)\s*章/);
  return match ? Number(match[1]) : undefined;
};

export function parseWorkspaceWorkflowCommand(text: string): WorkspaceWorkflowCommand | null {
  const value = text.trim();
  if (!value) return null;
  const chapterNumber = chapterNumberFrom(value);
  if (chapterNumber && /\u8df3\u5230|\u524d\u5f80/.test(value)) {
    return { type: "navigate", workspace: "script", chapterNumber };
  }

  if (/检查|盘点|诊断|进度|缺什么|还差什么/.test(value) && /项目|创作|工作流|当前|完整|进度|检查|盘点|诊断/.test(value)) {
    return { type: "inspect" };
  }
  if (/生成完整初稿|(?:覆盖|重做|重新生成).{0,8}完整初稿|自动(制作|创作|生成)|从头(开始|制作)|完整(制作|创作)/.test(value)) {
    return { type: "full-draft", mode: /覆盖|重做|重新生成/.test(value) ? "overwrite" : "preserve" };
  }
  if (/生成|补全|写|制作/.test(value) && /正文/.test(value) && /章|本章|当前/.test(value)) {
    return { type: "chapter-body", chapterNumber };
  }
  if (/生成|补全|写|制作/.test(value) && /脚本|影视脚本/.test(value) && /章|本章|当前/.test(value)) {
    return { type: "chapter-script", chapterNumber };
  }
  if (/跳转|切换|打开|查看/.test(value) && chapterNumber) {
    return { type: "navigate", workspace: "script", chapterNumber };
  }
  if (/跳转|切换|打开|查看/.test(value)) {
    const workspace = /素材库|素材/.test(value) ? "generate"
      : /剪辑/.test(value) ? "edit"
        : /视觉开发|ai生成|分镜|资产/.test(value) ? "design"
          : /剧本|章节/.test(value) ? "script" : undefined;
    if (workspace) return { type: "navigate", workspace, ...(chapterNumber ? { chapterNumber } : {}) };
  }
  return null;
}

export function buildWorkspaceContext(input: {
  projectName: string;
  category: string;
  workspace: string;
  workName?: string;
  coreIdea?: string;
  genre?: string;
  chapterCount: number;
  chapters: Array<{ title: string; description?: string; detailOutline?: string; content?: string; script?: string; visualPrompt?: string }>;
  selectedChapterIndex: number;
}) {
  const chapters = input.chapters.slice(0, 40).map((chapter, index) => {
    const missing = [!chapter.description?.trim() && "大纲", !chapter.content?.trim() && "正文", !chapter.script?.trim() && "脚本", !chapter.visualPrompt?.trim() && "分镜提示词"].filter(Boolean);
    return `第${index + 1}章《${chapter.title}》${missing.length ? `，缺少：${missing.join("、")}` : "，内容齐全"}`;
  });
  const selected = input.chapters[input.selectedChapterIndex];
  const summary = [
    `项目：${input.projectName}${input.workName && input.workName !== input.projectName ? `（作品名：${input.workName}）` : ""}`,
    `类型：${input.category}；当前工作区：${input.workspace}`,
    `主题：${input.coreIdea?.trim() || "未填写"}；题材：${input.genre?.trim() || "未填写"}`,
    `目标章节数：${input.chapterCount}；已有章节：${input.chapters.length}`,
    `当前章节：${selected ? `第${input.selectedChapterIndex + 1}章《${selected.title}》` : "未选择"}`,
    `章节内容概况：${chapters.length ? chapters.join("；") : "尚无章节"}${input.chapters.length > chapters.length ? `；其余 ${input.chapters.length - chapters.length} 章省略` : ""}`,
  ];
  if (selected) {
    summary.push(`当前章大纲：${selected.description?.trim().slice(0, 1200) || "未填写"}`);
    if (selected.detailOutline?.trim()) summary.push(`当前章细纲：${selected.detailOutline.trim().slice(0, 1600)}`);
    summary.push(`当前章正文：${selected.content?.trim().slice(0, 2400) || "未填写"}`);
    summary.push(`当前章影视脚本：${selected.script?.trim().slice(0, 2400) || "未填写"}`);
  }
  return summary.join("\n");
}
