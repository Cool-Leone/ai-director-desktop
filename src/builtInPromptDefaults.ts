import packagedDefaults from "./builtInPromptDefaults.json" with { type: "json" };
import type { CreationCategory } from "./creationCategories";

export type BuiltInPrompt = {
  id: string; scopeId?: string; name?: string; description?: string;
  content: string; defaultContent: string; enabled: boolean; builtIn: boolean;
  contentSeparator?: string; recordSeparator?: string; outputStart?: string; outputEnd?: string;
};
export type BuiltInPromptDefaults = { version: number; categories: Partial<Record<CreationCategory, BuiltInPrompt[]>> };
let defaults = packagedDefaults as BuiltInPromptDefaults;

// Updated after a successful source-file write, without reloading the settings draft.
export function setBuiltInPromptDefaults(value: BuiltInPromptDefaults) { defaults = value; }

// Chapter replies are plain text now; the old JSON protocol upgrade is retired.
// Kept as a no-op so stored templates merge without being rewritten.
export function migrateChapterContentTemplate<T extends Partial<BuiltInPrompt>>(template: T): T {
  return template;
}

export function applyBuiltInPromptDefaults<T extends BuiltInPrompt>(category: CreationCategory, templates: T[]): T[] {
  let result = templates.map(template => ({ ...template }));
  for (const saved of defaults.categories[category] ?? []) {
    const scopeId = saved.scopeId ?? saved.id;
    const index = result.findIndex(template => template.id === saved.id);
    const template = { ...saved, scopeId, content: saved.content, defaultContent: saved.content, builtIn: true } as T;
    if (index < 0) result.push(template); else result[index] = template;
    if (saved.enabled) result = result.map(item => (item.scopeId ?? item.id) === scopeId ? { ...item, enabled: item.id === saved.id } : item);
  }
  return result;
}

export function mergeBuiltInPromptBank<T extends BuiltInPrompt>(stored: T[], builtIns: T[]): T[] {
  const result = stored.map(template => {
    const latest = builtIns.find(item => item.id === template.id);
    if (!latest) return template;
    template = migrateChapterContentTemplate(template);
    // A user's edited (including deliberately empty) text takes precedence on upgrade.
    return { ...latest, ...template, builtIn: true, defaultContent: latest.defaultContent,
      content: template.content === template.defaultContent ? latest.content : template.content };
  });
  for (const template of builtIns) if (!result.some(item => item.id === template.id)) {
    const hasScope = result.some(item => (item.scopeId ?? item.id) === (template.scopeId ?? template.id));
    result.push({ ...template, enabled: hasScope ? false : template.enabled });
  }
  return result;
}
