import type { StoryboardShot } from "./storyboardShots";

export type AssetChapterAssignment = { chapterIds: string[]; isPublic: boolean };
type Asset = { id: string; url: string; originUrl?: string; originalPath?: string; localPath?: string; thumbnailPath?: string; sourceAssetId?: string; chapterIds?: string[]; previsSources?: { chapterId: string }[]; screenshotSource?: { chapterId?: string; timelineId: string } };
type Library = {
  assetChapterAssignments?: Record<string, AssetChapterAssignment>;
  visualAssets?: { id: string; chapterIds?: string[]; category: string; imageAssetId?: string; imageVersionIds?: string[] }[];
  storyboards?: Record<string, { shots: StoryboardShot[] }>;
  webVideoTasks?: { chapterId?: string; resultAssetId?: string }[];
  editTimelines?: { id: string; chapterId?: string }[];
};

// Use saved relationships rather than names or the currently selected timeline.
export function buildAssetChapterIndex(assets: readonly Asset[], chapters: readonly { id: string }[], library: Library) {
  const known = new Set(chapters.map(chapter => chapter.id));
  const result = new Map<string, AssetChapterAssignment>();
  const aliases = new Map<string, Set<string>>();
  const declared = new Set<string>();
  for (const asset of assets) {
    result.set(asset.id, { chapterIds: [], isPublic: false });
    for (const alias of [asset.url, asset.originalPath, asset.localPath, asset.thumbnailPath, asset.originUrl, asset.originUrl && `image-${asset.originUrl}`]) {
      if (!alias) continue;
      const ids = aliases.get(alias) ?? new Set<string>();
      ids.add(asset.id);
      aliases.set(alias, ids);
    }
  }
  const resolve = (alias: string | undefined) => {
    if (!alias) return undefined;
    if (result.has(alias)) return alias;
    const ids = aliases.get(alias);
    // A shared thumbnail or URL cannot identify one particular asset.
    return ids?.size === 1 ? ids.values().next().value : undefined;
  };
  const add = (alias: string | undefined, ids: readonly string[]) => {
    const id = resolve(alias);
    if (!id) return;
    const entry = result.get(id)!;
    if (ids.length) declared.add(id);
    entry.chapterIds = [...new Set([...entry.chapterIds, ...ids.filter(chapterId => known.has(chapterId))])];
  };
  for (const asset of assets) {
    const screenshot = asset.screenshotSource;
    const capturedChapter = screenshot?.chapterId ?? library.editTimelines?.find(timeline => timeline.id === screenshot?.timelineId)?.chapterId;
    add(asset.id, [...(asset.chapterIds ?? []), ...(asset.previsSources ?? []).map(source => source.chapterId), ...(capturedChapter ? [capturedChapter] : [])]);
  }
  const versionGroups: string[][] = [];
  const defaults = new Map<string, AssetChapterAssignment>();
  for (const visual of library.visualAssets ?? []) {
    const ids = visual.chapterIds ?? [];
    const members = [...new Set([...(visual.imageVersionIds ?? []), visual.imageAssetId, visual.category === "audio" ? `audio-${visual.id}` : undefined]
      .map(resolve).filter((id): id is string => Boolean(id)))];
    versionGroups.push(members);
    for (const id of members) {
      add(id, ids);
      const assignment = library.assetChapterAssignments?.[visual.id];
      if (assignment) defaults.set(id, assignment);
    }
  }
  for (const [chapterId, storyboard] of Object.entries(library.storyboards ?? {})) {
    for (const shot of storyboard.shots) {
      for (const alias of [...(shot.referenceAssetIds ?? []), ...(shot.poseReferenceAssetIds ?? []), ...(shot.imageAssetIds ?? []), shot.imageAssetId,
        ...(shot.videoAssetIds ?? []), shot.videoAssetId, ...(shot.positionReferenceAssetIds ?? []), ...(shot.positionVideoAssetIds ?? []), shot.positionVideoAssetId]) add(alias, [chapterId]);
    }
  }
  for (const task of library.webVideoTasks ?? []) if (task.chapterId) add(task.resultAssetId, [task.chapterId]);
  const locked = new Set<string>();
  for (const asset of assets) {
    const manual = library.assetChapterAssignments?.[asset.id] ?? defaults.get(asset.id);
    if (!manual) continue;
    locked.add(asset.id);
    result.set(asset.id, { chapterIds: [...new Set(manual.chapterIds.filter(id => known.has(id)))], isPublic: manual.isPublic });
  }
  // Versions share their asset's chapter evidence; public status requires an
  // explicit assignment. Edited descendants inherit their source's scope.
  const dependents = new Map<string, Map<string, boolean>>();
  const connect = (source: string, target: string, inheritPublic = false) => {
    if (source === target || locked.has(target)) return;
    const targets = dependents.get(source) ?? new Map<string, boolean>();
    targets.set(target, Boolean(targets.get(target)) || inheritPublic);
    dependents.set(source, targets);
  };
  for (const members of versionGroups) {
    for (const source of members) for (const target of members) connect(source, target);
  }
  for (const asset of assets) {
    const source = resolve(asset.sourceAssetId);
    if (source && !declared.has(asset.id)) connect(source, asset.id, true);
  }
  // Propagate until stable so nested copies, overlapping version lists and
  // cycles resolve independently of the order in which assets were loaded.
  const queue = [...result.keys()];
  const queued = new Set(queue);
  for (let i = 0; i < queue.length; i += 1) {
    const sourceId = queue[i];
    queued.delete(sourceId);
    const source = result.get(sourceId)!;
    for (const [targetId, inheritPublic] of dependents.get(sourceId) ?? []) {
      const target = result.get(targetId)!;
      const chapterIds = [...new Set([...target.chapterIds, ...source.chapterIds])];
      const isPublic = target.isPublic || inheritPublic && source.isPublic;
      if (chapterIds.length === target.chapterIds.length && isPublic === target.isPublic) continue;
      result.set(targetId, { chapterIds, isPublic });
      if (!queued.has(targetId)) { queue.push(targetId); queued.add(targetId); }
    }
  }
  return result;
}

/**
 * 旧版扁平筛选（all / public / unassigned / chapter:<id>）。
 * 剪辑页已改用 editAssetTree 的树节点，这里保留给存档兼容与单元测试；
 * 新代码请用 buildEditAssetTree 的 nodeIds。
 */
export function matchesAssetChapter(entry: AssetChapterAssignment | undefined, filter: string, includePublic: boolean): boolean {
  if (filter === "all") return true;
  if (filter === "public") return !!entry?.isPublic;
  if (filter === "unassigned") return !entry?.isPublic && !entry?.chapterIds.length;
  return !!entry && (entry.chapterIds.includes(filter.slice(8)) || includePublic && entry.isPublic);
}

export function validAssetChapterFilter(filter: string | undefined, chapters: readonly { id: string }[]): string {
  return filter && (["all", "public", "unassigned"].includes(filter) || chapters.some(chapter => filter === `chapter:${chapter.id}`)) ? filter : "all";
}
