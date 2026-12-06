# Bundled shot detector

The Windows application ships the model, a portable Python runtime and CPU inference
dependencies. End users need no Python installation or model download. FFmpeg is
provided separately at `binaries/ffmpeg.exe`.

Pinned inputs:

- Python 3.10.11 x64 embedded distribution:
  https://www.python.org/ftp/python/3.10.11/python-3.10.11-embed-amd64.zip
- `onnxruntime==1.23.2`, `numpy==2.2.6` (Windows x64 wheels).
- Model release:
  https://github.com/compilons/videosteno-models/releases/download/transnetv2-v1/transnetv2.onnx
- Model SHA256:
  `43d4e5c404c8ae06f8cb5a196c13bebf739381d432ddb6bd2d9d3a488e77b436`.
- Upstream model, conversion details and licenses: `MODEL.md`,
  `transnetv2.onnx.json`, `LICENSE.txt`. Python/package licenses accompany their files.

To recreate the runtime, extract the embedded Python zip into `python/`, install
Windows x64 CPython 3.10 wheels into `python/Lib/site-packages/` with the pinned
versions above, and set `python/python310._pth` to:

```text
python310.zip
.
Lib/site-packages
import site
```

Keep `detect.py`, the model and provenance files alongside `python/`. The Tauri
resource entry `binaries/transnetv2/` includes this complete directory when packaged.
Inference uses CPU only, telemetry is disabled and bytecode caching is disabled by
the Rust launcher.

The helper decodes every source frame at 48×27 RGB without frame rate conversion,
uses original presentation timestamps, and evaluates 100-frame windows with a
50-frame stride. Threshold: 0.5. Adjacent transition predictions produce one
boundary; short hard transitions can be refined to the nearby frame difference peak.
Gradual transitions use the predicted interval midpoint. This is a boundary
proposal, so the UI allows manual correction before rendering.

FFmpeg re-encodes each adjusted half-open interval as H.264 CRF 18 with original
resolution (odd dimensions pad to even) and optional source audio as AAC 192k.
Finished files are cached by source metadata and boundaries; partial output is
never registered as a finished clip. Detection tests use synthetic hard cuts;
they do not constitute a quality benchmark for all source material.

Validation from the repository root:

```powershell
cargo test --offline --manifest-path src-tauri/Cargo.toml learning_clips
node --test tests/learningVideo.browser.test.mjs tests/learningGeneration.browser.test.mjs tests/learningCombinedSend.browser.test.mjs
```
