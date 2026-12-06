"""Prepare pinned, verified speech models; standard-library-only release tooling."""
import argparse
import importlib.util
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("speech_worker", ROOT / "src-tauri/resources/faster_whisper_transcribe.py")
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)
MODELS = ("small", "medium", "large-v3")
BUNDLE = ROOT / "src-tauri/binaries/faster-whisper"
MODEL_STORE = ROOT / "release/speech-models"


def check_runtime():
    python = ROOT / "src-tauri/binaries/faster-whisper-cpu/python/python.exe"
    if not python.is_file():
        raise RuntimeError("请先运行 scripts/setup-faster-whisper.ps1 准备 CPU 内嵌 Python。")
    subprocess.run([str(python), "-B", "-c", "import faster_whisper, ctranslate2, av; assert 'int8' in ctranslate2.get_supported_compute_types('cpu'); from opencc import OpenCC; assert OpenCC('t2s').convert('該') == '该'"], check=True)


def verify_bundle():
    worker.verify_model(BUNDLE / "models/small", "small", hashes=True)
    # large-v3 exceeds the single-file limit in an MSI cabinet. Keep the installer predictable.
    unexpected = [p.name for p in (BUNDLE / "models").iterdir() if p.name != "small"]
    if unexpected:
        raise RuntimeError("MSI 只内置 small；其他模型请放 release/speech-models，使用离线 ZIP 分发：" + ", ".join(unexpected))
    if list(BUNDLE.rglob("*.part")):
        raise RuntimeError("内置语音组件包含未完成的下载，停止打包。")
    check_runtime()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--models", nargs="+", choices=[*MODELS, "all"], default=["small"])
    parser.add_argument("--verify-only", action="store_true")
    args = parser.parse_args()
    selected = MODELS if "all" in args.models else tuple(dict.fromkeys(args.models))
    cache = Path(os.environ.get("APPDATA", str(Path.home()))) / "com.aidirector.app/speech-models"
    for model in selected:
        destination = MODEL_STORE / model
        if args.verify_only:
            # MSI only needs its own model, not a duplicate release cache.
            if model != "small":
                worker.verify_model(destination, model, hashes=True)
        else:
            worker.prepare_model(destination, model, seed=cache / ("modelscope-" + model))
        print(f"{model}: {sum(f['size'] for f in worker.model_info(model)['files']):,} bytes", flush=True)
    if not args.verify_only:
        # Always prepare the MSI default, even when only an optional model was requested.
        worker.prepare_model(BUNDLE / "models/small", "small", seed=MODEL_STORE / "small" if (MODEL_STORE / "small").exists() else cache / "modelscope-small")
    verify_bundle()
    print("Speech bundle verified (file sizes + SHA-256 + Python runtime).", flush=True)


if __name__ == "__main__":
    main()
