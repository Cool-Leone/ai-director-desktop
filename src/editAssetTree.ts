import type { AssetChapterAssignment } from "./editAssetChapters";

/** 素材库一级分类（与素材库页共用同一套判定）。 */
export type EditLibraryCategory =
  | "character" | "scene" | "prop" | "audio" | "video" | "chat" | "import" | "other";

/** 章节下的第三级：按媒体类型切分，互斥且可加总。 */
export type EditChapterBucket = "image" | "video" | "audio";

export const editLibraryCategoryLabels: Record<EditLibraryCategory, string> = {
  character: "角色", scene: "场景", prop: "道具", audio: "音频", video: "视频",
  chat: "对话", import: "导入", other: "其他",
};

export const editChapterBucketLabels: Record<EditChapterBucket, string> = {
  image: "图片", video: "视频", audio: "音频",
};

export const EDIT_ASSET_LIBRARY_ALL = "library:all";
export const EDIT_ASSET_LIBRARY_PUBLIC = "library:public";
export const EDIT_ASSET_LIBRARY_UNASSIGNED = "library:unassigned";
export const EDIT_ASSET_CHAPTERS_ALL = "chapters:all";

const LIBRARY_PREFIX = "library:";
const CHAPTER_PREFIX = "chapter:";
const CHAPTER_BUCKETS: readonly EditChapterBucket[] = ["image", "video", "audio"];
const LIBRARY_NODES = new Set<string>([
  EDIT_ASSET_LIBRARY_ALL, EDIT_ASSET_LIBRARY_PUBLIC, EDIT_ASSET_LIBRARY_UNASSIGNED,
  ...Object.keys(editLibraryCategoryLabels).map(category => `${LIBRARY_PREFIX}${category}`),
  ...["chat", "import"].flatMap(category => (["image", "video", "audio"] as const).map(kind => `${LIBRARY_PREFIX}${category}:${kind}`)),
]);

export type VisualImageCategory = "character" | "scene" | "prop";

/** 角色/场景/道具图片的归属索引：素材库与剪辑页共用，避免两套判定漂移。 */
export function buildVisualImageCategoryIndex<A extends { id: string; kind: string; url: string; originUrl?: string }>(
  assets: readonly A[],
  visualAssets: readonly { category: string; imageAssetId?: string; imageVersionIds?: string[] }[],
): Map<string, VisualImageCategory> {
  const categories = new Map<string, VisualImageCategory>();
  for (const visualAsset of visualAssets) {
    const category = visualAsset.category;
    if (category !== "character" && category !== "scene" && category !== "prop") continue;
    const ids = [...new Set([...(visualAsset.imageVersionIds ?? []), ...(visualAsset.imageAssetId ? [visualAsset.imageAssetId] : [])])];
    for (const imageId of ids) {
      const image = assets.find(asset => asset.kind === "image"
        && (asset.id === imageId || asset.originUrl === imageId || (asset.originUrl && `image-${asset.originUrl}` === imageId) || asset.url === imageId));
      if (image && !categories.has(image.id)) categories.set(image.id, category);
    }
  }
  return categories;
}

export type EditAssetKind = "image" | "video" | "audio";

export type EditAssetClassifierInput = {
  id: string;
  kind: EditAssetKind;
  editorGenerated: boolean;
  /** 属于「导入」分类：仅剪辑页导入并明确标记的素材，不含来源不明的历史素材与参考素材。 */
  imported: boolean;
  chat: boolean;
  capture: boolean;
  libraryCategory?: "import" | "other";
  storyboardVideo?: boolean;
};

export type EditAssetClassifierContext = {
  /** 角色/场景/道具图片索引，见 buildVisualImageCategoryIndex。 */
  imageCategories: ReadonlyMap<string, VisualImageCategory>;
  /** `audio-<visualAssetId>` 形式的音频资产已存在。 */
  audioAssetIds: ReadonlySet<string>;
  /** 历史预演“生成结果”命中的素材；预演分类已下线，统一归入「其他」。 */
  previsIds: ReadonlySet<string>;
};

/**
 * 唯一的分类判定：素材库页与剪辑页都走这里，避免“编辑/对话/导入/其他”在两处漂移。
 * 编辑结果不再单独成类：属于角色/场景/道具的编辑素材进对应分类，其余进「其他」。
 * 优先级：编辑素材的主体分类 > 音频资产 > 角色/场景/道具 > 历史预演素材（其他） > 对话 > 导入 > 其他 > 视频。
 * 结果互斥，因此树上同级计数可以相加。
 */
export function classifyEditAsset(asset: EditAssetClassifierInput, context: EditAssetClassifierContext): EditLibraryCategory {
  if (asset.editorGenerated) return context.imageCategories.get(asset.id) ?? "other";
  if (context.audioAssetIds.has(asset.id)) return "audio";
  const imageCategory = context.imageCategories.get(asset.id);
  if (imageCategory) return imageCategory;
  if (context.previsIds.has(asset.id)) return "other";
  if (asset.storyboardVideo) return "video";
  if (asset.chat) return "chat";
  if (asset.libraryCategory) return asset.libraryCategory;
  if (asset.imported) return "import";
  if (asset.capture) return "other";
  if (asset.kind === "video") return "video";
  return "other";
}

/** 与 localMediaImport.isLocalImportedAsset 的来源判定保持一致。 */
export function isLocalImportedSource(source: string | undefined): boolean {
  return ["本地导入", "导入参考图", "参考视频导入"].includes(source ?? "");
}

export type EditAssetTreeRow = {
  id: string;
  label: string;
  /** 2 = 二级（分类 / 章节），3 = 三级（子分类）。 */
  depth: 2 | 3;
  count: number;
  hasChildren: boolean;
  /**
   * 跨分类标记（公共素材）：与上面的分类重叠，不可与分类计数相加。
   * 界面上单独分隔，避免被当成分类。
   */
  marker?: boolean;
};

export type EditAssetTreeGroup = {
  id: "library" | "chapters";
  label: string;
  /** 点分组标题时选中的节点。 */
  selectId: string;
  count: number;
  rows: EditAssetTreeRow[];
};

export function editAssetNodePath(groups: readonly EditAssetTreeGroup[], id: string): string {
  for (const group of groups) {
    if (group.selectId === id) return group.label;
    const row = group.rows.find(item => item.id === id);
    if (!row) continue;
    const parentId = parentOf(id);
    const parent = parentId ? group.rows.find(item => item.id === parentId) : undefined;
    return [group.label, parent?.label, row.label].filter(Boolean).join(" / ");
  }
  return groups[0]?.label ?? "全部素材";
}

export type EditAssetTreeInput<T extends { id: string }> = {
  assets: readonly T[];
  /** 每个素材必须返回唯一分类，计数才能相加。 */
  classify: (asset: T) => EditLibraryCategory;
  chapterOf: (assetId: string) => AssetChapterAssignment | undefined;
  chapters: readonly { id: string; label: string }[];
  /** 当前选中项：计数归零也要留在树上，否则树会在鼠标底下塌掉。 */
  selected?: string;
};

/** 旧的存档值（all / public / unassigned / chapter:<id>）迁移成树节点 id。 */
export function normalizeEditAssetNode(saved: string | undefined, chapters: readonly { id: string }[]): string {
  if (!saved) return EDIT_ASSET_LIBRARY_ALL;
  if (saved === "all") return EDIT_ASSET_LIBRARY_ALL;
  if (saved === "public") return EDIT_ASSET_LIBRARY_PUBLIC;
  // 未归属已不再是可见目录入口，历史筛选状态回到全部素材。
  if (saved === "unassigned" || saved === EDIT_ASSET_LIBRARY_UNASSIGNED) return EDIT_ASSET_LIBRARY_ALL;
  if (saved === EDIT_ASSET_CHAPTERS_ALL) return chapters.length ? saved : EDIT_ASSET_LIBRARY_ALL;
  // 预演/编辑分类已下线：历史筛选状态迁移到「其他」，章节预演桶回到章节本身。
  if (saved === "library:previs" || saved.startsWith("library:previs:")) return "library:other";
  if (saved === "library:edit") return "library:other";
  if (saved.startsWith(LIBRARY_PREFIX)) return LIBRARY_NODES.has(saved) ? saved : EDIT_ASSET_LIBRARY_ALL;
  if (saved.startsWith(CHAPTER_PREFIX)) {
    const rest = saved.slice(CHAPTER_PREFIX.length);
    const index = rest.indexOf(":");
    const chapterId = index < 0 ? rest : rest.slice(0, index);
    const bucket = index < 0 ? "" : rest.slice(index + 1);
    if (!chapters.some(chapter => chapter.id === chapterId)) return EDIT_ASSET_LIBRARY_ALL;
    if (bucket === "previs") return `${CHAPTER_PREFIX}${chapterId}`;
    if (bucket && !(CHAPTER_BUCKETS as readonly string[]).includes(bucket)) return EDIT_ASSET_LIBRARY_ALL;
    return saved;
  }
  return EDIT_ASSET_LIBRARY_ALL;
}

/** 树的父节点；二级与分组标题没有父节点。 */
export function parentOf(id: string): string | undefined {
  if (id.startsWith(CHAPTER_PREFIX)) {
    const rest = id.slice(CHAPTER_PREFIX.length);
    return rest.includes(":") ? `${CHAPTER_PREFIX}${rest.slice(0, rest.indexOf(":"))}` : undefined;
  }
  if (id.startsWith(LIBRARY_PREFIX)) {
    const rest = id.slice(LIBRARY_PREFIX.length);
    return rest.includes(":") ? `${LIBRARY_PREFIX}${rest.slice(0, rest.indexOf(":"))}` : undefined;
  }
  return undefined;
}

/**
 * 一个素材命中的全部节点。计数和网格筛选都从这里派生，不存在第二套规则。
 * 二级分类互斥；章节可多挂，因此跨章节求和会大于总数（界面上已用分组标题区分）。
 */
export function editAssetNodeIds<T extends { id: string; kind: EditAssetKind }>(asset: T, input: EditAssetTreeInput<T>): string[] {
  const ids = [EDIT_ASSET_LIBRARY_ALL];
  const category = input.classify(asset);
  ids.push(`${LIBRARY_PREFIX}${category}`);
  if (category === "chat" || category === "import") ids.push(`${LIBRARY_PREFIX}${category}:${asset.kind}`);
  const entry = input.chapterOf(asset.id);
  const isPublic = Boolean(entry?.isPublic);
  const chapterIds = entry?.chapterIds ?? [];
  if (isPublic) ids.push(EDIT_ASSET_LIBRARY_PUBLIC);
  if (!isPublic && !chapterIds.length) ids.push(EDIT_ASSET_LIBRARY_UNASSIGNED);
  // 公共素材恒共享到各个章节；分类视图里的“公共素材”节点仍按显式标记统计。
  const targets = isPublic ? input.chapters.map(chapter => chapter.id) : chapterIds;
  if (targets.length) {
    ids.push(EDIT_ASSET_CHAPTERS_ALL);
    for (const chapterId of new Set(targets)) {
      ids.push(`${CHAPTER_PREFIX}${chapterId}`, `${CHAPTER_PREFIX}${chapterId}:${asset.kind}`);
    }
  }
  return ids;
}

export function buildEditAssetTree<T extends { id: string; kind: EditAssetKind }>(input: EditAssetTreeInput<T>) {
  const nodeIds = new Map<string, Set<string>>();
  const classes = new Map<string, EditLibraryCategory>();
  const counts = new Map<string, number>();
  for (const asset of input.assets) {
    const ids = editAssetNodeIds(asset, input);
    nodeIds.set(asset.id, new Set(ids));
    classes.set(asset.id, input.classify(asset));
    for (const id of nodeIds.get(asset.id)!) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const count = (id: string) => counts.get(id) ?? 0;
  const selected = input.selected ?? "";
  const keep = (id: string) => count(id) > 0 || id === selected;
  const row = (id: string, label: string, depth: 2 | 3, hasChildren = false): EditAssetTreeRow => ({ id, label, depth, hasChildren, count: count(id) });

  const libraryRows: EditAssetTreeRow[] = [];
  for (const category of ["character", "scene", "prop", "audio", "video"] as const) {
    const id = `${LIBRARY_PREFIX}${category}`;
    if (keep(id)) libraryRows.push(row(id, editLibraryCategoryLabels[category], 2));
  }
  for (const category of ["chat", "import"] as const) {
    const id = `${LIBRARY_PREFIX}${category}`;
    const children = (["image", "video", "audio"] as const).filter(kind => keep(`${id}:${kind}`));
    if (!keep(id)) continue;
    libraryRows.push(row(id, editLibraryCategoryLabels[category], 2, children.length > 0));
    for (const kind of children) libraryRows.push(row(`${id}:${kind}`, editChapterBucketLabels[kind], 3));
  }
  const otherId = `${LIBRARY_PREFIX}other`;
  if (keep(otherId)) libraryRows.push(row(otherId, editLibraryCategoryLabels.other, 2));
  // 公共素材是跨分类标记，与上面的分类有重叠，因此加 marker 让界面单独分组。
  if (keep(EDIT_ASSET_LIBRARY_PUBLIC)) libraryRows.push({ ...row(EDIT_ASSET_LIBRARY_PUBLIC, "公共素材", 2), marker: true });

  const groups: EditAssetTreeGroup[] = [{
    id: "library", label: "全部素材", selectId: EDIT_ASSET_LIBRARY_ALL, count: count(EDIT_ASSET_LIBRARY_ALL), rows: libraryRows,
  }];

  if (input.chapters.length) {
    const chapterRows: EditAssetTreeRow[] = [];
    for (const chapter of input.chapters) {
      const chapterId = `${CHAPTER_PREFIX}${chapter.id}`;
      // 章节是大纲骨架：即使 0 项也保留，否则用户找不到空章。
      const buckets = CHAPTER_BUCKETS.filter(bucket => count(`${chapterId}:${bucket}`) > 0 || `${chapterId}:${bucket}` === selected);
      chapterRows.push(row(chapterId, chapter.label, 2, buckets.length > 0));
      for (const bucket of buckets) chapterRows.push(row(`${chapterId}:${bucket}`, editChapterBucketLabels[bucket], 3));
    }
    groups.push({ id: "chapters", label: "全部章节", selectId: EDIT_ASSET_CHAPTERS_ALL, count: count(EDIT_ASSET_CHAPTERS_ALL), rows: chapterRows });
  }
  return { groups, nodeIds, classes };
}
