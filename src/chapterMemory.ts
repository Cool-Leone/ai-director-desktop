export type ChapterMemory = { id: string; title: string; content?: string };

export function withChapterContent<T extends ChapterMemory>(chapter: T, content: string): T {
  return content === (chapter.content ?? "") ? chapter : { ...chapter, content };
}

export type ChapterDetailOutline = { detailOutline?: string; detailOutlineSource?: string };

export function withDetailOutline<T extends ChapterDetailOutline>(chapter: T, detailOutline: string, sourceOutline: string): T {
  return detailOutline === (chapter.detailOutline ?? "") && sourceOutline === (chapter.detailOutlineSource ?? "")
    ? chapter
    : { ...chapter, detailOutline, detailOutlineSource: sourceOutline };
}

export function chapterContentHash(content: string) {
  let first = 2166136261, second = 5381;
  for (let i = 0; i < content.length; i++) {
    first = Math.imul(first ^ content.charCodeAt(i), 16777619);
    second = Math.imul(second, 33) ^ content.charCodeAt(i);
  }
  return `v1:${content.length}:${first >>> 0}:${second >>> 0}`;
}

// Recent chapter bodies are passed verbatim to keep style and detail continuous.
export function buildChapterMemory(outline: ChapterMemory[], currentIndex: number, limit = 2) {
  const start = Math.max(0, currentIndex - limit);
  const previousChapterContents = outline.slice(start, currentIndex).flatMap((chapter, offset) =>
    chapter.content?.trim() ? [`第 ${start + offset + 1} 章《${chapter.title}》\n${chapter.content.trim()}`] : []
  ).join("\n\n");
  return { previousChapterContents };
}
