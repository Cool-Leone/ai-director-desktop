import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { scanCss } from "./scripts/css-scan.mjs";

/**
 * 开发期样式哨兵：CSS 写坏（缺引号、括号不平）时，终端会明确报出来。
 *
 * 为什么需要：这类错误不会让构建失败——解析器只是把后面的规则吞掉，
 * 页面"看起来少了点样式"，很容易被当成别的原因排查半天。
 * 正式拦截在 `npm run build`（check-css-health.mjs --strict），这里只做即时提示。
 */
function cssHealthSentinel(): Plugin {
  const reported = new Map<string, boolean>();
  return {
    name: "css-health-sentinel",
    apply: "serve",
    transform(code, id) {
      if (!id.endsWith(".css") || id.includes("?")) return null;
      const fileName = id.split(/[\\/]/).pop() ?? id;
      const { ok, problems } = scanCss(code);
      if (ok) {
        if (reported.get(id)) {
          reported.delete(id);
          console.info(`[css] 已恢复正常：${fileName}`);
        }
        return null;
      }
      reported.set(id, true);
      const detail = problems.slice(0, 3).map(p => `第 ${p.line} 行第 ${p.column} 列 ${p.detail}`).join("；");
      console.warn(`[css] ${fileName} 结构损坏，该文件后面的规则会失效：${detail}`);
      return null;
    },
  };
}

export default defineConfig({
  plugins: [react(), cssHealthSentinel(), {
    name: "preserve-prompt-draft-on-default-save",
    // The desktop command updates the in-memory defaults after saving. Suppress
    // HMR here so that writing the source JSON does not discard other draft edits.
    handleHotUpdate(context) {
      if (/\/src\/builtInPromptDefaults\.json$/.test(context.file.replace(/\\/g, "/"))) return [];
    },
  }],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    // 开发服务器默认监听项目根下的所有文件。这个仓库里 Toonflow、Rust 构建产物、
    // 临时截图等目录加起来有 30 万个文件，会让 Vite 启动/热更新时做大量无效扫描，
    // 并让 Node 进程占用数 GB 内存。前端实际只依赖 src/ 和 index.html。
    watch: {
      ignored: [
        "**/node_modules/**",
        "**/.git/**",
        "**/src-tauri/**",
        "**/.aidy-desktop-dev/**",
        "**/.tmp-build/**",
        "**/.build-temp/**",
        "**/tmp/**",
        "**/Toonflow/**",
        "**/release/**",
        "**/dist/**",
        "**/artifacts/**",
        "**/docs/**",
        "**/tests/**",
        "**/integrations/**",
      ],
    },
  },
});
