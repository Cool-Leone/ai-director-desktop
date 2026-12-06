# Local speech recognition runtime

Built with `scripts/setup-faster-whisper.ps1`, using the existing embedded CPython 3.10 distribution and faster-whisper 1.2.1 (MIT). Dependencies retain their original license files and package metadata in `python/Lib/site-packages`.

The MSI includes the multilingual small model. The offline ZIP includes small, medium and large-v3. Additional models can be downloaded on first use and cached under the application's `speech-models` directory. No user audio is sent to an inference service.

Whisper weights originate from OpenAI Whisper (MIT): https://github.com/openai/whisper . CTranslate2 conversions are distributed by Systran/faster-whisper and the pengzhendong/faster-whisper-* mirrors on ModelScope. Exact filenames, sizes, sources and SHA-256 values are pinned in `resources/speech-model-manifest.json`. See `MODEL-LICENSE.txt` for the original Whisper license.
