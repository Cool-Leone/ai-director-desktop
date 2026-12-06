# Runtime binaries (not included in the source archive)

This folder is part of the Tauri `resources` list. The source distribution only
contains the scripts, licenses and notices needed to recreate the runtime files.
Large executables, embedded Python runtimes and model weights are deliberately
excluded from source control.

| Path | Status in source archive | How to recreate |
| --- | --- | --- |
| `ffmpeg.exe` | Excluded (~128 MB, GPLv3+ build) | Download a Windows x64 build; see `FFMPEG-NOTICE.txt`. |
| `transnetv2/transnetv2.onnx`, `transnetv2/silero_vad.onnx` | Excluded | Follow `transnetv2/SETUP.md` and `transnetv2/MODEL.md`. |
| `transnetv2/python/` | Excluded | Follow `transnetv2/SETUP.md`. |
| `faster-whisper/python/` | Excluded | Run `scripts/setup-faster-whisper.ps1`. |
| `faster-whisper-cpu/python/` | Excluded | Run `npm run tauri:build:offline` preparation. |
| `faster-whisper/models/*`, `faster-whisper-cpu/models/*` | Excluded | Run `npm run speech:prepare` or `npm run speech:prepare:all`. |

`npm run tauri:build` runs `npm run speech:verify` first and will stop with a
clear error until the required runtime files are present. Plain `npm run dev`
and `npm run build` (frontend only) do not need these files.
