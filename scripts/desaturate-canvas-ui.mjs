// 定向去色相：只处理画布中由代码绘制的 UI 表面（底色/网格/标签/手柄/波形/淡入淡出导引线）。
// 素材图片、缩略图、画笔与蒙版颜色保持不变。
import { readFileSync, writeFileSync } from "node:fs";

function desaturate(r, g, b) {
  const toLin = (c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const rl = toLin(r), gl = toLin(g), bl = toLin(b);
  const l = Math.cbrt(0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl);
  const m = Math.cbrt(0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl);
  const s = Math.cbrt(0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl);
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

function hexToRgb(hex) {
  let h = hex.slice(1);
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function toHex(rgb) { return "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join(""); }

function gray(hex) { return toHex(desaturate(...hexToRgb(hex))); }

const targets = {
  "src/main.tsx": {
    "#68dbe4": "fade-guide", "#071018": "fade-fill",
  },
  "src/EditClipWaveform.tsx": {
    "#38b7c3": "waveform", "#f2b35e": "waveform-warn",
  },
  "src/TemporalMediaEditor.tsx": {
    "#4382ef": "waveform-selection",
  },
};

let total = 0;
for (const [file, map] of Object.entries(targets)) {
  let source = readFileSync(file, "utf8");
  for (const [hex, label] of Object.entries(map)) {
    const replacement = gray(hex);
    const pattern = new RegExp(hex.replace("#", "#"), "gi");
    const hits = source.match(pattern);
    if (!hits) { console.log(`  跳过 ${file} ${hex} (${label}) — 未找到`); continue; }
    source = source.replace(pattern, replacement);
    total += hits.length;
    console.log(`  ${file} ${hex} -> ${replacement} (${label}) x${hits.length}`);
  }
  writeFileSync(file, source, "utf8");
}
console.log(`\n共替换 ${total} 处画布 UI 颜色`);
