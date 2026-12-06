"""Create a ZIP64 release with resource paths matching Tauri's Windows resource directory."""
import json
import importlib.util
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("prepare_speech", ROOT / "scripts/prepare-speech-models.py")
prepare = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prepare)


def release_files():
    config = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
    files = {"ai-director.exe": ROOT / "src-tauri/target/release/ai-director.exe"}
    if not files["ai-director.exe"].is_file():
        raise RuntimeError("请使用 npm run tauri:build:offline 构建新的程序。")
    for relative in config["bundle"]["resources"]:
        source = ROOT / "src-tauri" / relative
        if not source.exists():
            raise RuntimeError(f"缺少打包资源：{relative}")
        for path in sorted(source.rglob("*")) if source.is_dir() else [source]:
            if path.is_file() and "__pycache__" not in path.parts and path.suffix not in (".pyc", ".pyo"):
                files[path.relative_to(ROOT / "src-tauri").as_posix()] = path
    for model in prepare.MODELS:
        folder = prepare.MODEL_STORE / model
        prepare.worker.verify_model(folder, model, hashes=True)
        for entry in prepare.worker.model_info(model)["files"]:
            files[f"binaries/faster-whisper/models/{model}/{entry['name']}"] = folder / entry["name"]
    if any(path.suffix == ".part" for path in files.values()):
        raise RuntimeError("发布资源包含未完成下载，停止打包。")
    return files


def main():
    prepare.verify_bundle()
    files = release_files()
    config = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
    destination = ROOT / f"release/AI-Director-{config['version']}-windows-x64-offline.zip"
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_suffix(".zip.part")
    with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=1, allowZip64=True) as archive:
        for relative, path in files.items():
            print(relative, flush=True)
            archive.write(path, "AI-Director/" + relative)
        archive.writestr("AI-Director/离线版使用说明.txt", "解压整个文件夹后运行 ai-director.exe，请保留 binaries 和 resources 文件夹。\r\n内置 small / medium / large-v3，生成字幕无需下载模型，不要求安装 Python。\r\nWindows 需要已安装 WebView2（Windows 11 通常自带；不包含在本 ZIP 中）。\r\n")
    temporary.replace(destination)
    print(f"Offline ZIP: {destination} ({destination.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
