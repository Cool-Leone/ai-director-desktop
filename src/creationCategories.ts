export const creationCategories = ["故事表达", "仿古创新", "无限画布"] as const;
export type CreationCategory = typeof creationCategories[number];

// 工作流提示词只覆盖有完整流程的创作类型。无限画布没有工作流提示词，
// 因此不在设置页展示，也不参与提示词播种。主程序的项目功能仍使用 creationCategories。
export const workflowPromptCategories = creationCategories.filter(
  (category): category is Exclude<CreationCategory, "无限画布"> => category !== "无限画布",
);

// Older projects can contain workflow-mode chat sessions. Keep their messages,
// but reopen every session as an ordinary conversation.
export function projectChatMode(_category: CreationCategory | undefined, _mode: "workflow" | "chat" | null): "chat" {
  return "chat";
}

// Keep saved project and prompt keys stable when display names change.
export const creationCategoryLabels: Record<CreationCategory, string> = {
  故事表达: "小说与影视",
  仿古创新: "学习与复刻",
  无限画布: "AI无限画布",
};

export const categoryThemeOptions: Record<CreationCategory, { typeLabel: string; types: string[]; corePlaceholder: string; guidePlaceholder: string; description?: string }> = {
  故事表达: {
    description: "生成小说，并将小说转化为影视化内容。",
    typeLabel: "类型", types: ["玄幻", "科幻", "悬疑", "爱情", "现实", "历史"],
    corePlaceholder: "描述作品的核心创意，例如：人物面对怎样的冲突，经历怎样的变化，想传达什么情感或主题…",
    guidePlaceholder: "补充角色设定、情节走向、叙事风格或情感基调等…",
  },
  仿古创新: {
    description: "输入参考视频，学习其风格、镜头或表达方式，再进行复刻创作。",
    typeLabel: "学习类型", types: ["风格学习", "镜头学习", "动作学习", "叙事学习", "综合复刻"],
    corePlaceholder: "描述准备输入的视频、希望学习的风格或表达方式，以及计划复刻的内容…",
    guidePlaceholder: "补充视频中的关键特征、学习重点，以及复刻时准备加入的新创意…",
  },
  无限画布: {
    description: "在自由画布中汇集灵感、参考素材与创作结果。",
    typeLabel: "创作类型", types: [],
    corePlaceholder: "描述你希望在画布中探索的创意…",
    guidePlaceholder: "补充参考方向或创作要求…",
  },
};

type WorkflowFields = {
  outlineBatchState?: unknown;
  workName?: string;
  theme?: string;
  storyTheme?: unknown;
  themeMindMap?: unknown;
  framework?: string;
  frameworkSections?: unknown;
  frameworkAgentServiceId?: string;
  chapterOutline?: string;
  outline: unknown[];
};
type CategoryContent = WorkflowFields & {
  creationCategory?: CreationCategory;
  categoryDrafts?: Partial<Record<CreationCategory, WorkflowFields>>;
};

// Explicitly include empty fields so switching clears the previous draft.
function workflowSnapshot(content: WorkflowFields): WorkflowFields {
  return {
    workName: content.workName ?? "", theme: content.theme ?? "",
    storyTheme: content.storyTheme, themeMindMap: content.themeMindMap, framework: content.framework ?? "",
    frameworkSections: content.frameworkSections,
    frameworkAgentServiceId: content.frameworkAgentServiceId,
    chapterOutline: content.chapterOutline ?? "", outline: content.outline, outlineBatchState: content.outlineBatchState,
  };
}

export function migrateCategoryContent<T extends CategoryContent>(content: T, projectName: string): T {
  if (content.categoryDrafts) return content;
  // Before category drafts existed, category buttons only changed a label.
  // All existing novel content belongs to 故事表达, regardless of that label.
  return { ...content, creationCategory: "故事表达", workName: content.workName ?? projectName, categoryDrafts: {} };
}

export function switchCreationCategory<T extends CategoryContent>(content: T, category: CreationCategory, projectName: string): T {
  const current = migrateCategoryContent(content, projectName);
  const previous = current.creationCategory ?? "故事表达";
  if (previous === category) return current;
  const categoryDrafts = { ...current.categoryDrafts, [previous]: workflowSnapshot(current) };
  const target = categoryDrafts[category] ?? { outline: [] };
  return { ...current, ...workflowSnapshot(target), creationCategory: category, categoryDrafts } as T;
}



