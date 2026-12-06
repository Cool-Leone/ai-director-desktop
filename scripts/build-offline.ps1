$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '..')
try {
    py -3 scripts/prepare-speech-models.py --models all
    if ($LASTEXITCODE -ne 0) { throw 'Speech model preparation failed.' }
    # Build a fresh executable with embedded production frontend, without the MSI cabinet limit.
    npm run tauri -- build --no-bundle
    if ($LASTEXITCODE -ne 0) { throw 'Offline application build failed.' }
    py -3 scripts/package-offline.py
    if ($LASTEXITCODE -ne 0) { throw 'Offline ZIP packaging failed.' }
} finally {
    Pop-Location
}
