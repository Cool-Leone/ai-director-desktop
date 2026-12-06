import type { CreationCategory } from "./creationCategories";
import { defaultLearningVideoPrompt } from "./learningVideoPrompt.ts";
import { applyBuiltInPromptDefaults, mergeBuiltInPromptBank } from "./builtInPromptDefaults.ts";

type Template = { id: string; scopeId?: string; content: string; defaultContent: string; enabled: boolean; builtIn: boolean };
export type PromptBank<T extends Template> = { promptTemplates: T[]; activePromptTemplateIds: Record<string, string> };
type PromptSettings<T extends Template> = PromptBank<T> & { categoryPromptSettings?: Partial<Record<CreationCategory, PromptBank<T>>> };

export function blankCategoryPrompts<T extends Template>(defaults: T[]): PromptBank<T> {
  const promptTemplates = defaults.map(template => ({ ...template, content: "", defaultContent: "", enabled: true }));
  return { promptTemplates, activePromptTemplateIds: Object.fromEntries(promptTemplates.map(template => [template.scopeId ?? template.id, template.id])) };
}

export function getCategoryPrompts<T extends Template>(settings: PromptSettings<T>, category: CreationCategory, defaults: T[]): PromptBank<T> {
  if (category === "故事表达") {
    const builtIns = applyBuiltInPromptDefaults(category, defaults);
    return { promptTemplates: mergeBuiltInPromptBank(settings.promptTemplates, builtIns), activePromptTemplateIds: settings.activePromptTemplateIds };
  }
  const stored = settings.categoryPromptSettings?.[category];
  const seed = (template: T): T => {
    if (category !== "仿古创新" || !template.builtIn || (template.scopeId ?? template.id) !== "framework") return template;
    return { ...template, name: "分析视频", description: "分析参考视频的主题、创意、风格、镜头表达与学习复刻建议", content: defaultLearningVideoPrompt, defaultContent: defaultLearningVideoPrompt };
  };
  const fallback = blankCategoryPrompts(defaults);
  fallback.promptTemplates = applyBuiltInPromptDefaults(category, fallback.promptTemplates.map(seed));
  fallback.activePromptTemplateIds = Object.fromEntries(fallback.promptTemplates.filter(template => template.enabled).map(template => [template.scopeId ?? template.id, template.id]));
  if (!stored || !Array.isArray(stored.promptTemplates)) return fallback;
  const upgraded = stored.promptTemplates.map(template => {
    if (category !== "仿古创新" || !template.builtIn || (template.scopeId ?? template.id) !== "framework") return template;
    const latest = fallback.promptTemplates.find(item => item.id === template.id);
    const legacyBlank = template.content === "" && template.defaultContent === "" && latest?.defaultContent === defaultLearningVideoPrompt;
    return { ...template, name: latest && "name" in latest ? latest.name : "分析视频", ...(legacyBlank ? { content: defaultLearningVideoPrompt, defaultContent: defaultLearningVideoPrompt } : {}) };
  });
  const promptTemplates = mergeBuiltInPromptBank(upgraded, fallback.promptTemplates);
  return { promptTemplates, activePromptTemplateIds: { ...fallback.activePromptTemplateIds, ...stored.activePromptTemplateIds } };
}

// While settings are open, the top-level bank is the one being edited.
// On Apply/Save, restore 故事表达 at the top level for legacy readers.
export function storeCategoryPrompts<T extends Template, S extends PromptSettings<T>>(draft: S, category: CreationCategory): S {
  if (category === "故事表达") return draft;
  const story = draft.categoryPromptSettings?.["故事表达"];
  const categoryPromptSettings = { ...draft.categoryPromptSettings, [category]: { promptTemplates: draft.promptTemplates, activePromptTemplateIds: draft.activePromptTemplateIds } };
  // The file library is the source of truth. If a stale draft no longer has
  // the story backup, keep the current bank instead of throwing on every save.
  if (!story) return { ...draft, categoryPromptSettings };
  delete categoryPromptSettings["故事表达"];
  return { ...draft, ...story, categoryPromptSettings };
}

export function switchPromptCategory<T extends Template, S extends PromptSettings<T>>(draft: S, previous: CreationCategory, next: CreationCategory, defaults: T[]): S {
  if (previous === next) return draft;
  const canonical = storeCategoryPrompts(draft, previous);
  const selected = getCategoryPrompts(canonical, next, defaults);
  if (next === "故事表达") return { ...canonical, ...selected };
  return { ...canonical, ...selected, categoryPromptSettings: { ...canonical.categoryPromptSettings, 故事表达: { promptTemplates: canonical.promptTemplates, activePromptTemplateIds: canonical.activePromptTemplateIds } } };
}

export function resolveCategoryPrompt<T extends Template>(settings: PromptSettings<T>, category: CreationCategory, scopeId: string, defaults: T[]) {
  const bank = getCategoryPrompts(settings, category, defaults);
  const activeId = bank.activePromptTemplateIds[scopeId];
  return bank.promptTemplates.find(item => item.id === activeId && (item.scopeId ?? item.id) === scopeId && item.enabled && item.content.trim())
    ?? bank.promptTemplates.find(item => (item.scopeId ?? item.id) === scopeId && item.enabled && item.content.trim());
}


