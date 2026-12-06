type SavedPromptTemplate = {
  id?: string;
  name?: string;
  content?: string;
  defaultContent?: string;
  builtIn?: boolean;
  enabled?: boolean;
  scopeId?: string;
  parentId?: string;
};

const normalizedContent = (content?: string) => (content ?? "").replace(/\r\n/g, "\n").trim();

// Consolidate the old framework presets and the user's “故事框架” template.
// Other custom templates keep their IDs, contents and active selection.
export function migrateFrameworkPromptTemplates<T extends SavedPromptTemplate>(templates: T[], activeId: string | undefined, defaultContent: string) {
  const legacyDefault = templates.find((template) => template.id === "framework-expanded-default");
  const framework = templates.find((template) => template.id === "framework");
  const alreadyMigrated = framework?.builtIn && framework.name === "故事框架";
  const namedTemplates = alreadyMigrated ? [] : templates.filter((template) => !template.builtIn && template.name?.trim() === "故事框架" && (template.scopeId ?? template.parentId) === "framework");
  const promoted = namedTemplates.find((template) => template.id === activeId) ?? namedTemplates[0];
  const source = promoted ?? framework;
  const usesLegacyDefault = promoted && legacyDefault && [legacyDefault.content, legacyDefault.defaultContent].some((content) => content && normalizedContent(content) === normalizedContent(promoted.content));
  const editedFramework = framework?.content?.trim() && normalizedContent(framework.content) !== normalizedContent(framework.defaultContent);
  const content = promoted
    ? usesLegacyDefault || !promoted.content?.trim() ? defaultContent : promoted.content
    : editedFramework ? framework!.content! : defaultContent;
  const migrated = templates.filter((template) => !["framework", "framework-expanded-default", promoted?.id].includes(template.id));
  migrated.push({ ...source, id: "framework", name: "故事框架", content, defaultContent, scopeId: "framework", builtIn: true } as T);
  return {
    templates: migrated,
    activeId: activeId === "framework-expanded-default" || (promoted && activeId === promoted.id) ? "framework" : activeId,
  };
}
