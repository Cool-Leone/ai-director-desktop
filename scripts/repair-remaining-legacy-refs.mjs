// 补迁移旧目录中仍被 project-content.json 引用但无副本的文件，并重写引用。
// 只处理示例项目项目里 videos / local-imports 下仍存在的 mp4/wav 等文件；
// 视频按现有分类规则归入 assets/素材库/视频 或 /导入，音频进 /音频。
// 用法：node scripts/repair-remaining-legacy-refs.mjs [--project <目录>] [--dry-run]

import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const dryRun = argv.includes("--dry-run");
const projectArg = argv.indexOf("--project");
const projectRoot = path.resolve(projectArg >= 0 ? argv[projectArg + 1] : "projects/示例项目");
const contentPath = path.join(projectRoot, "project-content.json");
const assets = path.join(projectRoot, "assets");
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);

const normalize = (value) => value.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
const stripDevice = (value) => value.replace(/^\/\/\?\//, "").replace(/^\\\\\?\\/, "");
const resolvePath = (value) => {
  const cleaned = stripDevice(value);
  return path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(projectRoot, cleaned);
};

const content = JSON.parse(fs.readFileSync(contentPath, "utf8"));
const legacyDirs = ["videos", "local-imports"];
const legacyFiles = new Map(); // normalized absolute -> { source, category }
const collect = (value, key) => {
  if (typeof value !== "string" || !/\.(mp4|mov|wav|mp3|flac|m4a)$/i.test(value)) return;
  if (!legacyDirs.some((dir) => value.includes(`assets/${dir}/`) || value.includes(`assets\\${dir}\\`))) return;
  const absolute = resolvePath(value);
  if (!fs.existsSync(absolute)) return;
  const dir = value.toLowerCase().includes("local-imports") ? "导入" : "视频";
  if (!legacyFiles.has(normalize(absolute))) legacyFiles.set(normalize(absolute), { source: value, absolute, category: dir });
};
const walk = (value, key = "") => {
  if (typeof value === "string") collect(value, key);
  else if (Array.isArray(value)) value.forEach((item, i) => walk(item, `${key}[${i}]`));
  else if (value && typeof value === "object") Object.entries(value).forEach(([k, v]) => walk(v, key ? `${key}.${k}` : k));
};
walk(content);

// 目标文件名：沿用原名；同名冲突时跳过（已有副本则直接复用）。
const mapping = new Map();
const used = new Set();
let copied = 0;
for (const [key, { source, absolute, category }] of legacyFiles) {
  const folder = path.join(assets, "素材库", category);
  const name = path.basename(absolute);
  const destination = path.join(folder, name);
  if (!used.has(normalize(destination)) && !fs.existsSync(destination)) {
    used.add(normalize(destination));
    if (!dryRun) {
      fs.mkdirSync(folder, { recursive: true });
      fs.copyFileSync(absolute, destination);
    }
    copied += 1;
  }
  const replacement = destination.replace(/\\/g, "/");
  mapping.set(key, replacement);
  mapping.set(normalize(stripDevice(source)), replacement);
}
let rewritten = 0;
const rewrite = (value) => {
  if (typeof value === "string") {
    const key = normalize(resolvePath(value));
    const match = mapping.get(key) ?? mapping.get(normalize(stripDevice(value)));
    if (match) { rewritten += 1; return match; }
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
if (!dryRun && rewritten > 0) {
  fs.copyFileSync(contentPath, `${contentPath}.before-legacy-refs-${stamp}`);
  fs.writeFileSync(contentPath, JSON.stringify(updated, null, 2) + "\n", "utf8");
}
console.log(`项目：${projectRoot}`);
console.log(`模式：${dryRun ? "预演" : "执行（复制，原文件保留）"}`);
console.log(`遗留引用文件 ${legacyFiles.size}，复制 ${copied}，重写路径 ${rewritten}`);
