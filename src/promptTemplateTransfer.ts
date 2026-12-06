import { isPromptScopeId, promptScopeLabels } from "./promptScopes.ts";

export { promptScopeLabels };
export type TransferPromptTemplate = {
  id: string; name: string; description: string; content: string; defaultContent: string;
  scopeId?: string; enabled: boolean; builtIn: boolean;
  contentSeparator?: string; recordSeparator?: string; outputStart?: string; outputEnd?: string;
};
type PortableTemplate = Pick<TransferPromptTemplate, "name" | "description" | "content" | "scopeId" | "contentSeparator" | "recordSeparator" | "outputStart" | "outputEnd">;
const extraFields = ["contentSeparator", "recordSeparator", "outputStart", "outputEnd"] as const;
export const maxPromptFileBytes = 5 * 1024 * 1024;

export function serializePromptTemplates(templates: TransferPromptTemplate[], selectedIds: string[]): string {
  const selected = templates.filter(template => !template.builtIn && selectedIds.includes(template.id));
  if (!selected.length) throw new Error("请至少选择一个自定义模板。");
  const items = selected.map(template => {
    const scopeId = template.scopeId ?? template.id;
    if (!isPromptScopeId(scopeId)) throw new Error(`模板“${template.name}”的用途无效。`);
    const item: PortableTemplate = { name: template.name, description: template.description, content: template.content, scopeId };
    for (const field of extraFields) if (typeof template[field] === "string") item[field] = template[field];
    return item;
  });
  const text = JSON.stringify({ format: "ai-director-prompt-templates", version: 1, templates: items }, null, 2);
  if (new TextEncoder().encode(text).length > maxPromptFileBytes) throw new Error("模板文件不能超过 5 MB，请分批导出。");
  return text;
}

export function parsePromptTemplates(text: string): PortableTemplate[] {
  if (new TextEncoder().encode(text).length > maxPromptFileBytes) throw new Error("模板文件不能超过 5 MB。");
  let pack;
  try { pack = JSON.parse(text.replace(/^\uFEFF/, "")); } catch { throw new Error("文件不是有效的 JSON，请选择导出的模板文件。"); }
  if (!pack || pack.format !== "ai-director-prompt-templates" || pack.version !== 1 || !Array.isArray(pack.templates)) throw new Error("不支持此模板文件格式或版本。");
  if (!pack.templates.length || pack.templates.length > 1000) throw new Error("文件须包含 1～1000 个模板。");
  return pack.templates.map((value: unknown, index: number) => {
    if (!value || typeof value !== "object") throw new Error(`第 ${index + 1} 个模板无效。`);
    const item = value as Record<string, unknown>;
    if (typeof item.name !== "string" || !item.name.trim() || item.name.trim().length > 60 || typeof item.content !== "string" || typeof item.scopeId !== "string" || !isPromptScopeId(item.scopeId)) throw new Error(`第 ${index + 1} 个模板的名称、用途或内容无效。`);
    if (item.description !== undefined && typeof item.description !== "string") throw new Error(`第 ${index + 1} 个模板的说明无效。`);
    const result: PortableTemplate = { name: item.name.trim(), description: String(item.description ?? ""), content: item.content, scopeId: item.scopeId };
    for (const field of extraFields) {
      if (item[field] !== undefined && typeof item[field] !== "string") throw new Error(`第 ${index + 1} 个模板的输出规则无效。`);
      if (typeof item[field] === "string") result[field] = item[field];
    }
    return result;
  });
}

export function importPromptTemplates(text: string, existing: TransferPromptTemplate[], makeId = () => `custom-prompt-${crypto.randomUUID()}`): TransferPromptTemplate[] {
  const items = parsePromptTemplates(text);
  const names = new Set(existing.map(template => `${template.scopeId ?? template.id}\0${template.name.trim()}`));
  const ids = new Set(existing.map(template => template.id));
  return items.map(item => {
    let name = item.name;
    for (let suffix = 2; names.has(`${item.scopeId}\0${name}`); suffix++) {
      const ending = `（${suffix}）`;
      name = item.name.slice(0, 60 - ending.length) + ending;
    }
    names.add(`${item.scopeId}\0${name}`);
    let id = makeId();
    for (let suffix = 2; ids.has(id); suffix++) id = `${makeId()}-${suffix}`;
    ids.add(id);
    return { ...item, id, name, defaultContent: item.content, builtIn: false, enabled: false };
  });
}
