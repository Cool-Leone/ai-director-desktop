# Bundled Silero VAD

The local automatic shot grouping feature uses the official Silero VAD ONNX model.
It runs offline using the existing bundled NumPy and ONNX Runtime CPU environment.
No PyTorch installation, audio upload, ASR or model download is needed at runtime.

- Upstream: https://github.com/snakers4/silero-vad
- Distribution: https://pypi.org/project/silero-vad/6.2.3/
- Wheel: `silero_vad-6.2.3-py3-none-any.whl`
- Wheel SHA256: `7b7f5436cfcb02fae583a05b512ea96467fd449fe54cb49a5e4f06c51a1e43b8`
- Extracted member: `silero_vad/data/silero_vad.onnx`, unmodified
- Model size: 2,327,524 bytes (2.33 MB / 2.22 MiB)
- Model SHA256: `1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3`
- License: MIT, bundled verbatim as `SILERO-VAD-LICENSE`

`detect_vad.py` uses 16,000 Hz mono PCM; 512 samples per step, 64 context
samples, recurrent state `(2, 1, 128)`. It applies onset 0.5 / offset 0.35,
160 ms minimum silence, 250 ms minimum speech and 80 ms speech padding.
Returned timestamps stay on the original media timeline, including audio delay.
Grouping combines these pauses with the existing original shot boundaries;
it does not infer sentence endings. The application caches detection locally by
source path, length, modification time and detector pipeline version.

API-based smart grouping remains a separate, explicit user action.
