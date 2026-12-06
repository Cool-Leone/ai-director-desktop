// 把项目内所有缩略图集中到 assets/缩略图，并重写 project-content.json 中对应路径。
// 只处理缩略图字段（image 的 thumbnailPath/url、video 的 thumbnailPath）、
// assets/thumbnails 目录以及应用缓存 video-thumbnails 中的文件；
// 视频/音频的 url 指向媒体本体，不会改动。
//
// 用法：node scripts/relocate-thumbnails.mjs --project <项目目录> [--dry-run]

import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const dryRun = argv.includes("--dry-run");
const projectArg = argv.indexOf("--project");
if (projectArg < 0) throw new Error("请提供 --project <项目目录>");
const projectRoot = path.resolve(argv[projectArg + 1]);
const contentPath = path.join(projectRoot, "project-content.json");
const thumbnailDir = path.join(projectRoot, "assets", "缩略图");
const oldDir = path.join(projectRoot, "assets", "thumbnails");
// 视频缩略图可能缓存在应用数据目录，不属于项目内，但需要一并收进项目。
const appDataRoot = process.env.APPDATA
  ? path.resolve(process.env.APPDATA)
  : path.resolve(process.env.USERPROFILE ?? "", "AppData", "Roaming");
const cacheDir = path.join(appDataRoot, "com.aidirector.app", "video-thumbnails");
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);

const normalize = (value) => value.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
const resolve = (root, value) => {
  const cleaned = value.replace(/^\/\/\?\//, "").replace(/^\\\\\?\\/, "");
  return path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(root, cleaned);
};
const inside = (root, file) => normalize(file).startsWith(normalize(root) + "/");
const isImageFile = (file) => /\.(jpe?g|png|webp|gif)$/i.test(file);

const content = JSON.parse(fs.readFileSync(contentPath, "utf8"));
const sources = new Map();
const add = (value) => {
  if (typeof value !== "string" || !isImageFile(value)) return;
  const absolute = resolve(projectRoot, value);
  if ((inside(projectRoot, absolute) || inside(cacheDir, absolute)) && fs.existsSync(absolute)) {
    sources.set(normalize(absolute), absolute);
  }
};
for (const asset of content.mediaLibrary?.assets ?? []) {
  if (asset.kind === "image") { add(asset.thumbnailPath); add(asset.url); }
  if (asset.kind === "video") add(asset.thumbnailPath);
}
if (fs.existsSync(oldDir)) {
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && isImageFile(full)) sources.set(normalize(full), full);
    }
  };
  walk(oldDir);
}

const mapping = new Map();
const used = new Set();
let copied = 0;
for (const [key, source] of sources) {
  if (normalize(source).startsWith(normalize(thumbnailDir) + "/")) continue;
  let destination = path.join(thumbnailDir, path.basename(source));
  const sameContent = (left, right) => {
    try {
      return fs.statSync(left).size === fs.statSync(right).size
        && Buffer.compare(fs.readFileSync(left), fs.readFileSync(right)) === 0;
    } catch { return false; }
  };
  // 重复运行时同名同内容直接复用，避免生成 -1、-2 副本。
  if (fs.existsSync(destination) && sameContent(source, destination)) {
    const existing = destination.replace(/\\/g, "/");
    mapping.set(key, existing);
    mapping.set(normalize(path.relative(projectRoot, source).replace(/\\/g, "/")), existing);
    continue;
  }
  let suffix = 0;
  while (used.has(normalize(destination)) || (fs.existsSync(destination) && normalize(destination) !== key)) {
    suffix += 1;
    const extension = path.extname(source);
    destination = path.join(thumbnailDir, `${path.basename(source, extension)}-${suffix}${extension}`);
  }
  used.add(normalize(destination));
  if (!dryRun) {
    fs.mkdirSync(thumbnailDir, { recursive: true });
    fs.copyFileSync(source, destination);
  }
  const replacement = destination.replace(/\\/g, "/");
  mapping.set(key, replacement);
  mapping.set(normalize(path.relative(projectRoot, source).replace(/\\/g, "/")), replacement);
  copied += 1;
}

let rewritten = 0;
const rewrite = (value) => {
  if (typeof value === "string") {
    if (!isImageFile(value)) return value;
    const key = normalize(resolve(projectRoot, value));
    const match = mapping.get(key) ?? mapping.get(normalize(value));
    if (match) { rewritten += 1; return match; }
    return value;
  }
  if (Array.isArray(value)) return value.map(rewrite);
  if (value && typeof value === "object") {
    const output = {};
    for (const [key, item] of Object.entries(value)) output[key] = rewrite(item);
    return output;
  }
  return value;
};
const updated = rewrite(content);
if (!dryRun && rewritten > 0) {
  fs.copyFileSync(contentPath, `${contentPath}.before-thumbnail-relocate-${stamp}`);
  fs.writeFileSync(contentPath, JSON.stringify(updated, null, 2) + "\n", "utf8");
}
console.log(`项目：${projectRoot}`);
console.log(`模式：${dryRun ? "预演" : "执行（复制，原文件保留）"}`);
console.log(`缩略图源文件 ${sources.size}，复制 ${copied}，重写路径 ${rewritten}`);
