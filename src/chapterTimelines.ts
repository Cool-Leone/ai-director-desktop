type Chapter = { id: string; title: string };
type ChapterTimeline = { id: string; name: string; chapterId?: string; assetIds: string[] };

export function chapterTimelineName(chapter: Chapter, index: number): string {
  const title = chapter.title.replace(/^\s*第\s*[0-9０-９零〇一二三四五六七八九十百千万两]+\s*章\s*(?:[-—–:：·、.]\s*)?/, "").trim();
  return `第 ${index + 1} 章${title ? ` · ${title}` : ""}`;
}

// Match by chapter ID so reordering or renaming never moves or replaces edits.
export function syncChapterTimelines<T extends ChapterTimeline>(
  timelines: T[], chapters: readonly Chapter[], create: (chapter: Chapter, name: string) => T,
): T[] {
  const used = new Set<string>();
  const reserved = new Set(timelines.map(timeline => timeline.id));
  const linked = chapters.map((chapter, index) => {
    const name = chapterTimelineName(chapter, index);
    const existing = timelines.find(timeline => timeline.chapterId === chapter.id && !used.has(timeline.id));
    if (!existing) {
      const timeline = create(chapter, name);
      let id = timeline.id;
      let suffix = 2;
      while (reserved.has(id)) id = `${timeline.id}:${suffix++}`;
      reserved.add(id);
      return id === timeline.id ? timeline : { ...timeline, id };
    }
    used.add(existing.id);
    return existing.name === name ? existing : { ...existing, name };
  });
  // Removed chapters (and duplicate legacy links) become independent timelines.
  const independent = timelines.filter(timeline => !used.has(timeline.id)).map(timeline => {
    if (!timeline.chapterId) return timeline;
    const { chapterId: _chapterId, ...rest } = timeline;
    return rest as T;
  });
  const result = [...linked, ...independent];
  return result.length === timelines.length && result.every((timeline, index) => timeline === timelines[index]) ? timelines : result;
}
