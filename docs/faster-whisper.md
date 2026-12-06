# 全片字幕

剪辑工具栏的“生成全片字幕”将当前时间线最终播放的全部声音混成 16 kHz 单声道音频，再默认通过本地 faster-whisper 转写。本地识别包括视频原声和独立音频轨道；处理裁剪、全片偏移、变速、倒放、静音/独显、音量及淡入淡出关键帧。时间线空白和尾部静音保持原时间。无需渲染视频画面。

## 使用

选择自动语言检测或指定语言，模型选择 small / medium / large-v3。本地模式默认 medium 和中文，其他语言或混合语音可手动选择相应语言或自动检测。自动模式使用多语言识别，保留原文而不翻译。中文识别结果在断句后通过内置 OpenCC 词典统一转为简体，不改变时间戳；其他语言保留原文。已生成的字幕可用“替换先前自动生成的字幕”重新识别更新，手动文字保留。本地模式使用 NVIDIA CUDA GPU、float16，不会自动回退到 CPU；需要兼容的 NVIDIA 驱动及 CUDA 12/cuDNN 9 运行库。VAD 最长片段为 30 秒，静音阈值 500 毫秒、padding 300 毫秒。

优先读取软件内置的 binaries/faster-whisper/models/<模型名>，再读取应用数据目录的 speech-models 缓存。内置模型直接加载，不联网、不复制到用户缓存。普通 MSI 内置 small，首次使用默认 medium 时需联网下载约 1.53 GB；完整离线 ZIP 内置三个模型。只有所选模型未包含且未缓存时才联网：先尝试 Hugging Face，不可用时使用 ModelScope 的 pengzhendong/faster-whisper-* 镜像。镜像文件大小及 SHA-256 固定在 resources/speech-model-manifest.json。本地识别不会上传录音。下载和识别支持取消；取消或失败保留原文字。

Windows 下 Tauri 可能返回带 `\\?\` 前缀的资源路径。Python 可以校验这些路径，但 CTranslate2 无法直接加载，会报 `Unable to open file 'model.bin'`。识别脚本在传入模型引擎前将本地盘符及 UNC 路径转换为普通 Windows 路径，无需移动或重新下载模型。

字幕根据真实词级时间戳断句（最长约 42 字符或 6 秒），按项目帧率对齐并裁到全片范围，生成一组普通文字片段。默认新建文字轨道；已有自动字幕时默认替换自动字幕，手动文字保留。也可选择保留原字幕并新建轨道。生成作为一次时间线操作支持撤销/重做，结果可继续修改文字、字号、颜色及起止时间。识别期间时间线/素材改变则拒绝应用过期结果。

## 准备打包

Windows 运行环境与镜头检测分离，随 Tauri resources 一起打包。运行：

```powershell
./scripts/setup-faster-whisper.ps1
# 可指定 Python 包镜像
./scripts/setup-faster-whisper.ps1 -IndexUrl https://pypi.tuna.tsinghua.edu.cn/simple
```

脚本从已有 transnetv2/python 复制嵌入式 CPython 基础文件，并按 binaries/faster-whisper/requirements.txt 安装固定版本依赖。运行时在 binaries/faster-whisper/python，不入 Git；应用包携带它，不要求用户安装 Python。开发环境缺少内嵌环境时才回退系统 Python。

### 模型大小与提前准备

| 模型 | 文件总大小（十进制） | 字节数 |
| --- | --- | ---: |
| small | 486 MB | 486,212,372 |
| medium | 1.53 GB | 1,530,571,735 |
| large-v3 | 3.09 GB | 3,090,835,702 |
| 合计 | 5.11 GB | 5,107,619,809 |

以上为所需模型文件的实际未压缩大小，不含 Python、CUDA/cuDNN、FFmpeg、应用和其他模型。GPU float16 加载不会减小原始 model.bin 的磁盘体积。

```powershell
# 准备普通安装包：复用并校验本机缓存，缺失时提前下载 small
npm run speech:prepare
# 提前准备三个模型
npm run speech:prepare:all
# 只额外准备某个模型（仍会确保内置 small 可用）
npm run speech:prepare -- --models large-v3
# 校验内置 small、SHA-256 和内嵌 Python，不联网、不自动下载
npm run speech:verify
# 普通 MSI：构建前自动执行上述校验，缺失/损坏/未完成时停止
npm run tauri:build
```

发布模型存放于 release/speech-models/<模型名>，准备脚本另外将 small 放入 src-tauri/binaries/faster-whisper/models/small，供 MSI resources 携带。大文件均已忽略，不入 Git。准备过程只读用户缓存，不更改正在使用的缓存；下载使用独立 .part，支持服务器允许的断点续传，完整验证后才标记完成。

从源码或 target/debug 运行时，识别脚本会在内置模型之后、用户缓存和联网下载之前，检查当前工程的 release/speech-models/<模型名>，直接加载已经准备好的模型，不复制大文件。工程通过 Cargo.toml 和准备脚本确认；安装版仍按内置模型和用户缓存查找。

### 完整离线 ZIP

large-v3 的 model.bin 为 3,087,284,237 字节，超过 MSI 压缩 CAB 单文件的 2 GB 限制，因此不要把它直接塞进当前 MSI。完整版本使用支持 ZIP64 的离线包：

```powershell
npm run tauri:build:offline
```

该命令准备并校验三个模型，重新构建生产 EXE（含前端），按 Tauri Windows 资源路径收集运行环境与全部模型，生成 release/AI-Director-0.1.0-windows-x64-offline.zip。解压后运行 AI-Director/ai-director.exe，保留同级 binaries、resources 文件夹，无需安装 Python、无需再下载语音模型。ZIP 大小取决于压缩率，解压空间需包含约 5.11 GB 模型及其余应用组件。Windows 仍需 WebView2；ZIP 不包含 WebView2 安装器。

ZIP 写入 .zip.part，完成后替换最终文件；失败不会把半成品误认为发布包。普通 MSI 保持 small，medium/large-v3 在该版本中可按需下载。

## 验证

```powershell
py -3 tests/speech_models.test.py
node --experimental-strip-types --test tests/editSubtitles.test.mjs tests/editSubtitles.browser.test.mjs
cargo test --manifest-path src-tauri/Cargo.toml speech_to_text::tests --lib
npm run build
```
