"""Release model resolution and integrity tests; no downloads or heavyweight imports."""
import importlib.util
import io
import json
import sys
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("worker", ROOT / "src-tauri/resources/faster_whisper_transcribe.py")
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)
spec = importlib.util.spec_from_file_location("package", ROOT / "scripts/package-offline.py")
package = importlib.util.module_from_spec(spec)
spec.loader.exec_module(package)


class ModelsTest(unittest.TestCase):
    def test_chinese_transcription_is_simplified_after_grouping_without_retiming(self):
        plain = SimpleNamespace(start=0.2, end=0.8, text=" 本就該去死 ", words=[])
        words = SimpleNamespace(start=1, end=2, text="", words=[
            SimpleNamespace(start=1, end=1.4, word="後來"),
            SimpleNamespace(start=1.4, end=2, word="發現頭髮，Hello。"),
        ])
        for language, detected, original, expected in [
            ("auto", "zh", " 本就該去死 ", "本就该去死"),
            ("zh", "zh", " 本就該去死 ", "本就该去死"),
            ("en", "en", "Hello, world.", "Hello, world."),
            ("auto", "ja", "図書館で勉強する", "図書館で勉強する"),
        ]:
            with self.subTest(language=language, detected=detected):
                plain.text = original
                transcribe = unittest.mock.Mock(return_value=(iter([plain, words]), SimpleNamespace(language=detected)))
                model = SimpleNamespace(transcribe=transcribe)
                create_model = unittest.mock.Mock(return_value=model)
                vad_options = unittest.mock.Mock(return_value=None)
                events = []
                modules = {
                    "ctranslate2": SimpleNamespace(get_supported_compute_types=lambda device: {"float16"}),
                    "faster_whisper": SimpleNamespace(WhisperModel=create_model),
                    "faster_whisper.audio": SimpleNamespace(decode_audio=lambda *a, **kw: [0] * 64000),
                    "faster_whisper.vad": SimpleNamespace(
                        VadOptions=vad_options,
                        get_speech_timestamps=lambda *a: [{"start": 16000, "end": 64000}],
                    ),
                }
                args = SimpleNamespace(input="audio.wav", language=language, duration=4)
                with patch.dict(sys.modules, modules), patch.object(worker, "resolve_model", return_value="model"), patch.object(worker, "emit", side_effect=lambda stage, **payload: events.append((stage, payload))):
                    worker.transcribe(args)
                result = events[-1][1]["segments"]
                self.assertEqual(result[0], {"start": 1.2, "end": 1.8, "text": expected})
                self.assertEqual(result[1], {"start": 2, "end": 3, "text": "后来发现头发，Hello。" if detected == "zh" else "後來發現頭髮，Hello。"})
                self.assertEqual(transcribe.call_args.kwargs["task"], "transcribe")
                create_model.assert_called_once_with("model", device="cpu", compute_type="int8")
                vad_options.assert_called_once_with(min_silence_duration_ms=500, max_speech_duration_s=30, speech_pad_ms=300)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.info = {"source": "test", "files": [{"name": "model.bin", "size": 3, "sha256": worker.hashlib.sha256(b"abc").hexdigest()}]}
        self.patch = patch.object(worker, "model_info", return_value=self.info)
        self.patch.start()
        self.addCleanup(self.patch.stop)
        self.store_patch = patch.object(worker, "development_model_store", return_value=None)
        self.store_patch.start()
        self.addCleanup(self.store_patch.stop)

    def model(self, directory, content=b"abc"):
        directory.mkdir(parents=True)
        (directory / "model.bin").write_bytes(content)
        return directory

    def test_packaged_model_precedes_cache_without_network(self):
        bundled = self.model(self.root / "bundled/small")
        cache = self.model(self.root / "cache/modelscope-small", b"bad cache")
        (cache / ".complete").touch()
        with patch.object(worker.urllib.request, "urlopen", side_effect=AssertionError("network forbidden")):
            result = worker.resolve_model(SimpleNamespace(model="small", bundled_models=bundled.parent, model_cache=cache.parent))
        self.assertEqual(Path(result), bundled)

    def test_incomplete_bundle_fails_without_online_fallback(self):
        bundled = self.model(self.root / "bundled/small", b"x")
        with patch.object(worker.urllib.request, "urlopen", side_effect=AssertionError("network forbidden")):
            with self.assertRaisesRegex(RuntimeError, "不完整"):
                worker.resolve_model(SimpleNamespace(model="small", bundled_models=bundled.parent, model_cache=self.root / "cache"))

    def test_checkout_models_are_found_from_source_and_built_worker_only(self):
        checkout = self.root / "checkout"
        (checkout / "src-tauri").mkdir(parents=True)
        (checkout / "scripts").mkdir()
        (checkout / "src-tauri/Cargo.toml").touch()
        (checkout / "scripts/prepare-speech-models.py").touch()
        self.store_patch.stop()
        for relative in ("src-tauri/resources/worker.py", "src-tauri/target/debug/resources/worker.py"):
            with self.subTest(relative=relative), patch.object(worker, "__file__", str(checkout / relative)):
                self.assertEqual(worker.development_model_store(), checkout / "release/speech-models")
        # An installed worker must not search arbitrary release directories.
        with patch.object(worker, "__file__", str(self.root / "installed/resources/worker.py")):
            self.assertIsNone(worker.development_model_store())

    def test_all_prepared_models_precede_partial_cache_without_download_or_copy(self):
        for model in ("small", "medium", "large-v3"):
            with self.subTest(model=model):
                prepared = self.model(self.root / "release/speech-models" / model)
                partial = self.model(self.root / "cache" / ("modelscope-" + model), b"partial")
                (partial / "model.bin").rename(partial / "model.bin.part")
                args = SimpleNamespace(model=model, bundled_models=self.root / "bundle", model_cache=partial.parent)
                with patch.object(worker, "development_model_store", return_value=prepared.parent), patch.object(worker.urllib.request, "urlopen", side_effect=AssertionError("network forbidden")), patch.object(worker.shutil, "copyfile", side_effect=AssertionError("copy forbidden")):
                    self.assertEqual(Path(worker.resolve_model(args)), prepared)
                self.assertEqual((partial / "model.bin.part").read_bytes(), b"partial")

    def test_prepared_model_corruption_is_reported_without_redownloading(self):
        prepared = self.model(self.root / "release/speech-models/medium", b"x")
        args = SimpleNamespace(model="medium", bundled_models=self.root / "bundle", model_cache=self.root / "cache")
        with patch.object(worker, "development_model_store", return_value=prepared.parent), patch.object(worker.urllib.request, "urlopen", side_effect=AssertionError("network forbidden")):
            with self.assertRaisesRegex(RuntimeError, "不完整"):
                worker.resolve_model(args)

    def test_native_model_paths_accept_windows_resource_paths(self):
        with patch.object(worker.sys, "platform", "win32"):
            for resource_path, native_path in [
                (r"\\?\D:\AI Director\models\small", r"D:\AI Director\models\small"),
                (r"\\?\UNC\server\share\models\small", r"\\server\share\models\small"),
                (r"D:\AI Director\模型\small", r"D:\AI Director\模型\small"),
                (r"\\server\share\models\small", r"\\server\share\models\small"),
            ]:
                with self.subTest(path=resource_path):
                    self.assertEqual(worker.model_path_for_runtime(resource_path), native_path)

    def test_native_model_paths_preserve_other_platforms(self):
        with patch.object(worker.sys, "platform", "linux"):
            self.assertEqual(worker.model_path_for_runtime("/opt/models/small"), "/opt/models/small")
            path = r"\\?\models\small"
            self.assertEqual(worker.model_path_for_runtime(path), path)

    def test_release_check_detects_same_size_corruption_and_partial(self):
        folder = self.model(self.root / "small", b"xyz")
        with self.assertRaisesRegex(RuntimeError, "校验失败"):
            worker.verify_model(folder, "small", hashes=True)
        (folder / "model.bin").write_bytes(b"abc")
        (folder / "model.bin.part").touch()
        with self.assertRaisesRegex(RuntimeError, "未完成"):
            worker.verify_model(folder, "small")

    def test_preparation_reuses_verified_cache_without_mutating_it(self):
        seed = self.model(self.root / "seed")
        destination = self.root / "destination"
        with patch.object(worker.urllib.request, "urlopen", side_effect=AssertionError("network forbidden")):
            worker.prepare_model(destination, "small", seed=seed)
        worker.verify_model(destination, "small", hashes=True)
        self.assertEqual((seed / "model.bin").read_bytes(), b"abc")
        self.assertFalse((seed / ".complete").exists())
        self.assertTrue((destination / ".complete").is_file())

    def test_resume_handles_servers_ignoring_range(self):
        destination = self.root / "destination"
        destination.mkdir()
        (destination / "model.bin.part").write_bytes(b"a")
        response = io.BytesIO(b"abc")
        response.status, response.headers = 200, {}
        with patch.object(worker.urllib.request, "urlopen", return_value=response) as request:
            worker.prepare_model(destination, "small")
        self.assertEqual(request.call_args.args[0].get_header("Range"), "bytes=1-")
        self.assertEqual((destination / "model.bin").read_bytes(), b"abc")

    def test_offline_archive_paths_match_native_resource_resolution(self):
        tauri = self.root / "src-tauri"
        (tauri / "target/release").mkdir(parents=True)
        (tauri / "target/release/ai-director.exe").touch()
        (tauri / "resources").mkdir()
        (tauri / "resources/worker.py").touch()
        (tauri / "tauri.conf.json").write_text(json.dumps({"bundle": {"resources": ["resources/worker.py"]}}))
        store = self.root / "models"
        self.model(store / "small")
        with patch.object(package, "ROOT", self.root), patch.object(package.prepare, "MODEL_STORE", store), patch.object(package.prepare, "MODELS", ("small",)), patch.object(package.prepare, "worker", worker):
            files = package.release_files()
        self.assertEqual(set(files), {"ai-director.exe", "resources/worker.py", "binaries/faster-whisper/models/small/model.bin"})


if __name__ == "__main__":
    unittest.main()
