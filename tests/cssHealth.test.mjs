import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { scanCss } from '../scripts/css-scan.mjs';

// 与 scripts/check-css-health.mjs 同一判定，单独固化，避免脚本改动后失去覆盖。
const looksLikeLostCharacter = line => {
  const trimmed = line.trim();
  if (!/[\u4e00-\u9fff]/.test(trimmed)) return false;
  return /[\u4e00-\u9fff]\?\S/.test(trimmed) || /\S\?[\u4e00-\u9fff]/.test(trimmed);
};

const cssFiles = () => fs.readdirSync('src').filter(name => name.endsWith('.css')).map(name => path.join('src', name));

test('every stylesheet is structurally intact', () => {
  for (const file of cssFiles()) {
    const css = fs.readFileSync(file, 'utf8');
    const { ok, problems } = scanCss(css);
    assert.equal(ok, true, `${file} 结构异常：${JSON.stringify(problems.slice(0, 3))}`);
  }
});

test('no stylesheet contains U+FFFD replacement characters', () => {
  for (const file of cssFiles()) {
    const css = fs.readFileSync(file, 'utf8');
    const bad = [];
    css.split(/\r?\n/).forEach((line, index) => { if (line.includes('\uFFFD')) bad.push(index + 1); });
    assert.deepEqual(bad, [], `${file} 含替换符行：${bad.slice(0, 5).join('、')}`);
  }
});

test('the historical truncation is still detected', () => {
  // 当年的事故：content 少了收尾引号，后面的规则被整段吞掉，构建却照样通过。
  const broken = '.a { content: "松开以添加附件; font-size: 12px; }\n.b { color: red; }';
  const result = scanCss(broken);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some(problem => problem.kind === 'string'), '必须报出未闭合字符串');
  assert.equal(result.problems.find(problem => problem.kind === 'string').line, 1);
  const fixed = '.a { content: "松开以添加附件"; font-size: 12px; }\n.b { color: red; }';
  assert.equal(scanCss(fixed).ok, true);
});

test('unbalanced braces, unclosed comments and stray closers are reported with line numbers', () => {
  assert.equal(scanCss('.a { color: red;').ok, false);
  assert.equal(scanCss('.a { color: red; } }').ok, false);
  assert.equal(scanCss('/* 未闭合\n.a { color: red; }').ok, false);
  const nested = scanCss('.a { width: calc(100% - 2px); background: url("a.png"); }');
  assert.equal(nested.ok, true, '括号与引号出现在合法位置时不应误报');
  const reported = scanCss('.a { color: red;\n.b { color: blue; }');
  assert.equal(reported.problems[0].line, 1);
});

test('valid stylesheets with Chinese comments and URLs are not flagged', () => {
  const css = '/* 浮层前景单独一套 token，永远保持浅色。 */\n.a { background: url("a.png"); content: "x"; }';
  assert.equal(scanCss(css).ok, true);
});

test('lost CJK characters behind a half-width question mark are detected', () => {
  assert.equal(looksLikeLostCharacter('/* 落在深色遮罩上只有 1.2:1 */'), false);
  assert.equal(looksLikeLostCharacter('/* 因此浮层前景单独一套 token */'), false);
  assert.equal(looksLikeLostCharacter('/* 只有?1.2:1 的对比度 */'), true, '问号夹在中文与数字之间');
  assert.equal(looksLikeLostCharacter('/* 等于不可见?除非单独配色 */'), true, '问号夹在两句中文之间');
  assert.equal(looksLikeLostCharacter('/* 为什么? */'), false, '句末问号可能是正常提问');
  assert.equal(looksLikeLostCharacter('.a?b { color: red; }'), false, '纯 ASCII 行不参与判定');
  assert.equal(looksLikeLostCharacter('// 为什么?'), false, '必须含中文才判定');
});

test('the health check script reports a clean tree', () => {
  // 直接跑脚本，确保它对当前仓库给出“通过”，避免检查本身失效却无人发现。
  const output = execFileSync(process.execPath, [path.resolve('scripts/check-css-health.mjs'), '--strict'], { encoding: 'utf8' });
  assert.match(output, /样式检查通过/);
});
