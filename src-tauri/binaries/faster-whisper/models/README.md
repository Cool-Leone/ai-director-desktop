# Speech model directory (empty in source archive)

Model weights are large (small ~486 MB, medium ~1.53 GB, large-v3 ~3.09 GB) and
are not distributed with the source code. File names, sizes, sources and
SHA-256 hashes are pinned in `src-tauri/resources/speech-model-manifest.json`.

From the project root:

```powershell
npm run speech:prepare          # prepare the small model
npm run speech:prepare:all      # prepare small, medium and large-v3
npm run speech:verify           # verify without downloading
```

See `docs/faster-whisper.md` for the full offline/ZIP workflow and model licenses.
