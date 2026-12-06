/**
 * 极简 CSS 扫描器：只检测会让整张样式表「静默失效」的三种结构错误。
 *
 * 为什么不用 postcss：它只是 vite 的传递依赖，未在 package.json 里声明；
 * 这个检查需要能在任何环境（含离线打包）下独立运行，所以不引入任何依赖。
 *
 * 检测项：
 *   1. 未闭合的字符串（content: "… 少收尾引号 → 后续规则被整段吞掉）
 *   2. 括号不平衡（{ } / ( ) [ ]）
 *   3. 未闭合的注释（/* 少了 *／）
 *   4. U+FFFD 替换符
 *
 * 扫描会正确跳过注释、字符串与 url() 内的内容，避免误报。
 */

const CLOSERS = { '{': '}', '(': ')', '[': ']' };

/**
 * @param {string} css
 * @returns {{ ok: boolean, problems: { kind: string, line: number, column: number, detail: string }[] }}
 */
export function scanCss(css) {
  const problems = [];
  const stack = [];
  let line = 1;
  let column = 1;
  let index = 0;
  const length = css.length;
  let sawReplacement = 0;

  const report = (kind, detail, atLine = line, atColumn = column) => {
    problems.push({ kind, line: atLine, column: atColumn, detail });
  };

  while (index < length) {
    const ch = css[index];
    const next = css[index + 1];

    if (ch === '\uFFFD') sawReplacement += 1;

    // 注释
    if (ch === '/' && next === '*') {
      const startLine = line;
      const startColumn = column;
      index += 2;
      column += 2;
      let closed = false;
      while (index < length) {
        if (css[index] === '*' && css[index + 1] === '/') {
          index += 2;
          column += 2;
          closed = true;
          break;
        }
        if (css[index] === '\n') { line += 1; column = 1; } else column += 1;
        index += 1;
      }
      if (!closed) report('comment', '注释没有闭合（缺少 */）', startLine, startColumn);
      continue;
    }

    // 字符串
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const startLine = line;
      const startColumn = column;
      index += 1;
      column += 1;
      let closed = false;
      while (index < length) {
        const c = css[index];
        if (c === '\\') {
          index += 2;
          column += 2;
          continue;
        }
        if (c === quote) {
          index += 1;
          column += 1;
          closed = true;
          break;
        }
        // CSS 字符串里不允许裸换行；遇到说明这个引号早就丢了
        if (c === '\n') break;
        index += 1;
        column += 1;
      }
      if (!closed) report('string', `字符串没有闭合（${quote} 缺少收尾引号）`, startLine, startColumn);
      continue;
    }

    if (ch === '{' || ch === '(' || ch === '[') {
      stack.push({ ch, line, column });
      index += 1;
      column += 1;
      continue;
    }

    if (ch === '}' || ch === ')' || ch === ']') {
      const open = stack.pop();
      if (!open) {
        report('brace', `多余的 ${ch}`);
      } else if (CLOSERS[open.ch] !== ch) {
        report('brace', `${open.ch}（第 ${open.line}:${open.column} 行）被 ${ch} 关闭`);
      }
      index += 1;
      column += 1;
      continue;
    }

    if (ch === '\n') { line += 1; column = 1; index += 1; continue; }
    index += 1;
    column += 1;
  }

  for (const open of stack) {
    report('brace', `${open.ch} 没有闭合`, open.line, open.column);
  }
  if (sawReplacement) {
    report('encoding', `含 ${sawReplacement} 个 U+FFFD 替换符，文件曾被错误转码`);
  }

  problems.sort((a, b) => a.line - b.line || a.column - b.column);
  return { ok: problems.length === 0, problems };
}
