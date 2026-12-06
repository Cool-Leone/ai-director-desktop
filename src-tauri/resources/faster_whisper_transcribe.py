"""Local transcription worker; stdout is newline-delimited JSON for the desktop host."""
import argparse
import json
import sys
import hashlib
from pathlib import Path
import urllib.request
import shutil
import os


def emit(stage, **payload):
    print(json.dumps({"stage": stage, **payload}, ensure_ascii=True), flush=True)


def file_sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def model_info(model):
    manifest = Path(__file__).with_name("speech-model-manifest.json")
    return json.loads(manifest.read_text(encoding="utf-8"))["models"][model]


def verify_model(directory, model, hashes=False):
    """Pinned file sizes at startup; full SHA-256 verification before distribution."""
    directory = Path(directory)
    for info in model_info(model)["files"]:
        path = directory / info["name"]
        if not path.is_file() or path.stat().st_size != info["size"]:
            raise RuntimeError(f"模型 {model} 文件不完整：{info['name']}，请重新准备离线模型。")
        if hashes and file_sha256(path) != info["sha256"]:
            raise RuntimeError(f"模型 {model} 校验失败：{info['name']}，请重新准备离线模型。")
    if list(directory.glob("*.part")):
        raise RuntimeError(f"模型 {model} 尚有未完成的下载，不能用于离线分发。")


def prepare_model(directory, model, seed=None):
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    info = model_info(model)
    base = "https://modelscope.cn/api/v1/models/" + info["source"]
    for entry in info["files"]:
        target = directory / entry["name"]
        temporary = target.with_suffix(target.suffix + ".part")
        if target.is_file() and target.stat().st_size == entry["size"] and file_sha256(target) == entry["sha256"]:
            temporary.unlink(missing_ok=True)
            continue
        cached = Path(seed) / entry["name"] if seed else None
        if cached and cached.is_file() and cached.stat().st_size == entry["size"] and file_sha256(cached) == entry["sha256"]:
            shutil.copyfile(cached, temporary)
            temporary.replace(target)
            continue
        # Resume interrupted release downloads without modifying the user's model cache.
        offset = temporary.stat().st_size if temporary.exists() else 0
        if offset >= entry["size"]:
            temporary.unlink()
            offset = 0
        request = urllib.request.Request(base + "/repo?Revision=master&FilePath=" + entry["name"])
        if offset:
            request.add_header("Range", f"bytes={offset}-")
        with urllib.request.urlopen(request, timeout=60) as response:
            if response.status != 206 or not response.headers.get("Content-Range", "").startswith(f"bytes {offset}-"):
                offset = 0
            completed, previous = offset, -1
            with temporary.open("ab" if offset else "wb") as output:
                while chunk := response.read(1024 * 1024):
                    output.write(chunk)
                    completed += len(chunk)
                    percent = int(completed / max(entry["size"], 1) * 100)
                    if percent != previous:
                        emit("loading", message=f"正在下载 {model}/{entry['name']}…", progress=percent)
                        previous = percent
        if completed != entry["size"] or file_sha256(temporary) != entry["sha256"]:
            temporary.unlink(missing_ok=True)
            raise RuntimeError("模型文件校验失败，请重新下载。")
        temporary.replace(target)
    verify_model(directory, model, hashes=True)
    (directory / ".complete").write_text("verified", encoding="utf-8")
    return str(directory)


def development_model_store():
    # The worker runs from src-tauri/resources or target/<profile>/resources in
    # a checkout. Installed builds use their bundled models and user cache.
    for root in Path(__file__).resolve().parents:
        if (root / "src-tauri/Cargo.toml").is_file() and (root / "scripts/prepare-speech-models.py").is_file():
            return root / "release/speech-models"
    return None


def resolve_model(args):
    # Resolve local release files before importing any download client or using the network.
    if args.bundled_models:
        bundled = Path(args.bundled_models) / args.model
        if bundled.exists():
            verify_model(bundled, args.model)
            emit("loading", message="正在加载内置语音模型…")
            return str(bundled)

    store = development_model_store()
    if store is not None:
        prepared = store / args.model
        if prepared.exists():
            verify_model(prepared, args.model)
            emit("loading", message="正在加载已下载的本地语音模型…")
            return str(prepared)

    directory = Path(args.model_cache) / ("modelscope-" + args.model)
    if (directory / ".complete").is_file():
        verify_model(directory, args.model)
        return str(directory)
    from faster_whisper.utils import download_model
    try:
        cached = Path(download_model(args.model, cache_dir=args.model_cache, local_files_only=True))
        if all((cached / name).is_file() for name in ("config.json", "model.bin", "tokenizer.json")):
            return str(cached)
    except Exception:
        pass
    try:
        with urllib.request.urlopen("https://huggingface.co/api/models/Systran/faster-whisper-" + args.model, timeout=5):
            pass
        return download_model(args.model, cache_dir=args.model_cache)
    except Exception:
        emit("loading", message="正在从备用源下载语音模型…")
    return prepare_model(directory, args.model)


def model_path_for_runtime(path):
    """CTranslate2 cannot open Tauri's verbatim Windows resource paths."""
    path = str(path)
    if sys.platform == "win32" and path.startswith("\\\\?\\"):
        if path[4:8].upper() == "UNC\\":
            return "\\\\" + path[8:]
        return path[4:]
    return path


def transcribe(args):
    from faster_whisper import WhisperModel
    from faster_whisper.audio import decode_audio
    from faster_whisper.vad import get_speech_timestamps, VadOptions
    from opencc import OpenCC

    simplified = OpenCC("t2s")
    emit("loading", message="正在准备语音模型…")
    model = WhisperModel(model_path_for_runtime(resolve_model(args)), device="cpu", compute_type="int8")
    audio = decode_audio(args.input, sampling_rate=16000)
    speech_ranges = get_speech_timestamps(audio, VadOptions(min_silence_duration_ms=500, max_speech_duration_s=30, speech_pad_ms=300))
    def recognize_ranges():
        for speech in speech_ranges:
            offset = speech["start"] / 16000
            segments, info = model.transcribe(
                audio[speech["start"]:speech["end"]],
                language=None if args.language == "auto" else args.language,
                task="transcribe", vad_filter=False, word_timestamps=True,
                condition_on_previous_text=False, multilingual=args.language == "auto",
            )
            for segment in segments:
                yield segment, offset, info.language

    emit("recognizing", message="正在识别全片语音…", progress=0)
    result = []
    for segment, offset, language in recognize_ranges():
        first_result = len(result)
        words = list(segment.words or [])
        if not words:
            if segment.text.strip():
                result.append({"start": offset + segment.start, "end": offset + segment.end, "text": segment.text.strip()})
        else:
            group = []
            for word in words:
                current = "".join(w.word for w in group)
                if group and (len(current + word.word) > 42 or word.end - group[0].start > 6
                              or word.start - group[-1].end > 0.6):
                    result.append({"start": offset + group[0].start, "end": offset + group[-1].end, "text": current.strip()})
                    group = []
                group.append(word)
            if group:
                result.append({"start": offset + group[0].start, "end": offset + group[-1].end,
                               "text": "".join(w.word for w in group).strip()})
        if language == "zh":
            for subtitle in result[first_result:]:
                subtitle["text"] = simplified.convert(subtitle["text"])
        emit("recognizing", message="正在识别全片语音…", progress=min(99, int((offset + segment.end) / max(args.duration, 0.01) * 100)))
    emit("result", segments=result)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--model", choices=["small", "medium", "large-v3"], default="medium")
    parser.add_argument("--language", default="auto")
    parser.add_argument("--model-cache", required=True)
    parser.add_argument("--bundled-models", default="")
    parser.add_argument("--duration", type=float, required=True)
    try:
        transcribe(parser.parse_args())
    except Exception as error:
        emit("error", message=str(error))
        sys.exit(1)
