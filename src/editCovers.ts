export type EditCoverImage = { url: string; originalPath?: string; thumbnailPath?: string; id?: string; sourceLabel?: string };
export type EditCoverDraft = {
  serviceId: string; model: string; prompt: string; generated?: EditCoverImage; original?: EditCoverImage;
  view?: "current" | "original" | "generated"; useReference?: boolean;
};
export type EditCoverRecord = { draft?: EditCoverDraft; image?: EditCoverImage; timelineId?: string; updatedAt?: string };
export type EditCoverTarget = { key: string; scope: "project" | "chapter" | "timeline"; name: string };
type CoverLibrary = { editCovers?: Record<string, EditCoverRecord>; editCoverDraft?: EditCoverDraft; projectCover?: EditCoverImage };

export function timelineCoverKey(timeline: { id: string; chapterId?: string }): string {
  return timeline.chapterId ? `chapter:${timeline.chapterId}` : `timeline:${timeline.id}`;
}

export function getEditCover(library: CoverLibrary, key: string): EditCoverRecord {
  const saved = library.editCovers?.[key];
  if (key === "project") return { draft: library.editCoverDraft, image: library.projectCover, ...saved };
  if (saved) return saved;
  // A removed chapter retains its cover with the independent timeline and edits.
  if (key.startsWith("timeline:")) {
    return Object.entries(library.editCovers ?? {}).find(([recordKey, record]) => recordKey.startsWith("chapter:") && record.timelineId === key.slice(9))?.[1] ?? {};
  }
  return {};
}

export function editCoverPaths(library: CoverLibrary): string[] {
  const images = [library.projectCover, library.editCoverDraft?.original, library.editCoverDraft?.generated,
    ...Object.values(library.editCovers ?? {}).flatMap(record => [record.image, record.draft?.original, record.draft?.generated])];
  return images.flatMap(image => image ? [image.originalPath, image.thumbnailPath].filter((path): path is string => Boolean(path)) : []);
}
