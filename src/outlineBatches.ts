import { chapterContentHash } from "./chapterMemory.ts";

export const OUTLINE_BATCH_SIZE = 50;
type Chapter = { id: string; title: string; description: string };
export type OutlineBatchSummary = { startChapter: number; endChapter: number; summary: string; sourceHash: string };
export type OutlineBatchState = { contextKey: string; totalChapters: number; completedChapters: number; summaries: OutlineBatchSummary[] };
type Content = { outline: Chapter[]; outlineBatchState?: OutlineBatchState; chapterOutline?: string };
export type OutlineBatchResult = { chapters: { title: string; outline: string }[] };

export const outlineContextKey = (input: Record<string, unknown>) => chapterContentHash(JSON.stringify(input));
const sourceChapters = (content: Content, start: number, end: number) => content.outline.slice(start - 1, end).map(chapter => ({ title: chapter.title, outline: chapter.description }));
const sourceHash = (content: Content, start: number, end: number) => chapterContentHash(JSON.stringify(sourceChapters(content, start, end)));
export const outlineSummaryLength = (summary: string) => Array.from(summary.replace(/\s/gu, "")).length;

export function canResumeOutline(content: Content, contextKey: string, total: number) {
  const state = content.outlineBatchState;
  return Boolean(state && state.contextKey === contextKey && state.totalChapters === total
    && state.completedChapters > 0 && state.completedChapters < total
    && state.completedChapters % OUTLINE_BATCH_SIZE === 0 && state.completedChapters === content.outline.length);
}

export function applyOutlineBatch<T extends Content>(content: T, input: Record<string, unknown>, result: OutlineBatchResult): T {
  const start = Number(input.batchStartChapter), count = Number(input.batchChapterCount), total = Number(input.chapterCount);
  const contextKey = String(input.outlineContextKey ?? "");
  if (!Number.isInteger(start) || start < 1 || (start - 1) % 50 || !Number.isInteger(count) || count !== Math.min(50, total - start + 1)
    || count < 1 || result.chapters.length !== count || !contextKey || result.chapters.some(chapter => !chapter.title.trim() || !chapter.outline.trim())) {
    throw new Error("大纲批次范围或回复章数无效，未保存。");
  }
  const state = content.outlineBatchState;
  if (start > 1 && (!state || state.contextKey !== contextKey || state.totalChapters !== total || state.completedChapters !== start - 1 || content.outline.length !== start - 1)) {
    throw new Error("前序大纲批次已变更，请从当前进度继续生成。");
  }
  const chapters = result.chapters.map((chapter, index) => ({ id: `chapter-${crypto.randomUUID()}-${start + index}`, title: chapter.title.trim(), description: chapter.outline.trim(), content: "", script: "" }));
  return { ...content, chapterOutline: "", outline: [...(start === 1 ? [] : content.outline), ...chapters],
    outlineBatchState: { contextKey, totalChapters: total, completedChapters: start + count - 1, summaries: start === 1 ? [] : state!.summaries } };
}

export function applyOutlineSummary<T extends Content>(content: T, input: Record<string, unknown>, result: { summary: string }): T {
  const start = Number(input.startChapter), end = Number(input.endChapter), state = content.outlineBatchState;
  const length = outlineSummaryLength(result.summary);
  if (!state || state.contextKey !== input.outlineContextKey || !Number.isInteger(start) || start < 1 || (start - 1) % 50 || end !== start + 49
    || end > state.completedChapters - 50 || length < 800 || length > 1000
    || JSON.stringify(input.chapters) !== JSON.stringify(sourceChapters(content, start, end))) {
    throw new Error("大纲摘要范围、字数或原始大纲已变更，未保存摘要。");
  }
  const summary = { startChapter: start, endChapter: end, summary: result.summary.trim(), sourceHash: sourceHash(content, start, end) };
  return { ...content, outlineBatchState: { ...state, summaries: [...state.summaries.filter(item => item.startChapter !== start), summary].sort((a, b) => a.startChapter - b.startChapter) } };
}

// Each historical block is summarized from its own original outlines, never from another summary.
export async function runOutlineBatches<T extends Content>(options: {
  input: Record<string, unknown>; resume: boolean; read: () => T; save: (content: T) => Promise<T>;
  request: <R>(source: string, command: string, input: Record<string, unknown>) => Promise<R>;
  snapshot: () => string | undefined; check: () => void; progress: (status: string, completedChapters: number) => void;
}) {
  const { input, read, save, request, check, progress } = options;
  const total = Number(input.chapterCount), contextKey = String(input.outlineContextKey);
  if (!Number.isInteger(total) || total < 1 || total > 1000) throw new Error("预计章节数需要在 1 到 1000 之间。");
  if (options.resume && !canResumeOutline(read(), contextKey, total)) throw new Error("主题、框架、提示词或章节数量已变更，无法继续原批次，请重新生成全部大纲。");
  let completed = options.resume ? read().outlineBatchState!.completedChapters : 0;
  const checkedRequest = async <R,>(source: string, command: string, args: Record<string, unknown>) => {
    check();
    const before = options.snapshot();
    progress(source, completed);
    const result = await request<R>(source, command, args);
    check();
    if (options.snapshot() !== before) throw new Error("生成期间主题、框架或大纲已变更，未覆盖当前内容。请检查后继续。");
    return result;
  };
  while (completed < total) {
    check();
    for (let start = 1; start <= completed - 50; start += 50) {
      const end = start + 49, content = read();
      const cached = content.outlineBatchState?.summaries.find(item => item.startChapter === start && item.endChapter === end);
      const length = cached ? outlineSummaryLength(cached.summary) : 0;
      if (cached && cached.sourceHash === sourceHash(content, start, end) && length >= 800 && length <= 1000) continue;
      const args = { config: input.config, outlineContextKey: contextKey, startChapter: start, endChapter: end, chapters: sourceChapters(content, start, end) };
      const result = await checkedRequest<{ summary: string }>(`第 ${start}—${end} 章独立大纲摘要`, "generate_outline_summary", args);
      await save(applyOutlineSummary(read(), args, result));
      check();
    }
    const count = Math.min(50, total - completed);
    const args = { ...input, batchStartChapter: completed + 1, batchChapterCount: count,
      previousOutlineSummaries: (completed ? read().outlineBatchState?.summaries ?? [] : []).filter(item => item.endChapter <= completed - 50).map(({ startChapter, endChapter, summary }) => ({ startChapter, endChapter, summary })),
      previousChapterOutlines: completed ? sourceChapters(read(), completed - 49, completed) : [] };
    const result = await checkedRequest<OutlineBatchResult>(`第 ${completed + 1}—${completed + count} 章大纲（全书 ${total} 章）`, "generate_outline", args);
    await save(applyOutlineBatch(read(), args, result));
    completed += count;
    progress(`已保存 ${completed}/${total} 章大纲`, completed);
    check();
  }
  return read();
}
