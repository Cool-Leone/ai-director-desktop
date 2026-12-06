// 新素材自动归档：保存项目时，把仍留在旧目录（assets/images、assets/videos 等）
// 且已能判断分类的素材复制（不移动、不删除）到 AI生成/资产/<分类>，并重写路径。
// 主体说明由 Rust 后端写同名 .txt 旁车文件；缩略图仍归档到 assets/缩略图。
// 分类规则与 scripts/organize-library-assets.mjs 保持一致。

import { isEditorGeneratedAsset } from "./editedAssets";
import { isImportLibraryAsset } from "./localMediaImport";

type LibraryAsset = {
  id: string;
  kind?: string;
  source: string;
  chatOrigin?: unknown;
  originUrl?: string;
  url?: string;
  editorGenerated?: boolean;
  libraryCategory?: "import" | "other";
  [key: string]: unknown;
};
type VisualAsset = {
  id: string;
  category?: string;
  imageAssetId?: string;
  imageVersionIds?: string[];
  audioPath?: string;
};
type StoryboardShot = {
  imageAssetIds?: string[];
  imageAssetId?: string;
  videoAssetIds?: string[];
  videoAssetId?: string;
};
type OrganizeContent = {
  mediaLibrary?: {
    assets?: LibraryAsset[];
    visualAssets?: VisualAsset[];
    storyboards?: Record<string, { shots?: StoryboardShot[] }>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
};

type Category = "character" | "scene" | "prop" | "audio" | "video" | "chat" | "import" | "other";
const CATEGORY_NAMES: Record<Category, string> = {
  character: "角色", scene: "场景", prop: "道具", audio: "音频", video: "视频",
  chat: "对话", import: "导入", other: "其他",
};
const IMAGE_CATEGORIES = new Set(["character", "scene", "prop"]);
const PATH_KEYS = new Set([
  "path", "localPath", "originalPath", "thumbnailPath", "referencePath",
  "audioPath", "downloadedPath", "generatedImages", "url", "originUrl",
]);

const normalize = (value: string) => value.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
const stripDevice = (value: string) => value.replace(/^\/\/\?\//, "").replace(/^\\\\\?\\/, "");
const isPathLike = (value: unknown): value is string => typeof value === "string" && value.length > 0
  && !value.startsWith("data:") && !/^https?:\/\//i.test(value)
  && /^(?:[A-Za-z]:[\\/]|\\\\|\/\/|\.{0,2}[\\/]|assets[\\/])/i.test(value);
const absolutePath = (projectRoot: string, value: string) => {
  const cleaned = stripDevice(value);
  return /^[A-Za-z]:[\\/]/.test(cleaned) ? cleaned : `${projectRoot.replace(/[\\/]+$/, "")}/${cleaned.replace(/^\.\//, "")}`;
};
const pathValues = (asset: LibraryAsset): string[] => Object.entries(asset)
  .filter(([key]) => PATH_KEYS.has(key) || /generatedImages/i.test(key))
  .flatMap(([, value]) => Array.isArray(value) ? value.filter(isPathLike) : isPathLike(value) ? [value] : []);

function buildCategoryMap(content: OrganizeContent): Map<string, Category> {
  const library = content.mediaLibrary ?? {};
  const assets = library.assets ?? [];
  const result = new Map<string, Category>();
  const assign = (id: string | undefined, category: Category) => {
    if (id && !result.has(id)) result.set(id, category);
  };

  // 编辑结果不再单独成类：属于角色/场景/道具的编辑素材进对应分类，其余进「其他」。
  const editedIds = new Set(assets.filter(isEditorGeneratedAsset).map((asset) => asset.id));
  const audioPath = new Set(
    (library.visualAssets ?? []).filter((visual) => visual.category === "audio" && visual.audioPath).map((visual) => normalize(visual.audioPath!)),
  );
  for (const asset of assets) {
    if (asset.kind === "audio" && !editedIds.has(asset.id)
      && pathValues(asset).some((value) => audioPath.has(normalize(value)))) assign(asset.id, "audio");
  }
  for (const visual of library.visualAssets ?? []) {
    if (!visual.category || !IMAGE_CATEGORIES.has(visual.category)) continue;
    const ids = [...new Set([...(visual.imageVersionIds ?? []), visual.imageAssetId].filter(Boolean))] as string[];
    for (const id of ids) {
      const image = assets.find((asset) => asset.kind === "image" && (
        asset.id === id || (asset.originUrl && (asset.originUrl === id || `image-${asset.originUrl}` === id)) || asset.url === id
      ));
      if (image) assign(image.id, visual.category as Category);
    }
  }
  const storyboardImages = new Set<string>();
  const storyboardVideos = new Set<string>();
  for (const board of Object.values(library.storyboards ?? {})) {
    for (const shot of board?.shots ?? []) {
      for (const id of [...(shot.imageAssetIds ?? []), shot.imageAssetId].filter(Boolean) as string[]) storyboardImages.add(id);
      for (const id of [...(shot.videoAssetIds ?? []), shot.videoAssetId].filter(Boolean) as string[]) storyboardVideos.add(id);
    }
  }
  // 预演分类已下线：历史分镜图片归入「其他」。
  for (const id of storyboardImages) {
    if (editedIds.has(id)) continue;
    assign((assets.find((asset) => asset.id === id) ?? {}).id, "other");
  }
  for (const asset of assets) {
    if (editedIds.has(asset.id)) continue;
    const storyboardVideo = asset.kind === "video" && (storyboardVideos.has(asset.id) || /^(?:AI 分镜生成|分镜视频替换)(?: · |$)/.test(asset.source ?? ""));
    if (storyboardVideo) assign(asset.id, "video");
  }
  for (const asset of assets) {
    // 未关联角色/场景/道具的编辑素材直接归「其他」，不再按对话/导入细分。
    if (editedIds.has(asset.id)) { assign(asset.id, "other"); continue; }
    if (asset.chatOrigin) assign(asset.id, "chat");
    if (isImportLibraryAsset(asset)) assign(asset.id, "import");
    assign(asset.id, "other");
  }
  return result;
}

function rewriteStrings(value: unknown, mapping: Map<string, string>): unknown {
  if (typeof value === "string") {
    if (!isPathLike(value)) return value;
    return mapping.get(normalize(stripDevice(value))) ?? mapping.get(normalize(value)) ?? value;
  }
  if (Array.isArray(value)) return value.map((item) => rewriteStrings(item, mapping));
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) output[key] = rewriteStrings(item, mapping);
    return output;
  }
  return value;
}

/** 返回可能已更新路径的项目内容；复制失败的文件保留原路径，不影响保存。 */
export async function autoArchiveLibraryAssets(
  content: OrganizeContent,
  projectRoot: string,
  copyFile: (sourcePath: string, outputPath: string) => Promise<void>,
): Promise<OrganizeContent> {
  const root = normalize(projectRoot);
  const assets = content.mediaLibrary?.assets ?? [];
  if (!assets.length) return content;
  const categoryMap = buildCategoryMap(content);
  const files = new Map<string, { source: string; category: Category; thumbnail: boolean }>();
  for (const asset of assets) {
    const category = categoryMap.get(asset.id);
    if (!category) continue;
    // 缩略图字段：所有素材的 thumbnailPath，以及图片素材的 url。
    // 视频/音频的 url 指向媒体本体，不能当缩略图处理。
    const thumbnailPaths = new Set<string>();
    for (const key of ["thumbnailPath", ...(asset.kind === "image" ? ["url"] : [])]) {
      const value = asset[key];
      if (isPathLike(value)) thumbnailPaths.add(normalize(absolutePath(projectRoot, value)));
    }
    for (const [key, value] of Object.entries(asset)) {
      if (!(PATH_KEYS.has(key) || /generatedImages/i.test(key))) continue;
      const values = Array.isArray(value) ? value.filter(isPathLike) : isPathLike(value) ? [value] : [];
      for (const item of values) {
        const absolute = normalize(absolutePath(projectRoot, item));
        if (!absolute.startsWith(root + "/")) continue;
        if (absolute.includes("/assets/素材库/") || absolute.includes("/assets/缩略图/") || absolute.includes("/ai生成/资产/")) continue;
        const thumbnail = thumbnailPaths.has(absolute);
        const existing = files.get(absolute);
        // 本体路径优先于缩略图路径：同一文件被两者引用时，归入素材分类目录。
        if (!existing || (thumbnail && !existing.thumbnail)) {
          files.set(absolute, { source: item, category, thumbnail });
        }
      }
    }
  }
  if (!files.size) return content;

  const mapping = new Map<string, string>();
  const used = new Set<string>();
  for (const [key, { source, category, thumbnail }] of files) {
    const separator = Math.max(source.lastIndexOf("/"), source.lastIndexOf("\\"));
    const name = source.slice(separator + 1);
    const extensionIndex = name.lastIndexOf(".");
    const folder = thumbnail
      ? `${projectRoot}/assets/缩略图`
      : `${projectRoot}/AI生成/资产/${CATEGORY_NAMES[category]}`;
    let destination = `${folder}/${name}`;
    let suffix = 0;
    while (used.has(normalize(destination))) {
      suffix += 1;
      destination = extensionIndex > 0
        ? `${folder}/${name.slice(0, extensionIndex)}-${suffix}${name.slice(extensionIndex)}`
        : `${folder}/${name}-${suffix}`;
    }
    used.add(normalize(destination));
    try {
      await copyFile(source, destination);
    } catch {
      continue;
    }
    mapping.set(key, destination.replace(/\//g, "\\"));
    mapping.set(normalize(stripDevice(source)), destination.replace(/\//g, "\\"));
  }
  if (!mapping.size) return content;
  return rewriteStrings(content, mapping) as OrganizeContent;
}
