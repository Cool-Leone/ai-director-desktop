// 一次性迁移：把 assets/素材库/编辑 下的编辑素材按主体归入角色/场景/道具/其他，
// 并重写 project-content.json 中所有指向旧位置的路径。采用复制（不删除原文件），可重复执行。
//
// 用法：node scripts/reclassify-edited-assets.mjs [--dry-run] [--root <项目根目录>]
import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const dryRun = argv.includes("--dry-run");
const rootArg = argv.indexOf("--root");
const projectsRoot = path.resolve(rootArg >= 0 ? argv[rootArg + 1] : "projects");
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
const CATEGORY_FOLDER = path.join("assets", "素材库");
const OLD_FOLDER = path.join(CATEGORY_FOLDER, "编辑");
const CATEGORY_NAMES = { character: "角色", scene: "场景", prop: "道具", other: "其他" };
const PATH_KEYS = new Set([
  "path", "localPath", "originalPath", "thumbnailPath", "referencePath",
  "audioPath", "downloadedPath", "generatedImages", "url", "originUrl",
]);

const normalize = (value) => value.replace(/\\/g, "/").toLowerCase();
const isPathLike = (value) => typeof value === "string" && value.length > 0
  && !value.startsWith("data:") && !/^https?:\/\//i.test(value)
  && /^(?:[A-Za-z]:[\\/]|\\\\|\/\/|\.{0,2}[\\/]|assets[\\/])/i.test(value);
const absolute = (projectRoot, value) => path.isAbsolute(value) ? path.resolve(value) : path.resolve(projectRoot, value);

function editedCategoryMap(content) {
  const library = content.mediaLibrary ?? {};
  const assets = library.assets ?? [];
  const edited = new Set(assets.filter((asset) => asset.editorGenerated === true
    || /^(?:图片编辑|素材编辑|视频截图|AI 图片处理(?: · .+)?)$/.test(asset.source ?? "")).map((asset) => asset.id));
  const byId = new Map(assets.map((asset) => [asset.id, asset]));
  const semantic = new Map();
  for (const visual of library.visualAssets ?? []) {
    if (!["character", "scene", "prop"].includes(visual.category)) continue;
    const ids = [...new Set([...(visual.imageVersionIds ?? []), visual.imageAssetId].filter(Boolean))];
    for (const id of ids) {
      const asset = byId.get(id) ?? assets.find((item) => item.kind === "image" && (
        item.id === id || (item.originUrl && (item.originUrl === id || `image-${item.originUrl}` === id)) || item.url === id
      ));
      if (asset && !semantic.has(asset.id)) semantic.set(asset.id, visual.category);
    }
  }
  const result = new Map();
  for (const id of edited) result.set(id, semantic.get(id) ?? "other");
  return result;
}

function reclassifyProject(projectRoot) {
  const contentPath = path.join(projectRoot, "project-content.json");
  if (!fs.existsSync(contentPath)) return null;
  const content = JSON.parse(fs.readFileSync(contentPath, "utf8"));
  const categoryMap = editedCategoryMap(content);
  const mapping = new Map();
  const used = new Set();
  const report = { copied: 0, reused: 0, rewritten: 0, byCategory: {} };

  for (const asset of content.mediaLibrary?.assets ?? []) {
    const category = categoryMap.get(asset.id);
    if (!category) continue;
    for (const [key, value] of Object.entries(asset)) {
      if (!(PATH_KEYS.has(key) || /generatedImages/i.test(key))) continue;
      const values = Array.isArray(value) ? value.filter(isPathLike) : isPathLike(value) ? [value] : [];
      for (const item of values) {
        const source = absolute(projectRoot, item);
        const relative = path.relative(projectRoot, source).replace(/\\/g, "/");
        if (!relative.startsWith("assets/素材库/编辑/")) continue;
        const keyOld = normalize(source);
        if (mapping.has(keyOld)) continue;
        const folder = path.join(projectRoot, CATEGORY_FOLDER, CATEGORY_NAMES[category]);
        const name = path.basename(source);
        let destination = path.join(folder, name);
        if (used.has(normalize(destination))) {
          let suffix = 1;
          const extension = path.extname(name);
          while (used.has(normalize(destination))) {
            suffix += 1;
            destination = path.join(folder, `${path.basename(name, extension)}-${suffix}${extension}`);
          }
        }
        used.add(normalize(destination));
        if (fs.existsSync(destination) && fs.statSync(destination).size !== fs.statSync(source).size) {
          throw new Error(`目标已存在且大小不同：${destination}`);
        }
        if (!dryRun) {
          fs.mkdirSync(folder, { recursive: true });
          if (!fs.existsSync(destination)) fs.copyFileSync(source, destination);
        }
        const replacement = destination.replace(/\\/g, "/");
        mapping.set(keyOld, replacement);
        mapping.set(normalize(item), replacement);
        if (fs.existsSync(destination) && fs.existsSync(source)
          && fs.statSync(destination).size === fs.statSync(source).size) report.reused += 1;
        report.copied += 1;
        const label = CATEGORY_NAMES[category];
        report.byCategory[label] = (report.byCategory[label] ?? 0) + 1;
      }
    }
  }
  if (!mapping.size) return { ...report, assets: (content.mediaLibrary?.assets ?? []).length };

  const rewrite = (value) => {
    if (typeof value === "string") {
      if (!isPathLike(value)) return value;
      return mapping.get(normalize(value)) ?? mapping.get(normalize(absolute(projectRoot, value))) ?? value;
    }
    if (Array.isArray(value)) return value.map(rewrite);
    if (value && typeof value === "object") {
      const output = {};
      for (const [key, item] of Object.entries(value)) output[key] = rewrite(item);
      return output;
    }
    return value;
  };
  const count = (value) => {
    if (typeof value === "string") {
      if (!isPathLike(value)) return 0;
      return mapping.has(normalize(value)) || mapping.has(normalize(absolute(projectRoot, value))) ? 1 : 0;
    }
    if (Array.isArray(value)) return value.reduce((sum, item) => sum + count(item), 0);
    if (value && typeof value === "object") return Object.values(value).reduce((sum, item) => sum + count(item), 0);
    return 0;
  };
  report.rewritten = count(content);
  if (!dryRun) {
    fs.copyFileSync(contentPath, `${contentPath}.before-edit-reclass-${stamp}`);
    fs.writeFileSync(contentPath, JSON.stringify(rewrite(content), null, 2) + "\n", "utf8");
  }
  return { ...report, assets: (content.mediaLibrary?.assets ?? []).length };
}

if (!fs.existsSync(projectsRoot)) throw new Error(`项目根目录不存在：${projectsRoot}`);
console.log(`模式：${dryRun ? "预演（不写文件）" : "执行（复制 + 重写路径；原文件保留）"}`);
for (const entry of fs.readdirSync(projectsRoot, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const projectRoot = path.join(projectsRoot, entry.name);
  if (!fs.existsSync(path.join(projectRoot, "project.json"))) continue;
  const report = reclassifyProject(projectRoot);
  if (!report) { console.log(`${entry.name}: 无 project-content.json，跳过`); continue; }
  console.log(`\n${entry.name}`);
  console.log(`  素材条目 ${report.assets}，复制 ${report.copied}（含已存在 ${report.reused}），重写路径 ${report.rewritten}，分类 ${JSON.stringify(report.byCategory)}`);
}
