// 将 AI生成/资产 中的本地文件名改为素材库界面显示的名称（visualAssets[].name），
// 并同步重写 project-content.json 中所有指向这些文件的路径引用。
// - 一个视觉资产多版本：主版本用名称，其他版本用「名称-版本N」或 imageVersionNames。
// - 无 visualAsset 关联的素材保持原名。
// - 重名自动加 -2、-3；非法字符替换为 _。
// 用法：node scripts/rename-assets-to-library-names.mjs [--project <目录>] [--dry-run]

import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const dryRun = argv.includes("--dry-run");
const projectArg = argv.indexOf("--project");
const projectRoot = path.resolve(projectArg >= 0 ? argv[projectArg + 1] : "projects/示例项目");
const contentPath = path.join(projectRoot, "project-content.json");
const libraryRoot = path.join(projectRoot, "AI生成", "资产");
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);

const normalize = (value) => value.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
const stripDevice = (value) => value.replace(/^\/\/\?\//, "").replace(/^\\\\\?\\/, "");
const resolvePath = (value) => {
  const cleaned = stripDevice(value);
  return path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(projectRoot, cleaned);
};
const safeName = (name) => String(name).replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, " ").trim().slice(0, 80);

const content = JSON.parse(fs.readFileSync(contentPath, "utf8"));
const library = content.mediaLibrary ?? {};
const assets = library.assets ?? [];
const visuals = library.visualAssets ?? [];

// 建立 assetId -> { visualName, versionName, isPrimary } 映射
const nameMap = new Map();
const usedNames = new Map();
const assignName = (id, base, suffix) => {
  if (!id || nameMap.has(id) || !base) return;
  let candidate = safeName(base) + (suffix ? `-${suffix}` : "");
  let n = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${safeName(base)}-${suffix ? suffix + "-" : ""}${n++}`;
  }
  usedNames.set(candidate.toLowerCase(), id);
  nameMap.set(id, candidate);
};
for (const visual of visuals) {
  if (!visual.name || !["character", "scene", "prop"].includes(visual.category)) continue;
  const versionIds = [...new Set([...(visual.imageVersionIds ?? []), visual.imageAssetId].filter(Boolean))];
  const primary = visual.imageAssetId ?? versionIds[0];
  for (const id of versionIds) {
    const versionName = visual.imageVersionNames?.[id]?.trim();
    const isPrimary = id === primary;
    assignName(id, versionName || visual.name, isPrimary ? "" : versionName ? "" : `版本${versionIds.indexOf(id) + 1}`);
  }
}
// 没有 visualAsset 关联的素材：用 asset.name（界面卡片名），仅限短名称，
// 避免超长提示词名称导致文件名过长难用。
const MAX_NAME_LENGTH = 30;
for (const asset of assets) {
  if (nameMap.has(asset.id) || !asset.name || asset.name.length > MAX_NAME_LENGTH) continue;
  // 纯 UUID / 哈希 / 已带扩展名的默认名不做文件名。
  if (/^[0-9a-f-]{16,}$/i.test(asset.name) || /\.[a-z0-9]{2,5}$/i.test(asset.name)) continue;
  assignName(asset.id, asset.name, "");
}

// 收集需要改名的文件：素材库目录下，文件名与 asset.id  stems 匹配的
const mapping = new Map(); // old absolute (normalized) -> new absolute
const plan = [];
const usedPaths = new Set();
for (const asset of assets) {
  const newBase = nameMap.get(asset.id);
  if (!newBase) continue;
  const candidates = [asset.originalPath, asset.localPath, asset.url, asset.thumbnailPath]
    .filter((v) => typeof v === "string" && (v.includes("素材库/") || v.includes("素材库\\") || v.includes("AI生成/资产/") || v.includes("AI生成\\资产\\")));
  for (const value of candidates) {
    const absolute = resolvePath(value);
    if (!absolute.startsWith(libraryRoot) || !fs.existsSync(absolute)) continue;
    const ext = path.extname(absolute);
    // 已经改成目标名称的跳过，保证脚本可重复运行。
    if (path.basename(absolute, ext) === newBase) continue;
    let dest = path.join(path.dirname(absolute), newBase + ext);
    let n = 2;
    while (usedPaths.has(normalize(dest)) || (fs.existsSync(dest) && normalize(dest) !== normalize(absolute))) {
      dest = path.join(path.dirname(absolute), `${newBase}-${n++}${ext}`);
    }
    usedPaths.add(normalize(dest));
    mapping.set(normalize(absolute), dest);
    plan.push({ from: absolute, to: dest });
    break;
  }
}

let rewritten = 0;
const rewrite = (value) => {
  if (typeof value === "string") {
    const key = normalize(resolvePath(value));
    const match = mapping.get(key);
    if (match) { rewritten += 1; return match.replace(/\\/g, "/"); }
    return value;
  }
  if (Array.isArray(value)) return value.map(rewrite);
  if (value && typeof value === "object") {
    const output = {};
    for (const [k, v] of Object.entries(value)) output[k] = rewrite(v);
    return output;
  }
  return value;
};
const updated = rewrite(content);

console.log(`项目：${projectRoot}`);
console.log(`模式：${dryRun ? "预演" : "执行（重命名 + 重写路径）"}`);
console.log(`可改名素材 = ${plan.length}，路径重写 = ${rewritten}`);
for (const item of plan.slice(0, 30)) console.log(`  ${path.basename(item.from)}  ->  ${path.basename(item.to)}`);
if (plan.length > 30) console.log(`  ... 另有 ${plan.length - 30} 个`);

if (!dryRun && plan.length) {
  fs.copyFileSync(contentPath, `${contentPath}.before-rename-${stamp}`);
  for (const { from, to } of plan) fs.renameSync(from, to);
  fs.writeFileSync(contentPath, JSON.stringify(updated, null, 2) + "\n", "utf8");
}
