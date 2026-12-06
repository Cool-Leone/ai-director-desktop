/**
 * 样式表健康检查：确保 src 下每个 CSS 结构完整、且中文注释没有在编码转换中损毁。
 *
 * 背景：styles.css 曾经出现过 `content: "松开以添加附件;` 缺收尾引号，导致整张表
 * 从该行起被解析器截断（后续规则全部静默失效）；同一事故还让大量中文注释变成 U+FFFD。
 * 这两个问题都不会让 tsc / vite 报错——构建照样通过，只是样式悄悄没了——所以单独检查。
 *
 * 依赖：零依赖（不 import postcss），保证离线打包环境也能跑。
 *
 * 用法：
 *   node scripts/check-css-health.mjs           仅报告
 *   node scripts/check-css-health.mjs --strict  有问题时退出码 1
 */
import fs from 'node:fs';
import path from 'node:path';
import { scanCss } from './css-scan.mjs';

const strict = process.argv.includes('--strict');
const cssDirectory = 'src';

/**
 * 中文注释里的半角问号：只在「夹在文字中间」时才算丢字。
 * 句末的 ? 可能是正常提问（例如「为什么?」），不报。
 * 事故现场的形态是「只有?1.2:1」这种：问号前面是中文、后面紧跟非空白。
 */
function looksLikeLostCharacter(line) {
  const trimmed = line.trim();
  if (!/[\u4e00-\u9fff]/.test(trimmed)) return false;
  return /[\u4e00-\u9fff]\?\S/.test(trimmed) || /\S\?[\u4e00-\u9fff]/.test(trimmed);
}

const files = fs.readdirSync(cssDirectory)
  .filter(name => name.endsWith('.css'))
  .map(name => path.join(cssDirectory, name))
  .sort();

const problems = [];

for (const file of files) {
  const label = path.relative(process.cwd(), file).replace(/\\/g, '/');
  const css = fs.readFileSync(file, 'utf8');
  const { problems: found } = scanCss(css);

  for (const item of found) {
    problems.push({
      file: label,
      kind: item.kind,
      detail: item.line ? `第 ${item.line} 行第 ${item.column} 列：${item.detail}` : item.detail,
    });
  }

  const suspectLines = [];
  css.split(/\r?\n/).forEach((line, index) => {
    if (/^\s*(\/\*|\*)/.test(line) && looksLikeLostCharacter(line)) suspectLines.push(index + 1);
  });
  if (suspectLines.length) {
    problems.push({
      file: label,
      kind: 'comment',
      detail: `中文注释里有半角问号，疑似丢字：第 ${suspectLines.slice(0, 5).join('、')} 行`,
    });
  }
}

if (!problems.length) {
  console.log(`样式检查通过：${files.length} 个 CSS 文件结构完整、无编码损毁。`);
} else {
  for (const problem of problems) console.error(`[${problem.kind}] ${problem.file}：${problem.detail}`);
  console.error(`\n共 ${problems.length} 处问题。`);
  if (strict) process.exitCode = 1;
}
