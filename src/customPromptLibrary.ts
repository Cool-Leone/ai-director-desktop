export type CustomPrompt = { id: string; name: string; category: string; content: string; cover: string; file?: string };
export type CustomPromptLibrary = { categories: string[]; prompts: CustomPrompt[]; presetCategoriesRemoved: boolean };
const legacyDefaultCategories = ["美术风格", "美术设定", "分镜生成", "拉片学习", "视频生成", "脚本", "评分规则", "导演思维"];
export const emptyCustomPromptLibrary = (): CustomPromptLibrary => ({ categories: [], prompts: [], presetCategoriesRemoved: true });
export const maxCustomPromptBytes = 3 * 1024 * 1024;
export const customPromptPackageFormat = "ai-director-custom-prompts-package";
export const customPromptPackageVersion = 1;
export type CustomPromptPackageFile = { path: string; content: string; cover?: string; previewPath?: string };
export type CustomPromptPackage = { manifest: string; files: CustomPromptPackageFile[] };
export const customPromptNameKey = (name: string) => name.trim().toLowerCase();
export function hasDuplicateCustomPromptName(prompts: CustomPrompt[], name: string, editingId?: string): boolean {
  const key = customPromptNameKey(name);
  if (!key) return false;
  const current = prompts.find(prompt => prompt.id === editingId);
  if (current && customPromptNameKey(current.name) === key) return false;
  return prompts.some(prompt => prompt.id !== editingId && customPromptNameKey(prompt.name) === key);
}

const validCategory = (name: unknown): name is string => typeof name === "string" && name.trim().length > 0 && name.trim().length <= 30 && !["全部", "未分类"].includes(name.trim());
const validCover = (cover: unknown): cover is string => typeof cover === "string" && (cover === "" || /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(cover)) && cover.length <= 350000;

export function normalizeCustomPromptLibrary(value: unknown): CustomPromptLibrary {
  if (!value || typeof value !== "object") return emptyCustomPromptLibrary();
  const stored = value as Partial<CustomPromptLibrary>;
  const migrateLegacyDefaults = stored.presetCategoriesRemoved !== true;
  const categories = Array.isArray(stored.categories) ? [...new Set(stored.categories.filter(validCategory).map(name => name.trim()).filter(name => !migrateLegacyDefaults || !legacyDefaultCategories.includes(name)))] : [];
  const ids = new Set<string>();
  const prompts: CustomPrompt[] = [];
  for (const item of Array.isArray(stored.prompts) ? stored.prompts : []) {
    if (!item || typeof item.id !== "string" || ids.has(item.id) || typeof item.name !== "string" || !item.name.trim() || typeof item.content !== "string") continue;
    ids.add(item.id);
    const category = migrateLegacyDefaults && typeof item.category === "string" && legacyDefaultCategories.includes(item.category) ? "" : item.category;
    const file = typeof item.file === "string" && item.file.length <= 300 && !item.file.includes("\\") && /^[^/]+\/[^/]+\.txt$/i.test(item.file) ? item.file : undefined;
    prompts.push({ id: item.id, name: item.name.trim().slice(0, 60), content: item.content, category: categories.includes(category) ? category : "", cover: validCover(item.cover) ? item.cover : "", ...(file ? { file } : {}) });
  }
  return { categories, prompts, presetCategoriesRemoved: true };
}

export function renameCustomPromptCategory(library: CustomPromptLibrary, previous: string, name: string): CustomPromptLibrary {
  name = name.trim();
  if (!validCategory(name)) throw Error("分类名称须为 1～30 个字符，且不能使用“全部”或“未分类”。");
  if (name !== previous && library.categories.includes(name)) throw Error("该分类名称已存在。");
  return { ...library, categories: library.categories.map(category => category === previous ? name : category), prompts: library.prompts.map(prompt => prompt.category === previous ? { ...prompt, category: name } : prompt) };
}

export function removeCustomPromptCategory(library: CustomPromptLibrary, category: string): CustomPromptLibrary {
  return { ...library, categories: library.categories.filter(name => name !== category), prompts: library.prompts.map(prompt => prompt.category === category ? { ...prompt, category: "" } : prompt) };
}

export function serializeCustomPromptLibrary(library: CustomPromptLibrary): string {
  const text = JSON.stringify({ format: "ai-director-custom-prompts", version: 1, categories: library.categories, prompts: library.prompts }, null, 2);
  if (new TextEncoder().encode(text).length > maxCustomPromptBytes) throw Error("提示词库超过 3 MB，请减少封面或分批导出。");
  return text;
}

const safeFilePart = (value: string, fallback: string) => {
  let cleaned = value.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim().slice(0, 80).replace(/[. ]+$/g, "");
  if (!cleaned) cleaned = fallback;
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(cleaned)) cleaned = `_${cleaned}`;
  return cleaned;
};

const uniqueFolder = (name: string, used: Set<string>) => {
  let folder = name;
  let index = 2;
  while (used.has(folder.toLowerCase())) {
    const suffix = `（${index++}）`;
    folder = name.slice(0, 80 - suffix.length).replace(/[. ]+$/g, "") + suffix;
  }
  used.add(folder.toLowerCase());
  return folder;
};

const bytesToHex = (bytes: Uint8Array) => [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
const sha256 = async (value: string) => bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
const coverExtension = (cover: string) => cover.startsWith("data:image/png;") ? "png" : cover.startsWith("data:image/webp;") ? "webp" : "jpg";

export async function serializeCustomPromptPackage(library: CustomPromptLibrary, selected: CustomPrompt[] = library.prompts): Promise<CustomPromptPackage> {
  if (!selected.length) throw Error("没有可导出的提示词。");
  const categories = [...library.categories];
  const categoryFolders = new Set(["未分类".toLowerCase()]);
  const categoryEntries = [
    ...categories.map((name, index) => ({ id: `category-${index + 1}`, name, folder: uniqueFolder(safeFilePart(name, `分类-${index + 1}`), categoryFolders) })),
    { id: "uncategorized", name: "未分类", folder: "未分类" },
  ];
  const categoryByName = new Map(categoryEntries.map(item => [item.name, item]));
  const files: CustomPromptPackageFile[] = [];
  const prompts = [];
  const promptFolders = new Map<string, Set<string>>();
  for (const [index, prompt] of selected.entries()) {
    const category = categoryByName.get(prompt.category) ?? categoryByName.get("未分类")!;
    let used = promptFolders.get(category.id);
    if (!used) { used = new Set(); promptFolders.set(category.id, used); }
    const name = uniqueFolder(safeFilePart(prompt.name, `提示词-${index + 1}`), used);
    const folder = `${category.folder}/${name}`;
    const promptFile = `${folder}/${name}.txt`;
    const previewFile = prompt.cover ? `${folder}/${name}.${coverExtension(prompt.cover)}` : undefined;
    files.push({ path: promptFile, content: prompt.content, ...(previewFile ? { cover: prompt.cover, previewPath: previewFile } : {}) });
    prompts.push({
      id: prompt.id,
      name: prompt.name,
      categoryId: category.id,
      enabled: true,
      order: index + 1,
      promptFile,
      ...(previewFile ? { previewFile } : {}),
      sha256: { promptFile: await sha256(prompt.content), ...(prompt.cover ? { previewFile: await sha256(prompt.cover) } : {}) },
    });
  }
  const manifest = JSON.stringify({ format: customPromptPackageFormat, version: customPromptPackageVersion, name: "自定义提示词库", categories: categoryEntries, prompts }, null, 2);
  if (new TextEncoder().encode(manifest).length + files.reduce((sum, file) => sum + new TextEncoder().encode(file.content).length + (file.cover?.length ?? 0), 0) > 20 * 1024 * 1024) throw Error("提示词资产包不能超过 20 MB，请减少封面或分批导出。");
  return { manifest, files };
}

type PackageReadFile = { path: string; content: string; cover?: string };
const validRelativePath = (path: unknown): path is string => typeof path === "string" && path.length > 0 && path.length <= 500 && !path.startsWith("/") && !path.includes("\\") && !path.split("/").some(part => !part || part === "." || part === "..");

export async function importCustomPromptPackage(manifestText: string, files: PackageReadFile[], existing: CustomPromptLibrary, makeId = () => crypto.randomUUID()): Promise<CustomPromptLibrary> {
  if (new TextEncoder().encode(manifestText).length > maxCustomPromptBytes) throw Error("清单文件不能超过 3 MB。");
  let pack: any;
  try { pack = JSON.parse(manifestText.replace(/^\uFEFF/, "")); } catch { throw Error("总清单不是有效的 JSON。"); }
  if (!pack || pack.format !== customPromptPackageFormat || pack.version !== customPromptPackageVersion || !Array.isArray(pack.categories) || !Array.isArray(pack.prompts)) throw Error("请选择有效的自定义提示词资产包。");
  if (pack.categories.length > 101 || pack.prompts.length > 1000) throw Error("资产包中的分类或提示词数量无效。");
  const categoryMap = new Map<string, string>();
  for (const category of pack.categories) {
    if (!category || typeof category.id !== "string" || typeof category.name !== "string" || typeof category.folder !== "string" || !validRelativePath(category.folder) || category.name === "全部" || (category.name !== "未分类" && !validCategory(category.name))) throw Error("资产包中包含无效分类。");
    categoryMap.set(category.id, category.name === "未分类" ? "" : category.name.trim());
  }
  const fileMap = new Map(files.map(file => [file.path, file]));
  const importedItems: Array<{ name: string; category: string; content: string; cover: string }> = [];
  for (const [index, item] of pack.prompts.entries()) {
    if (!item || typeof item !== "object" || typeof item.name !== "string" || !item.name.trim() || item.name.trim().length > 60 || typeof item.categoryId !== "string" || !categoryMap.has(item.categoryId) || !validRelativePath(item.promptFile) || (item.previewFile !== undefined && !validRelativePath(item.previewFile))) throw Error(`资产包第 ${index + 1} 条提示词无效。`);
    const promptFile = fileMap.get(item.promptFile);
    if (!promptFile || typeof promptFile.content !== "string" || !promptFile.content.trim() || promptFile.content.length > 120000) throw Error(`资产包第 ${index + 1} 条提示词正文缺失。`);
    if (typeof item.sha256?.promptFile !== "string" || await sha256(promptFile.content) !== item.sha256.promptFile) throw Error(`资产包第 ${index + 1} 条提示词校验失败。`);
    const coverFile = item.previewFile ? fileMap.get(item.previewFile) ?? (promptFile.cover ? promptFile : undefined) : undefined;
    const cover = coverFile?.cover ?? "";
    if (item.previewFile && (!coverFile || !validCover(cover))) throw Error(`资产包第 ${index + 1} 条封面缺失或无效。`);
    if (item.previewFile && (typeof item.sha256?.previewFile !== "string" || await sha256(cover) !== item.sha256.previewFile)) throw Error(`资产包第 ${index + 1} 条封面校验失败。`);
    importedItems.push({ name: item.name.trim(), category: categoryMap.get(item.categoryId)!, content: promptFile.content, cover });
  }
  const categories = [...new Set([...existing.categories, ...pack.categories.map((category: { name: string }) => category.name === "未分类" ? "" : category.name.trim()).filter(Boolean)])];
  const names = new Set(existing.prompts.map(prompt => customPromptNameKey(prompt.name)));
  const ids = new Set(existing.prompts.map(prompt => prompt.id));
  const imported = importedItems.map(item => {
    const original = item.name;
    let name = original;
    for (let suffix = 2; names.has(customPromptNameKey(name)); suffix++) { const ending = `（${suffix}）`; name = original.slice(0, 60 - ending.length) + ending; }
    names.add(customPromptNameKey(name));
    let id = makeId();
    for (let suffix = 2; ids.has(id); suffix++) id = `${makeId()}-${suffix}`;
    ids.add(id);
    return { id, name, category: item.category, content: item.content, cover: item.cover };
  });
  const merged = { categories, prompts: [...existing.prompts, ...imported], presetCategoriesRemoved: true };
  serializeCustomPromptLibrary(merged);
  return merged;
}

export function importCustomPromptLibrary(text: string, existing: CustomPromptLibrary, makeId = () => crypto.randomUUID()): CustomPromptLibrary {
  if (new TextEncoder().encode(text).length > maxCustomPromptBytes) throw Error("提示词文件不能超过 3 MB。");
  let pack;
  try { pack = JSON.parse(text.replace(/^\uFEFF/, "")); } catch { throw Error("文件不是有效的 JSON。"); }
  if (!pack || pack.format !== "ai-director-custom-prompts" || pack.version !== 1 || !Array.isArray(pack.categories) || !Array.isArray(pack.prompts)) throw Error("请选择导出的自定义提示词库文件。");
  if (pack.categories.length > 100 || !pack.categories.every(validCategory) || pack.prompts.length > 1000) throw Error("文件中的分类或提示词数量无效。");
  const categories = [...new Set([...existing.categories, ...pack.categories.map((name: string) => name.trim())])] as string[];
  const names = new Set(existing.prompts.map(prompt => customPromptNameKey(prompt.name)));
  const ids = new Set(existing.prompts.map(prompt => prompt.id));
  const imported: CustomPrompt[] = pack.prompts.map((item: unknown, index: number) => {
    if (!item || typeof item !== "object") throw Error(`第 ${index + 1} 条提示词无效。`);
    const value = item as Record<string, unknown>;
    if (typeof value.name !== "string" || !value.name.trim() || value.name.trim().length > 60 || typeof value.content !== "string" || !value.content.trim() || value.content.length > 120000 || typeof value.category !== "string" || (value.category !== "" && !categories.includes(value.category)) || !validCover(value.cover ?? "")) throw Error(`第 ${index + 1} 条提示词的名称、分类、正文或封面无效。`);
    const original = value.name.trim();
    let name = original;
    for (let suffix = 2; names.has(customPromptNameKey(name)); suffix++) { const ending = `（${suffix}）`; name = original.slice(0, 60 - ending.length) + ending; }
    names.add(customPromptNameKey(name));
    let id = makeId();
    for (let suffix = 2; ids.has(id); suffix++) id = `${makeId()}-${suffix}`;
    ids.add(id);
    return { id, name, category: value.category, content: value.content, cover: String(value.cover ?? "") };
  });
  const merged = { categories, prompts: [...existing.prompts, ...imported], presetCategoriesRemoved: true };
  serializeCustomPromptLibrary(merged);
  return merged;
}
