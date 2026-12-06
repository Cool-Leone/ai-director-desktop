# AI Director（AI 导演）

AI Director 是一个面向 Windows 的桌面创作工作台，把「小说 / 剧本 → 视觉资产 → 分镜 → 图片 / 视频 → 时间线剪辑」串成一条工作流。前端使用 React 18 + TypeScript + Vite，桌面壳使用 Tauri 2，后端使用 Rust；部分离线推理能力通过本地 Python / ONNX 运行时提供。

本项目以**干净源码**形式发布：不包含任何 API Key、账号凭据、真实项目数据、运行日志、构建产物、浏览器缓存或大体积二进制文件。你需要在自己机器上填入自己的服务地址与密钥。
> **前言**：这是个人持续迭代的项目，源码已按可开源状态整理，但仍可能残留少量小 bug 或未覆盖的边界情况。遇到问题时，欢迎结合 Codex、WorkBuddy 等 AI 编程工具自行定位与修正；也欢迎提 Issue 或 PR 一起完善。

## 界面预览

| 主题与创意工作流 | AI 生成与资产提取 |
| --- | --- |
| ![主题工作流](docs/screenshots/01-theme-workspace.png) | ![AI 生成](docs/screenshots/02-ai-generation.png) |

| 分镜与视觉资产 | 素材库 |
| --- | --- |
| ![分镜资产](docs/screenshots/03-storyboard-assets.png) | ![素材库](docs/screenshots/04-asset-library.png) |

![剪辑时间线](docs/screenshots/05-timeline-editing.png)

> 截图已去除真实项目名，界面内容仅用于演示。

---

## 1. 这个包里有什么

| 路径 | 说明 |
| --- | --- |
| `src/` | React 前端源码（界面、工作流、画布、剪辑、提示词逻辑、样式） |
| `src-tauri/src/` | Rust 后端源码（项目管理、AI 请求、媒体处理、本地服务桥接） |
| `src-tauri/Cargo.toml`, `Cargo.lock` | Rust 依赖与锁定版本 |
| `src-tauri/tauri.conf.json` | Tauri 打包配置（应用 id、窗口、资源清单） |
| `src-tauri/capabilities/`, `icons/` | 权限能力与应用图标 |
| `src-tauri/binaries/` | 仅保留第三方许可证、准备脚本与占位说明，不含二进制 |
| `src-tauri/resources/` | 语音转写 Python 脚本与模型清单 |
| `data/` | 内置工作流提示词与自定义提示词库（纯文本，程序以文件为唯一来源） |
| `scripts/` | 开发启动、样式检查、离线打包、旧项目迁移脚本 |
| `docs/` | 功能与开发文档 |
| `tests/` | Node 单元测试与浏览器交互测试 |
| `LICENSE`, `THIRD_PARTY_NOTICES.md` | 项目许可证与第三方声明 |

**明确不包含**：`node_modules/`、`dist/`、`src-tauri/target/`、`tmp/`、`.tmp/`、`artifacts/`、日志、`.env*`、证书 / 私钥、API Key、FFmpeg 可执行文件、嵌入式 Python 运行时、faster-whisper / TransNetV2 / Silero VAD 模型权重、任何真实项目文档或图片素材。

---

## 2. 环境要求

| 组件 | 要求 | 说明 |
| --- | --- | --- |
| 操作系统 | Windows 10 64 位或更新版本 | 当前 Tauri 打包目标为 `msi`，凭据加密使用 Windows DPAPI |
| WebView2 | 运行时 | 系统通常已自带；缺失时安装包会引导安装 |
| Node.js | 22 或更新版本 + npm | 前端与测试脚本 |
| Rust | stable + MSVC toolchain | `rustup default stable`，需 `x86_64-pc-windows-msvc` |
| Microsoft Edge | 浏览器测试需要 | 测试用 Playwright 的 `chromium` 驱动 Edge |
| Python | 3.10 x64（可选） | 仅本地语音 / 镜头检测服务需要；正式包用内嵌运行时 |
| FFmpeg | Windows x64（可选） | 媒体预处理与导出；正式构建需要 |
| NVIDIA GPU + CUDA 12 / cuDNN 9（可选） | 本地 faster-whisper float16 | 无 GPU 时请使用离线 CPU 包 |

只体验前端界面时，前两项（Node + 浏览器）就够了；完整桌面构建才需要 Rust。

---

## 3. 快速开始

### 3.1 安装依赖

在项目根目录打开 PowerShell：

```powershell
npm ci
```

`package-lock.json` 已锁定依赖版本；不要使用 `pnpm-lock.yaml`（旧文件，未随本包提供）。

### 3.2 只启动网页前端

```powershell
npm run dev
```

访问 `http://localhost:1420`。此模式不启动 Rust 后端，涉及文件读写、项目保存、媒体处理的功能不可用。

也可以直接双击根目录的 `启动开发模式.cmd` / `关闭开发模式.cmd`，它们会调用 `scripts/dev-desktop.ps1`，自动配置临时目录、WebView2 数据目录和 Cargo 构建目录。

### 3.3 启动完整桌面开发版

```powershell
npm run tauri:dev
```

首次会编译 Rust 依赖，时间较长。启动脚本会设置：

- `tmp/dev-temp`：前端 / 桌面进程临时目录
- `tmp/desktop-dev-webview`：开发版 WebView2 数据
- 项目旁的 `../.aidy-desktop-dev/<项目路径哈希>/target`：Cargo 构建缓存

更多细节见 `docs/development.md`。

### 3.4 只构建前端

```powershell
npm run build
```

该命令先执行严格的 CSS 健康检查，再运行 TypeScript 构建和 Vite 打包。它**不需要** FFmpeg、模型文件或 Rust 工具链。

---

## 4. 首次使用：配置 AI 服务与密钥

1. 启动应用后，先创建一个项目（首页「新建项目」）。
2. 进入「设置 → AI 服务」，按需要新建服务商：
   - **Agent API / 文本模型**：填写服务地址（OpenAI 兼容 `/v1`）、模型名、API Key。
   - **图片 API**：选择接口格式（OpenAI 兼容、本地 Qwen 统一服务等）。
   - **视频 API**：选择 MiniMax-H3、漫剧创作、ComfyUI 等格式。
   - **音频 API**：选择 YuE2 或火山音频等。
3. 在界面的「API Key」输入框中填写**你自己的**密钥，点击测试连接确认可用。
4. 在聊天 / 资产 / 分镜面板中选择该服务商即可开始生成。

关于密钥的重要说明：

- 源码中没有、也不应该放入任何 API Key。测试文件里出现的 `fixture`、`test` 等字符串都是假的测试值。
- Windows 上，密钥通过 DPAPI 加密后写入应用数据目录的凭据文件，不会写进项目文件或请求日志；日志中的敏感字段会被遮盖为 `[已隐藏]`。
- 不要把应用数据目录、`.env`、项目导出包或密钥文件提交到 Git。
- 本地服务（127.0.0.1:7861 的 Qwen / MiniMax-H3 / YuE2 等）通常不需要 API Key，直接在设置里填地址即可。

常见本地服务默认地址：

| 服务 | 默认地址 | 文档 |
| --- | --- | --- |
| Qwen 图片 / 视频统一服务、MiniMax-H3、YuE2 | `http://127.0.0.1:7861` | `docs/local-qwen-image.md`, `docs/local-minimax-h3.md`, `docs/local-language-music.md` |
| ComfyUI | `http://127.0.0.1:8188` | 设置页中选择 ComfyUI 接口格式 |
| 漫剧创作视频 API | `https://mj.yuansucang.cn/open-api/v1` | `docs/manju-video.md` |

---

## 5. 补齐运行时文件并构建安装包

源码包不含大文件，所以 `npm run tauri:build` 会先执行 `npm run speech:verify`，在缺少运行时文件时停止。这是预期行为。

### 5.1 FFmpeg

从 https://www.gyan.dev/ffmpeg/builds/ 获取 Windows x64 静态构建，把 `ffmpeg.exe` 放到：

```text
src-tauri/binaries/ffmpeg.exe
```

注意该构建启用 GPLv3 + libx264，再分发编译产物时必须遵守其许可证，见 `src-tauri/binaries/FFMPEG-NOTICE.txt`。

### 5.2 镜头检测（TransNetV2 / Silero VAD）

按 `src-tauri/binaries/transnetv2/SETUP.md` 下载模型、准备内嵌 Python 3.10 + onnxruntime，放到 `src-tauri/binaries/transnetv2/`。模型文件的 SHA-256 在文档中固定。

### 5.3 本地语音转写（faster-whisper）

```powershell
./scripts/setup-faster-whisper.ps1
npm run speech:prepare          # 准备 small 模型
npm run speech:prepare:all      # 准备 small / medium / large-v3
npm run speech:verify           # 离线校验
```

详见 `docs/faster-whisper.md`。模型大小分别为约 486 MB / 1.53 GB / 3.09 GB；磁盘空间不足时只准备 `small` 即可。

### 5.4 构建 MSI 或离线 ZIP

```powershell
npm run tauri:build             # 普通 MSI（内置 small 模型）
npm run tauri:build:offline     # ZIP64 离线包（含三个模型与 CPU 运行时）
```

构建产物位于 `src-tauri/target/release/` 或 `release/`。这些目录都已忽略，不要提交。

---

## 6. 常用命令

| 命令 | 用途 |
| --- | --- |
| `npm ci` | 按锁文件安装前端依赖 |
| `npm run dev` | 仅启动 Vite 前端（1420 端口） |
| `npm run tauri:dev` | 启动完整桌面开发版 |
| `npm run build` | CSS 检查 + TypeScript + Vite 生产构建 |
| `npm run check:css` | 仅运行严格 CSS 健康检查 |
| `npm run test:css` | 运行 CSS 健康检查单元测试 |
| `npm run tauri:build` | 构建 MSI（需先补齐运行时） |
| `npm run speech:prepare[:all]` | 下载并校验语音模型 |
| `npm run speech:verify` | 离线校验语音模型与内嵌运行时 |
| `npm run tauri:build:offline` | 构建完整离线 ZIP |
| `node --test tests/<file>.test.mjs` | 运行单个 Node 测试 |

---

## 7. 测试

```powershell
# 纯 Node 测试（无需浏览器）
node --test tests/cssHealth.test.mjs tests/creationCategories.test.mjs

# Rust 单元测试
cargo test --manifest-path src-tauri/Cargo.toml --lib

# 浏览器交互测试
npm install --save-dev playwright
node --test tests/storyMindMap.browser.test.mjs
```

浏览器测试说明：

- 测试脚本通过 `tests/browser-playwright.cjs` 加载 Playwright，不再依赖任何本机绝对路径。
- 若 Playwright 已安装在别处，设置 `PLAYWRIGHT_MODULE_PATH` 指向其目录。
- 浏览器固定使用 Microsoft Edge；自定义安装路径可设置 `AIDY_EDGE_EXECUTABLE`。详见 `docs/browser-testing.md`。
- 测试中使用模拟服务，不会消耗真实 API 额度。

---

## 8. 提示词与数据目录

`data/` 下的文件是程序运行时提示词的**唯一来源**，不是普通示例文件：

```text
data/工作流提示词/         按创作类型和工序分类的 .txt 模板
data/自定义提示词/         用户自定义提示词库，支持同名封面图片
data/*/_index.json        程序维护的编号与配置，一般不要手改
```

- 首次启动会把初始模板写入这些目录；之后界面修改会写回 `.txt`，外部修改会在约 2 秒内同步到界面。
- 每个 `.txt` 只保存提示词正文，UTF-8 编码，不超过 1 MB。
- 想恢复初始模板，删除对应目录下的 `.txt` 后重启程序即可。

---

## 9. 发布到 GitHub 前的检查清单

本包已经做过一次清理，但如果你在本地运行过程序，请再次确认：

```powershell
git status --short
git diff --check
```

然后逐项确认：

1. 没有 `.env`、`.env.local`、`*.pem`、`*.key`、证书或密钥文件。
2. 没有 `node_modules/`、`dist/`、`src-tauri/target/`、`tmp/`、`.tmp/`、`release/`。
3. 没有 `*.log`、`artifacts/`、浏览器 profile、项目导出包或用户图片。
4. 没有真实项目名、账号、邮箱、本机绝对路径。
5. `LICENSE` 中的版权主体改成你自己的名字或组织；默认使用 MIT，若需改协议请替换整个文件。
6. 若发布编译产物（MSI / ZIP），阅读 `THIRD_PARTY_NOTICES.md`，特别是 FFmpeg 的 GPLv3+ 要求。
7. `.gitignore` 已包含常见排除项；新增生成目录时及时补充。

---

## 10. 故障排查

| 现象 | 处理 |
| --- | --- |
| `npm run tauri:build` 提示缺少语音模型 | 先执行 `npm run speech:prepare`，再执行 `npm run speech:verify` |
| 开发版窗口打不开或白屏 | 确认 WebView2 已安装；删除 `tmp/desktop-dev-webview` 后重启（会丢失开发版本地登录态） |
| 提示构建目录权限不足 | 使用 `AIDY_DEV_BUILD_ROOT` 指定一个可正常写入的构建根目录；启动与关闭需使用同一设置 |
| 1420 / 1421 端口被占用 | `npm run dev` 使用 1420，开发桌面版可能使用 1421；关闭占用进程或传入 `--port` |
| 浏览器测试报找不到 Playwright | 执行 `npm install --save-dev playwright`，或设置 `PLAYWRIGHT_MODULE_PATH` |
| 本地服务测试连接失败 | 确认服务已启动，地址是页面根地址而不是 API 端点；见对应 `docs/local-*.md` |
| 字幕识别报 `Unable to open file 'model.bin'` | 模型路径带 `\\?\` 前缀时脚本会转换；若仍失败，确认模型已按清单校验完整 |

---

## 11. 文档索引

- `docs/development.md`：桌面开发启动与目录约定
- `docs/faster-whisper.md`：字幕、模型准备与离线包
- `docs/local-qwen-image.md` / `docs/local-minimax-h3.md` / `docs/local-language-music.md`：本地统一服务
- `docs/manju-video.md`：漫剧创作视频 API
- `docs/browser-testing.md`：浏览器测试与 Edge 配置
- `docs/ui-design-spec.md`：界面设计规范
- `src-tauri/binaries/transnetv2/SETUP.md`：镜头检测运行时准备

---

## 12. 许可证与发布策略

**本仓库只发布源码**：不附带 FFmpeg 可执行文件、模型权重或其他第三方二进制。用户按本文档自行准备这些组件。因此当前发布方式下没有分发 GPL 程序的义务，项目代码可以保持 MIT。

如果以后发布编译好的 MSI / ZIP，发布者需要单独履行被打包组件的许可证义务，尤其是带 libx264 的 FFmpeg 构建属于 GPLv3 或更高版本；详见 `THIRD_PARTY_NOTICES.md`。

项目代码默认使用 MIT 许可证，见 `LICENSE`。第三方组件的许可证与声明见 `THIRD_PARTY_NOTICES.md` 以及 `src-tauri/binaries/` 下的 NOTICE / LICENSE 文件。发布前请由项目所有者确认版权主体与许可证选择。
