import { invoke } from "@tauri-apps/api/core";
import type { CustomPrompt, CustomPromptLibrary } from "./customPromptLibrary";

export type CustomPromptFileRecord = {
  id: string; name: string; category: string; file: string;
  content: string; cover: string; hash: string; modified: number;
};
export type CustomPromptFileLibrary = {
  root: string; prompts: CustomPromptFileRecord[]; categories: string[];
  initialized: boolean; missing: string[];
};
export type CustomPromptFileInput = Pick<CustomPrompt, "id" | "name" | "category" | "content" | "cover" | "file">;

const native = () => Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
export const isCustomPromptFileNative = native;

const safePart = (value: string, fallback: string) => {
  let cleaned = value.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim().slice(0, 80).replace(/[. ]+$/g, "");
  if (!cleaned) cleaned = fallback;
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(cleaned)) cleaned = `_${cleaned}`;
  return cleaned;
};

const categoryFolder = (category: string) => category.trim() ? safePart(category, "未分类") : "未分类";
const baseName = (name: string) => safePart(name, "提示词");
const fileMatches = (file: string, prompt: Pick<CustomPrompt, "name" | "category">) => {
  const [folder, filename] = file.split("/");
  if (folder !== categoryFolder(prompt.category) || !filename) return false;
  const stem = filename.replace(/\.txt$/i, "");
  const base = baseName(prompt.name);
  return stem === base || stem.startsWith(`${base}（`);
};

function uniquePath(name: string, category: string, used: Set<string>): string {
  const folder = categoryFolder(category);
  const base = baseName(name);
  let stem = base;
  let index = 2;
  while (used.has(`${folder}/${stem}.txt`.toLowerCase())) {
    const suffix = `（${index++}）`;
    stem = base.slice(0, 80 - suffix.length).replace(/[. ]+$/g, "") + suffix;
  }
  const file = `${folder}/${stem}.txt`;
  used.add(file.toLowerCase());
  return file;
}

// Keep paths from earlier scans; only synthesize a path for prompts that do
// not carry one yet (legacy settings/imports).
export function ensureCustomPromptPaths(library: CustomPromptLibrary): CustomPromptLibrary {
  const used = new Set<string>();
  const prompts = library.prompts.map(prompt => {
    const file = prompt.file && /^[^/]+\/[^/]+\.txt$/i.test(prompt.file) && prompt.file.length <= 300
      ? prompt.file
      : uniquePath(prompt.name, prompt.category, used);
    used.add(file.toLowerCase());
    return { ...prompt, file };
  });
  return { ...library, prompts };
}

export function customPromptSeedInputs(library: CustomPromptLibrary): { library: CustomPromptLibrary; inputs: CustomPromptFileInput[] } {
  const withPaths = ensureCustomPromptPaths(library);
  return {
    library: withPaths,
    inputs: withPaths.prompts.map(prompt => ({ id: prompt.id, name: prompt.name, category: prompt.category, content: prompt.content, cover: prompt.cover, file: prompt.file! })),
  };
}

export function libraryFromFile(library: CustomPromptFileLibrary): CustomPromptLibrary {
  return {
    categories: library.categories,
    prompts: library.prompts.map(record => ({
      id: record.id, name: record.name, category: record.category,
      content: record.content, cover: record.cover, file: record.file,
    })),
    presetCategoriesRemoved: true,
  };
}

export function sameCustomPromptLibrary(a: CustomPromptLibrary, b: CustomPromptLibrary): boolean {
  const signature = (library: CustomPromptLibrary) => JSON.stringify({
    categories: [...library.categories].sort(),
    prompts: [...library.prompts]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map(prompt => [prompt.id, prompt.name, prompt.category, prompt.content, prompt.cover, prompt.file ?? ""]),
  });
  return signature(a) === signature(b);
}

export type CustomPromptSyncPlan = {
  writes: CustomPromptFileInput[];
  deletes: string[];
  next: CustomPromptLibrary;
};

// Files own the prompts. A changed name/category means the file is moved; a
// deleted prompt removes both the txt and its sibling cover image.
export function planCustomPromptSync(previous: CustomPromptLibrary, next: CustomPromptLibrary): CustomPromptSyncPlan {
  const before = ensureCustomPromptPaths(previous).prompts;
  const beforeById = new Map(before.map(prompt => [prompt.id, prompt]));
  const used = new Set<string>();
  const kept = new Set<string>();
  for (const prompt of next.prompts) {
    if (prompt.file && fileMatches(prompt.file, prompt)) {
      used.add(prompt.file.toLowerCase());
      kept.add(prompt.id);
    }
  }
  for (const prompt of before) if (prompt.file) used.add(prompt.file.toLowerCase());

  const writes: CustomPromptFileInput[] = [];
  const nextPrompts: CustomPrompt[] = [];
  for (const prompt of next.prompts) {
    const previousPrompt = beforeById.get(prompt.id);
    let file: string;
    if (kept.has(prompt.id)) {
      file = prompt.file!;
    } else {
      file = uniquePath(prompt.name, prompt.category, used);
    }
    nextPrompts.push({ ...prompt, file });
    const changed = !previousPrompt
      || previousPrompt.file !== file
      || previousPrompt.name !== prompt.name
      || previousPrompt.category !== prompt.category
      || previousPrompt.content !== prompt.content
      || previousPrompt.cover !== prompt.cover;
    if (changed) writes.push({ id: prompt.id, name: prompt.name, category: prompt.category, content: prompt.content, cover: prompt.cover, file });
  }

  const nextFiles = new Set(nextPrompts.map(prompt => prompt.file));
  const deletes = before
    .filter(prompt => prompt.file && !nextFiles.has(prompt.file))
    .map(prompt => prompt.file!);
  return { writes, deletes, next: { ...next, prompts: nextPrompts } };
}

let lastWriteAt = 0;
export const noteCustomPromptFileWrite = () => { lastWriteAt = Date.now(); };
export const recentCustomPromptFileWrite = () => Date.now() - lastWriteAt < 1500;

export async function scanCustomPromptFiles(): Promise<CustomPromptFileLibrary | null> {
  if (!native()) return null;
  return invoke<CustomPromptFileLibrary>("scan_custom_prompt_files");
}

export async function seedCustomPromptFiles(inputs: CustomPromptFileInput[]): Promise<CustomPromptFileLibrary | null> {
  if (!native()) return null;
  return invoke<CustomPromptFileLibrary>("seed_custom_prompt_files", { prompts: inputs });
}

export async function writeCustomPromptFile(input: CustomPromptFileInput): Promise<void> {
  if (!native()) return;
  noteCustomPromptFileWrite();
  await invoke("write_custom_prompt_file", { prompt: input });
}

export async function deleteCustomPromptFile(file: string): Promise<void> {
  if (!native()) return;
  noteCustomPromptFileWrite();
  await invoke("delete_custom_prompt_file", { file });
}

export async function removeCustomPromptCategoryFolder(category: string): Promise<void> {
  if (!native()) return;
  noteCustomPromptFileWrite();
  await invoke("remove_custom_prompt_category_folder", { category });
}

export async function createCustomPromptCategoryFolder(category: string): Promise<void> {
  if (!native()) return;
  noteCustomPromptFileWrite();
  await invoke("create_custom_prompt_category_folder", { category });
}

export async function customPromptRoot(): Promise<string> {
  if (!native()) return "";
  return invoke<string>("custom_prompt_root");
}

export async function openCustomPromptFolder(): Promise<void> {
  if (!native()) return;
  await invoke("open_custom_prompt_folder");
}
