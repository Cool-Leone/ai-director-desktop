import { invoke } from "@tauri-apps/api/core";
import { creationCategoryLabels, workflowPromptCategories, type CreationCategory } from "./creationCategories";
import { getCategoryPrompts, type PromptBank } from "./categoryPromptSettings";
import { isPromptScopeId, promptScopeFolder } from "./promptScopes.ts";

export type WorkflowPromptRecord = {
  id: string;
  category: CreationCategory;
  scopeId: string;
  file: string;
  name: string;
  description: string;
  content: string;
  defaultContent: string;
  enabled: boolean;
  builtIn: boolean;
  contentSeparator?: string;
  recordSeparator?: string;
  outputStart?: string;
  outputEnd?: string;
  hash: string;
  modified: number;
};
export type WorkflowPromptInput = Omit<WorkflowPromptRecord, "hash" | "modified">;
export type WorkflowPromptLibrary = { root: string; templates: WorkflowPromptRecord[]; missing: string[]; initialized: boolean };

type SeedTemplate = {
  id: string;
  scopeId?: string;
  name: string;
  description: string;
  content: string;
  defaultContent: string;
  enabled: boolean;
  builtIn: boolean;
  contentSeparator?: string;
  recordSeparator?: string;
  outputStart?: string;
  outputEnd?: string;
};
type SettingsLike = {
  promptTemplates: SeedTemplate[];
  activePromptTemplateIds: Record<string, string>;
  categoryPromptSettings?: Partial<Record<CreationCategory, PromptBank<SeedTemplate>>>;
};

const extraFields = ["contentSeparator", "recordSeparator", "outputStart", "outputEnd"] as const;

export function isWorkflowPromptNative(): boolean {
  return Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
}

export async function scanWorkflowPrompts(): Promise<WorkflowPromptLibrary | null> {
  if (!isWorkflowPromptNative()) return null;
  return invoke<WorkflowPromptLibrary>("scan_workflow_prompts");
}

export async function seedWorkflowPrompts(templates: WorkflowPromptInput[]): Promise<WorkflowPromptLibrary | null> {
  if (!isWorkflowPromptNative() || !templates.length) return null;
  return invoke<WorkflowPromptLibrary>("seed_workflow_prompt_files", { templates });
}

export async function writeWorkflowPrompt(template: WorkflowPromptInput): Promise<WorkflowPromptLibrary | null> {
  if (!isWorkflowPromptNative()) return null;
  return invoke<WorkflowPromptLibrary>("write_workflow_prompt_template", { template });
}

export async function deleteWorkflowPrompt(file: string): Promise<WorkflowPromptLibrary | null> {
  if (!isWorkflowPromptNative()) return null;
  return invoke<WorkflowPromptLibrary>("delete_workflow_prompt_template", { file });
}

export async function openWorkflowPromptFolder(): Promise<void> {
  if (!isWorkflowPromptNative()) return;
  await invoke("open_workflow_prompt_folder");
}

function safeFileName(name: string): string {
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim().replace(/[. ]+$/g, "") || "提示词";
}

export function toWorkflowPromptInput(template: SeedTemplate, category: CreationCategory): WorkflowPromptInput {
  const scopeId = template.scopeId ?? template.id;
  if (!isPromptScopeId(scopeId)) throw new Error(`模板“${template.name}”的用途无效。`);
  const file = `${creationCategoryLabels[category]}/${promptScopeFolder(scopeId)}/${safeFileName(template.name)}.txt`;
  const input: WorkflowPromptInput = {
    id: template.id,
    category,
    scopeId,
    file,
    name: template.name,
    description: template.description,
    content: template.content,
    defaultContent: template.defaultContent,
    enabled: template.enabled,
    // Everything in the file library is a regular, editable file. The old
    // "builtIn" flag only existed to power the in-app defaults UI.
    builtIn: false,
  };
  for (const field of extraFields) if (typeof template[field] === "string") input[field] = template[field];
  return input;
}

// One-time bootstrap only. Every creation category gets its own txt for every
// scope, including categories whose in-memory bank was blank, so no folder in
// the library stays empty just because a tab was never opened.
export function buildWorkflowPromptSeeds(settings: SettingsLike, defaults: SeedTemplate[]): WorkflowPromptInput[] {
  const inputs: WorkflowPromptInput[] = [];
  for (const category of workflowPromptCategories) {
    const bank = getCategoryPrompts(settings as never, category, defaults as never) as PromptBank<SeedTemplate>;
    const candidates = new Map<string, SeedTemplate>();
    for (const template of bank.promptTemplates) {
      if (template.content.trim()) candidates.set(template.id, template);
    }
    for (const fallback of defaults) {
      if (candidates.has(fallback.id)) continue;
      const content = fallback.content || fallback.defaultContent;
      if (!content.trim()) continue;
      candidates.set(fallback.id, { ...fallback, content, defaultContent: fallback.defaultContent || content, builtIn: false });
    }
    for (const template of candidates.values()) {
      // 学习与复刻没有章节细纲环节，不播种该用途，避免删掉后又自动重建。
      if (category === "仿古创新" && (template.scopeId ?? template.id) === "detail-outline") continue;
      try {
        inputs.push(toWorkflowPromptInput(template, category));
      } catch {
        // Legacy templates with unknown scopes stay in settings only.
      }
    }
  }
  return inputs;
}

function withStoryBank(settings: SettingsLike): SettingsLike {
  const story = settings.categoryPromptSettings?.["故事表达"] ?? {
    promptTemplates: settings.promptTemplates,
    activePromptTemplateIds: settings.activePromptTemplateIds,
  };
  return { ...settings, categoryPromptSettings: { ...settings.categoryPromptSettings, 故事表达: story } };
}

// The file library is the single source of truth: once files exist, the UI only
// shows templates that exist on disk. Local templates created in this session
// but not yet written are kept so polling never discards an unsaved draft.
export function mergeWorkflowLibrary<T extends SeedTemplate>(bank: PromptBank<T>, records: WorkflowPromptRecord[], preserveIds: Set<string> = new Set()): PromptBank<T> {
  if (!records.length) return bank;
  const byId = new Map(bank.promptTemplates.map(template => [template.id, template]));
  const seen = new Set<string>();
  const fromRecord = (record: WorkflowPromptRecord): SeedTemplate => {
    const template = byId.get(record.id);
    seen.add(record.id);
    const merged: SeedTemplate = {
      ...(template ?? ({} as SeedTemplate)),
      id: record.id,
      scopeId: record.scopeId,
      name: record.name || template?.name || record.id,
      description: record.description || template?.description || "",
      content: record.content,
      defaultContent: record.defaultContent || template?.defaultContent || record.content,
      enabled: record.enabled,
      builtIn: false,
    };
    for (const field of extraFields) {
      if (typeof record[field] === "string") merged[field] = record[field];
      else if (typeof template?.[field] === "string") merged[field] = template[field];
    }
    return merged;
  };
  // The file library is the single source of truth. Only keep local templates
  // that are explicitly preserved (conflicting edits in this session); never
  // fall back to stale templates from saved settings, which used to leak
  // novel-category templates into the learning category and create duplicates.
  const promptTemplates = [
    ...records.map(fromRecord),
    ...bank.promptTemplates.filter(template => !seen.has(template.id) && preserveIds.has(template.id)),
  ] as T[];
  const activePromptTemplateIds = { ...bank.activePromptTemplateIds };
  for (const scopeId of Object.keys(activePromptTemplateIds)) {
    if (!promptTemplates.some(template => template.id === activePromptTemplateIds[scopeId] && template.enabled)) delete activePromptTemplateIds[scopeId];
  }
  for (const template of promptTemplates) {
    if (template.enabled) activePromptTemplateIds[template.scopeId ?? template.id] = template.id;
  }
  return { promptTemplates, activePromptTemplateIds };
}

export function applyWorkflowLibrary<S extends SettingsLike, T extends SeedTemplate>(
  settings: S,
  category: CreationCategory,
  library: WorkflowPromptLibrary,
  defaults: T[],
  preserveIds: Set<string> = new Set(),
): S {
  const prepared = withStoryBank(settings);
  const current = getCategoryPrompts(prepared as never, category, defaults as never) as PromptBank<T>;
  const merged = mergeWorkflowLibrary(current, library.templates, preserveIds);
  const bank = { promptTemplates: merged.promptTemplates, activePromptTemplateIds: merged.activePromptTemplateIds };
  // Keep the story backup in the draft. storeCategoryPrompts() must only run
  // once at commit time; running it here used to strip 故事表达 and make every
  // auto-save fail.
  return { ...settings, ...bank, categoryPromptSettings: { ...prepared.categoryPromptSettings, [category]: bank } } as S;
}

export function recordHash(record: WorkflowPromptRecord): string {
  return record.hash;
}
