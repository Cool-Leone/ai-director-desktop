// 恢复被旧应用实例写回覆盖的路径。
// 从「正确路径保护」备份中按 (JSON 路径 -> 值) 精确还原，只改被覆盖的路径字段。
import fs from "node:fs";

const currentPath = process.argv[2];
const backupPath = process.argv[3];
const dryRun = process.argv.includes("--dry-run");
if (!currentPath || !backupPath) {
  console.error("用法: node restore-overwritten-paths.mjs <current.json> <backup.json> [--dry-run]");
  process.exit(2);
}

const current = JSON.parse(fs.readFileSync(currentPath, "utf8"));
const backup = JSON.parse(fs.readFileSync(backupPath, "utf8"));

const flatten = (value, prefix = "", out = new Map()) => {
  if (Array.isArray(value)) value.forEach((v, i) => flatten(v, `${prefix}[${i}]`, out));
  else if (value && typeof value === "object") Object.entries(value).forEach(([k, v]) => flatten(v, prefix ? `${prefix}.${k}` : k, out));
  else out.set(prefix, value);
  return out;
};
const cur = flatten(current), bak = flatten(backup);

const mediaExt = /\.(png|jpe?g|gif|webp|bmp|mp4|mov|wav|mp3|m4a|flac|webm)$/i;
const changes = [];
for (const [key, backupValue] of bak) {
  const currentValue = cur.get(key);
  if (typeof backupValue !== "string" || typeof currentValue !== "string") continue;
  if (backupValue === currentValue) continue;
  if (!mediaExt.test(backupValue) || !mediaExt.test(currentValue)) continue;
  if (!fs.existsSync(backupValue)) continue; // 只还原磁盘上确实存在的正确路径
  changes.push({ key, from: currentValue, to: backupValue });
}

console.log(`待还原路径=${changes.length}`);
for (const c of changes.slice(0, 40)) console.log(`  ${c.key}\n    ${c.from}\n -> ${c.to}`);

if (dryRun) process.exit(0);

for (const c of changes) {
  const parts = c.key.replace(/\[(\d+)\]/g, ".$1").split(".");
  let node = current;
  for (let i = 0; i < parts.length - 1; i++) node = node[parts[i]];
  node[parts[parts.length - 1]] = c.to;
}
fs.writeFileSync(currentPath, JSON.stringify(current, null, 2) + "\n", "utf8");
console.log(`已还原 ${changes.length} 条路径 -> ${currentPath}`);
