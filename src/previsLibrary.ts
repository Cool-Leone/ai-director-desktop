import { storyboardShotNumbers, type StoryboardShot } from "./storyboardShots.ts";

export type PrevisSource = { chapterId: string; chapterTitle: string; shotId: string; shotNumber: string };
export type PrevisUsage = PrevisSource & { generated: boolean; selected: boolean; available: boolean };
type Asset = { id: string; kind: string; source?: string; previsSources?: PrevisSource[] };
type Chapters = Record<string, { shots: StoryboardShot[] }>;
type Outline = readonly { id: string; title: string }[];
type VideoTask = { storyboardKind?: string; chapterId?: string; shotId?: string; shotNumber?: string; resultAssetId?: string };
export type PrevisEntry = { generated: boolean; selected: boolean; referenceVideo: boolean; usages: PrevisUsage[] };
export type PrevisFilter = "all" | "image" | "video" | "reference" | "original" | "clip";
export const isPrevisReferenceVideoSource = (source: string | undefined) =>
  source === "参考视频导入" || source === "TransNetV2 分镜片段";
export const previsSourceKey = (source: Pick<PrevisSource, "chapterId" | "shotId">) => JSON.stringify([source.chapterId, source.shotId]);

function generatedSources(chapters: Chapters, outline: Outline, tasks: readonly VideoTask[]) {
  const sources = new Map<string, PrevisSource[]>();
  const add = (id: string, source: PrevisSource) => {
    const existing = sources.get(id) ?? [];
    if (!existing.some(item => previsSourceKey(item) === previsSourceKey(source))) sources.set(id, [...existing, source]);
  };
  for (const [chapterId, chapter] of Object.entries(chapters)) {
    const numbers = storyboardShotNumbers(chapter.shots);
    chapter.shots.forEach((shot, index) => {
      const source = { chapterId, chapterTitle: outline.find(node => node.id === chapterId)?.title ?? "原章节", shotId: shot.id, shotNumber: numbers[index] };
      const ids = [...(shot.imageAssetIds ?? []), shot.imageAssetId, ...(shot.positionReferenceAssetIds ?? []), ...(shot.positionVideoAssetIds ?? []), shot.positionVideoAssetId];
      for (const id of ids) if (id) add(id, source);
    });
  }
  // Web results can arrive after their original shot has been removed.
  for (const task of tasks) {
    if (task.storyboardKind !== "position-video" || !task.chapterId || !task.shotId || !task.resultAssetId) continue;
    if (sources.get(task.resultAssetId)?.some(source => source.chapterId === task.chapterId && source.shotId === task.shotId)) continue;
    add(task.resultAssetId, { chapterId: task.chapterId, chapterTitle: outline.find(node => node.id === task.chapterId)?.title ?? "原章节", shotId: task.shotId, shotNumber: task.shotNumber ?? "未记录" });
  }
  return sources;
}

// Store origins on generated assets, so unlinking/re-extracting a shot does not
// discard history. Reference selections stay live and never duplicate files.
export function retainPrevisSources<T extends Asset>(assets: T[], chapters: Chapters, outline: Outline, tasks: readonly VideoTask[] = []): T[] {
  const generated = generatedSources(chapters, outline, tasks);
  let changed = false;
  const next = assets.map(asset => {
    const origins = new Map((asset.previsSources ?? []).map(source => [previsSourceKey(source), source]));
    for (const source of generated.get(asset.id) ?? []) {
      const key = previsSourceKey(source);
      if (source.shotNumber !== "未记录" || !origins.has(key)) origins.set(key, source);
    }
    const previsSources = [...origins.values()];
    if (!previsSources.length || JSON.stringify(previsSources) === JSON.stringify(asset.previsSources)) return asset;
    changed = true;
    return { ...asset, previsSources };
  });
  return changed ? next : assets;
}

export function buildPrevisIndex(assets: readonly Asset[], chapters: Chapters, outline: Outline, tasks: readonly VideoTask[] = []) {
  const index = new Map<string, PrevisEntry>();
  const available = new Map(assets.map(asset => [asset.id, asset]));
  const add = (id: string, source: PrevisSource | undefined, generated: boolean, selected: boolean) => {
    if (!available.has(id)) return;
    const entry = index.get(id) ?? { generated: false, selected: false, referenceVideo: false, usages: [] };
    entry.generated ||= generated;
    entry.selected ||= selected;
    if (source) {
      const node = outline.find(node => node.id === source.chapterId);
      const shots = chapters[source.chapterId]?.shots ?? [];
      const shotIndex = shots.findIndex(shot => shot.id === source.shotId);
      const current = entry.usages.find(usage => previsSourceKey(usage) === previsSourceKey(source));
      if (current) { current.generated ||= generated; current.selected ||= selected; }
      else entry.usages.push({ ...source, chapterTitle: node?.title ?? source.chapterTitle,
        shotNumber: shotIndex < 0 ? source.shotNumber : storyboardShotNumbers(shots)[shotIndex],
        generated, selected, available: Boolean(node && shotIndex >= 0) });
    }
    index.set(id, entry);
  };
  for (const asset of assets) {
    for (const source of asset.previsSources ?? []) add(asset.id, source, true, false);
    // Historical captures with no saved shot binding are still discoverable.
    if (/^(?:[23]D (?:预演|布景)截图|站位视频截图|豆包站位视频|AI 站位视频生成)$/.test(asset.source ?? "")
      || asset.kind === "image" && /^AI 分镜生成(?: · |$)/.test(asset.source ?? "")) add(asset.id, undefined, true, false);
  }
  for (const asset of assets) {
    if (asset.kind !== "video" || !isPrevisReferenceVideoSource(asset.source)) continue;
    const entry = index.get(asset.id) ?? { generated: false, selected: false, referenceVideo: false, usages: [] };
    entry.referenceVideo = true;
    entry.selected = true;
    index.set(asset.id, entry);
  }
  for (const [id, sources] of generatedSources(chapters, outline, tasks)) for (const source of sources) add(id, source, true, false);
  for (const [chapterId, chapter] of Object.entries(chapters)) {
    const numbers = storyboardShotNumbers(chapter.shots);
    chapter.shots.forEach((shot, i) => {
      const source = { chapterId, chapterTitle: outline.find(node => node.id === chapterId)?.title ?? "原章节", shotId: shot.id, shotNumber: numbers[i] };
      for (const id of new Set([...(shot.referenceAssetIds ?? []), ...(shot.poseReferenceAssetIds ?? [])])) add(id, source, false, true);
    });
  }
  return index;
}

export function matchesPrevisFilter(asset: Asset, entry: PrevisEntry | undefined, filter: PrevisFilter, chapterId = "", shotKey = "") {
  if (!entry) return false;
  const usages = entry.usages.filter(usage => (!chapterId || usage.chapterId === chapterId) && (!shotKey || previsSourceKey(usage) === shotKey));
  if ((chapterId || shotKey) && !usages.length) return false;
  if (filter === "original") return asset.source === "参考视频导入" && asset.kind === "video";
  if (filter === "clip") return asset.source === "TransNetV2 分镜片段" && asset.kind === "video";
  if (filter === "reference") return chapterId || shotKey ? usages.some(usage => usage.selected) : entry.selected;
  return filter === "all" || asset.kind === filter;
}
