// 一次性迁移：把项目素材复制（不移动、不删除）到 AI生成/资产/<分类>，
// 并把 project-content.json 中所有指向这些文件的路径重写为新位置。
//
// 用法：
//   node scripts/organize-library-assets.mjs [--dry-run] [--root <项目根目录>]
// 默认根目录：projects

import fs from "node:fs";
import path from "node:path";

const CATEGORY_FOLDER = path.join("AI生成", "资产");
const PATH_KEYS = new Set([
  "path", "localPath", "originalPath", "thumbnailPath", "referencePath",
  "audioPath", "downloadedPath", "generatedImages", "url", "originUrl",
]);
const IMAGE_CATEGORIES = new Set(["character", "scene", "prop"]);
const CATEGORY_NAMES = {
  character: "角色", scene: "场景", prop: "道具", audio: "音频", video: "视频",
  chat: "对话", import: "导入", other: "其他",
};

const argv = process.argv.slice(2);
const dryRun = argv.includes("--dry-run");
const rootArg = argv.indexOf("--root");
const projectsRoot = path.resolve(rootArg >= 0 ? argv[rootArg + 1] : "projects");
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);

const normalize = (value) => value.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
const stripDevice = (value) => value.replace(/^\/\/\?\//, "").replace(/^\\\\\?\\/, "");
const isPathLike = (value) => typeof value === "string" && value.length > 0
  && !value.startsWith("data:") && !/^https?:\/\//i.test(value)
  && /^(?:[A-Za-z]:[\\/]|\\\\|\/\/|\.{0,2}[\\/]|assets[\\/])/i.test(value);
const resolveProjectPath = (projectRoot, value) => {
  const cleaned = stripDevice(value);
  return path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(projectRoot, cleaned);
};
const inside = (projectRoot, file) => normalize(file).startsWith(normalize(projectRoot) + "/");
const pathValues = (asset) => Object.entries(asset)
  .filter(([key, value]) => PATH_KEYS.has(key) || /generatedImages/i.test(key))
  .flatMap(([, value]) => Array.isArray(value) ? value.filter(isPathLike) : isPathLike(value) ? [value] : []);

function buildCategoryMap(content) {
  const library = content.mediaLibrary || {};
  const assets = Array.isArray(library.assets) ? library.assets : [];
  const result = new Map();
  const assign = (id, category) => { if (id && !result.has(id)) result.set(id, category); };
  const findAsset = (predicate) => assets.find(predicate);

  // 编辑结果不再单独成类：属于角色/场景/道具的编辑素材进对应分类，其余进「其他」。
  // 预演分类已下线，历史分镜素材统一归入「其他」。
  const editedIds = new Set(assets.filter((asset) => asset.editorGenerated === true
    || /^(?:图片编辑|素材编辑|视频截图|AI 图片处理(?: · .+)?)$/.test(asset.source ?? "")).map((asset) => asset.id));
  for (const visual of library.visualAssets || []) {
    if (visual.category !== "audio") continue;
    const audio = findAsset((asset) => asset.kind === "audio" && !editedIds.has(asset.id)
      && pathValues(asset).some((p) => normalize(p) === normalize(visual.audioPath ?? "~~")));
    if (audio) assign(audio.id, "audio");
  }
  for (const visual of library.visualAssets || []) {
    if (!IMAGE_CATEGORIES.has(visual.category)) continue;
    const ids = [...new Set([...(visual.imageVersionIds || []), visual.imageAssetId].filter(Boolean))];
    for (const id of ids) {
      const image = findAsset((asset) => asset.kind === "image" && (
        asset.id === id || (asset.originUrl && (asset.originUrl === id || `image-${asset.originUrl}` === id)) || asset.url === id
      ));
      if (image) assign(image.id, visual.category);
    }
  }
  const storyboardRefs = new Set();
  const storyboardVideoIds = new Set();
  for (const board of Object.values(library.storyboards || {})) {
    for (const shot of board?.shots || []) {
      for (const id of [...(shot.imageAssetIds || []), shot.imageAssetId].filter(Boolean)) storyboardRefs.add(id);
      for (const id of [...(shot.videoAssetIds || []), shot.videoAssetId].filter(Boolean)) storyboardVideoIds.add(id);
    }
  }
  for (const id of storyboardRefs) {
    if (editedIds.has(id)) continue;
    assign((findAsset((asset) => asset.id === id) || {}).id, "other");
  }
  for (const asset of assets) {
    if (editedIds.has(asset.id)) continue;
    if (asset.kind === "video" && (storyboardVideoIds.has(asset.id) || /^(?:AI 分镜生成|分镜视频替换)(?: · |$)/.test(asset.source ?? ""))) assign(asset.id, "video");
  }
  for (const asset of assets) {
    // 未关联角色/场景/道具的编辑素材直接归「其他」，不再按对话/导入细分。
    if (editedIds.has(asset.id)) { assign(asset.id, "other"); continue; }
    if (asset.chatOrigin) assign(asset.id, "chat");
    // 只有剪辑页导入（或历史本地文件导入）进「导入」；聊天参考图、拉片参考视频等进「其他」。
    const localFileImport = asset.source === "本地导入"
      || (asset.source === "音频资产" && /[/\\]assets[/\\]local-imports[/\\]/i.test(asset.originalPath ?? asset.localPath ?? ""));
    const importCategory = asset.libraryCategory ? asset.libraryCategory === "import" : localFileImport;
    if (importCategory) assign(asset.id, "import");
    assign(asset.id, "other");
  }
  return result;
}

function organizeProject(projectRoot) {
  const contentPath = path.join(projectRoot, "project-content.json");
  if (!fs.existsSync(contentPath)) return null;
  const content = JSON.parse(fs.readFileSync(contentPath, "utf8"));
  const categoryMap = buildCategoryMap(content);
  const files = new Map();
  for (const asset of content.mediaLibrary?.assets || []) {
    const category = categoryMap.get(asset.id);
    if (!category) continue;
    for (const value of pathValues(asset)) {
      const absolute = resolveProjectPath(projectRoot, value);
      if (!inside(projectRoot, absolute)) continue;
      const key = normalize(absolute);
      if (!files.has(key)) files.set(key, { absolute, category });
    }
  }

  const mapping = new Map();
  const used = new Set();
  const report = { copied: 0, alreadyOrganized: 0, missing: 0, byCategory: {} };
  for (const [key, { absolute, category }] of files) {
    if (!fs.existsSync(absolute)) { report.missing += 1; continue; }
    const relativeOld = path.relative(projectRoot, absolute).replace(/\\/g, "/");
    // 缩略图由 relocate-thumbnails.mjs 统一放到 assets/缩略图，不能再复制回分类目录。
    if (relativeOld.startsWith("assets/素材库/") || relativeOld.startsWith("assets/缩略图/") || relativeOld.startsWith("AI生成/资产/")) { report.alreadyOrganized += 1; continue; }
    const folder = path.join(projectRoot, CATEGORY_FOLDER, CATEGORY_NAMES[category] || CATEGORY_NAMES.other);
    let destination = path.join(folder, path.basename(absolute));
    let suffix = 0;
    while (used.has(normalize(destination)) || (fs.existsSync(destination) && normalize(destination) !== key)) {
      suffix += 1;
      const extension = path.extname(absolute);
      destination = path.join(folder, `${path.basename(absolute, extension)}-${suffix}${extension}`);
    }
    used.add(normalize(destination));
    if (!dryRun) {
      fs.mkdirSync(folder, { recursive: true });
      fs.copyFileSync(absolute, destination);
    }
    const replacement = destination.replace(/\\/g, "/");
    mapping.set(key, replacement);
    mapping.set(normalize(relativeOld), replacement);
    report.copied += 1;
    const name = CATEGORY_NAMES[category] || CATEGORY_NAMES.other;
    report.byCategory[name] = (report.byCategory[name] || 0) + 1;
  }

  const replaceStrings = (value) => {
    if (typeof value === "string") {
      if (!isPathLike(value)) return value;
      const key = normalize(resolveProjectPath(projectRoot, value));
      return mapping.get(key) ?? mapping.get(normalize(value)) ?? value;
    }
    if (Array.isArray(value)) return value.map(replaceStrings);
    if (value && typeof value === "object") {
      const output = {};
      for (const [key, item] of Object.entries(value)) output[key] = replaceStrings(item);
      return output;
    }
    return value;
  };
  const updated = replaceStrings(content);
  let replacementCount = 0;
  const countStrings = (value) => {
    if (typeof value === "string") {
      if (!isPathLike(value)) return;
      const key = normalize(resolveProjectPath(projectRoot, value));
      if (mapping.has(key) || mapping.has(normalize(value))) replacementCount += 1;
    } else if (Array.isArray(value)) value.forEach(countStrings);
    else if (value && typeof value === "object") Object.values(value).forEach(countStrings);
  };
  countStrings(content);

  if (!dryRun && replacementCount > 0) {
    fs.copyFileSync(contentPath, `${contentPath}.before-library-reorg-${stamp}`);
    fs.writeFileSync(contentPath, JSON.stringify(updated, null, 2) + "\n", "utf8");
  }
  return { ...report, pathsRewritten: replacementCount, assets: (content.mediaLibrary?.assets || []).length };
}

if (!fs.existsSync(projectsRoot)) throw new Error(`项目根目录不存在：${projectsRoot}`);
console.log(`模式：${dryRun ? "预演（不写文件）" : "执行（复制 + 重写路径；原文件保留）"}`);
for (const entry of fs.readdirSync(projectsRoot, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const projectRoot = path.join(projectsRoot, entry.name);
  if (!fs.existsSync(path.join(projectRoot, "project.json"))) continue;
  const report = organizeProject(projectRoot);
  if (!report) { console.log(`${entry.name}: 无 project-content.json，跳过`); continue; }
  console.log(`\n${entry.name}`);
  console.log(`  素材条目 ${report.assets}，复制 ${report.copied}，已归类跳过 ${report.alreadyOrganized}，缺失 ${report.missing}，重写路径 ${report.pathsRewritten}`);
  console.log(`  分类：${JSON.stringify(report.byCategory)}`);
}
