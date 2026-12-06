param([string]$IndexUrl = 'https://pypi.org/simple')
$ErrorActionPreference = 'Stop'
$speechRoot = Join-Path $PSScriptRoot '../src-tauri/binaries/faster-whisper-cpu'
$speechPython = Join-Path $speechRoot 'python'
$existingPython = Join-Path $PSScriptRoot '../src-tauri/binaries/transnetv2/python'
if (Test-Path $speechRoot) { throw 'CPU runtime directory already exists. Move it aside before preparing a fresh runtime.' }
New-Item -ItemType Directory -Force -Path $speechPython | Out-Null
# Use a separate copy of the existing embedded Python; keep shot detection dependencies intact.
Get-ChildItem -LiteralPath $existingPython -File | Copy-Item -Destination $speechPython -Force
$speechPackages = Join-Path $speechPython 'Lib/site-packages'
New-Item -ItemType Directory -Force -Path $speechPackages | Out-Null
py -3 -m pip install --disable-pip-version-check --index-url $IndexUrl --target $speechPackages -r (Join-Path $PSScriptRoot '../src-tauri/binaries/faster-whisper/requirements.txt')
if ($LASTEXITCODE -ne 0) { throw 'Unable to install faster-whisper CPU dependencies.' }
Get-ChildItem -LiteralPath $speechPackages -Recurse -File | Where-Object { $_.Name -match '^(cublas|cudnn).*\.dll$' } | Remove-Item -Force
& (Join-Path $speechPython 'python.exe') -c "import ctranslate2; assert len(ctranslate2.get_supported_compute_types(chr(99)+chr(112)+chr(117))) > 0"

if ($LASTEXITCODE -ne 0) { throw 'Embedded faster-whisper CPU runtime verification failed.' }
