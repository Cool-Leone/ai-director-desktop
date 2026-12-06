// 一次性 codemod：把 UI 配色里的颜色字面量去色相（转中性灰阶），保留明度与透明度。
// 只处理 CSS 声明值中的 hex / rgb() / rgba()，不触碰选择器、属性名、JS 字符串。
// 用法: node scripts/desaturate-ui.mjs [--write]
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, extname } from "node:path";
import postcss from "postcss";

const write = process.argv.includes("--write");

// sRGB -> OKLab -> 灰阶（L 保留，a/b 归零）-> sRGB
function desaturate(r, g, b) {
  const toLin = (c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const rl = toLin(r), gl = toLin(g), bl = toLin(b);
  const l = Math.cbrt(0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl);
  const m = Math.cbrt(0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl);
  const s = Math.cbrt(0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl);
  // a=b=0 时线性 RGB 三通道相等，等于 L^3
  const yl = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const lin = yl * yl * yl;
  const enc = (v) => {
    const c = Math.min(1, Math.max(0, v));
    const out = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    return Math.round(Math.min(255, Math.max(0, out * 255)));
  };
  const v = enc(lin);
  return [v, v, v];
}

const stats = { hex: 0, rgb: 0, files: 0 };

function hexToRgb(hex) {
  let h = hex.slice(1);
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  if (h.length === 4) h = h.slice(0, 3).split("").map((c) => c + c).join("");
  if (h.length !== 6) return null;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function toHex(rgb) {
  return "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("");
}

function transformValue(value) {
  let out = value;

  // #rgb / #rrggbb / #rrggbbaa（4 位简写只取前 3 位再展开）
  out = out.replace(/#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g, (match, body) => {
    if (body.length === 8) {
      const rgb = hexToRgb("#" + body.slice(0, 6));
      if (!rgb) return match;
      stats.hex++;
      return toHex(desaturate(...rgb)) + body.slice(6).toLowerCase();
    }
    if (body.length === 4) {
      const rgb = hexToRgb("#" + body.slice(0, 3));
      if (!rgb) return match;
      stats.hex++;
      const alpha = body[3] + body[3];
      return toHex(desaturate(...rgb)) + alpha.toLowerCase();
    }
    const rgb = hexToRgb("#" + body);
    if (!rgb) return match;
    stats.hex++;
    return toHex(desaturate(...rgb));
  });

  // rgb() / rgba()，支持逗号与空格两种语法
  out = out.replace(/\brgba?\(\s*([^()]*?)\s*\)/g, (match, inner) => {
    const parts = inner.includes(",")
      ? inner.split(",").map((p) => p.trim())
      : inner.split("/").flatMap((seg) => seg.trim().split(/\s+/));
    if (parts.length < 3 || parts.length > 4) return match;
    const nums = parts.slice(0, 3).map((p) => (p.endsWith("%") ? Math.round((parseFloat(p) / 100) * 255) : parseInt(p, 10)));
    if (nums.some((n) => !Number.isFinite(n))) return match;
    const gray = desaturate(nums[0], nums[1], nums[2]);
    stats.rgb++;
    const alpha = parts.length === 4 ? parts[3] : null;
    const fn = match.startsWith("rgba") || alpha ? "rgba" : "rgb";
    return alpha ? `rgba(${gray[0]}, ${gray[1]}, ${gray[2]}, ${alpha})` : `rgb(${gray[0]}, ${gray[1]}, ${gray[2]})`;
  });

  return out;
}

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, files);
    else if (extname(full) === ".css") files.push(full);
  }
  return files;
}

const files = walk("src");
const changed = [];

for (const file of files) {
  const source = readFileSync(file, "utf8");
  const root = postcss.parse(source, { from: file });
  let touched = 0;

  root.walkDecls((decl) => {
    // 跳过自定义属性以外的非颜色属性也无妨——正则只匹配颜色语法
    const next = transformValue(decl.value);
    if (next !== decl.value) {
      decl.value = next;
      touched++;
    }
  });

  if (touched > 0) {
    changed.push({ file, touched });
    stats.files++;
    if (write) writeFileSync(file, root.toString(), "utf8");
  }
}

for (const c of changed) console.log(`${c.touched.toString().padStart(4)}  ${c.file}`);
console.log(`\n${write ? "已写入" : "预演"}：${stats.files} 个文件，hex ${stats.hex} 处，rgb/rgba ${stats.rgb} 处`);
