# Third-party notices

## Release scope

This repository publishes **source code only**. It does not distribute
`ffmpeg.exe`, embedded Python runtimes, model weights, or any other third-party
binary. Users obtain and configure those components themselves as described in
`README.md`. Because no GPL binary is distributed here, the project source can
remain under the MIT license in `LICENSE`.

If a compiled MSI or ZIP is released later, the publisher must separately
comply with the licenses of the bundled components — in particular the FFmpeg
build with libx264, which is GPLv3-or-later. See the notes below.

---

This source archive contains no third-party binaries or model weights. The
notices below are retained so that anyone rebuilding a distributable package
can comply with the corresponding licenses.

## Runtime components (downloaded separately)

| Component | License / notice | Location in source archive |
| --- | --- | --- |
| FFmpeg 6.1 Windows build (GPLv3+ with libx264) | https://ffmpeg.org/legal.html | `src-tauri/binaries/FFMPEG-NOTICE.txt` |
| faster-whisper 1.2.1 | MIT | `src-tauri/binaries/faster-whisper/NOTICE.md` |
| OpenAI Whisper model weights | MIT, Copyright (c) 2022 OpenAI | `src-tauri/binaries/faster-whisper/MODEL-LICENSE.txt` |
| TransNetV2 ONNX weights | MIT, Copyright (c) 2020 Tomáš Souček | `src-tauri/binaries/transnetv2/LICENSE.txt`, `MODEL.md` |
| Silero VAD ONNX model | MIT, Copyright (c) 2020-present Silero Team | `src-tauri/binaries/transnetv2/SILERO-VAD-LICENSE`, `SILERO-VAD-NOTICE.md` |
| Embedded CPython 3.10, onnxruntime, NumPy and other wheels | Their respective licenses accompany the generated files | Generated locally; see `src-tauri/binaries/transnetv2/SETUP.md` |

## Frontend and Rust dependencies

JavaScript dependencies are listed in `package.json` / `package-lock.json`;
Rust dependencies are locked in `src-tauri/Cargo.lock`. Each dependency keeps
its own license. Redistributing a compiled MSI or ZIP means including the
applicable third-party license texts.

## Application data

Project files, local request logs, saved API credentials and downloaded models
are created at runtime under the operating system's application-data directory.
They are not part of this source archive.
