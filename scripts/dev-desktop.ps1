$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$tauriCli = Join-Path $projectRoot 'node_modules\@tauri-apps\cli\tauri.js'
if (-not (Test-Path -LiteralPath $tauriCli -PathType Leaf)) {
    throw 'Tauri CLI is missing. Run npm ci in the project directory first.'
}

. (Join-Path $PSScriptRoot 'dev-desktop-processes.ps1')
if ($args -notcontains '--help' -and $args -notcontains '-h' -and
    $args -notcontains '--version' -and $args -notcontains '-V') {
    if (@(Get-ProjectDevProcesses -ProjectRoot $projectRoot).Count -gt 0) {
        throw 'This project already has a development instance or server. Close it with the stop shortcut first.'
    }
}

$devEnvironment = @{
    TEMP = Join-Path $projectRoot 'tmp\dev-temp'
    TMP = Join-Path $projectRoot 'tmp\dev-temp'
    WEBVIEW2_USER_DATA_FOLDER = Join-Path $projectRoot 'tmp\desktop-dev-webview'
    CARGO_TARGET_DIR = Get-ProjectDevTargetDirectory -ProjectRoot $projectRoot
}
$previousEnvironment = @{}
foreach ($name in $devEnvironment.Keys) {
    $previousEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

$devExitCode = 1
Push-Location -LiteralPath $projectRoot
try {
    # Reuse the working development profile; never clear WebView2 state on startup.
    foreach ($directory in ($devEnvironment.Values | Select-Object -Unique)) {
        New-Item -ItemType Directory -Path $directory -Force | Out-Null
    }
    . (Join-Path $PSScriptRoot 'dev-desktop-integrity.ps1')
    Assert-DesktopDevIntegrity -TargetDirectory $devEnvironment.CARGO_TARGET_DIR
    foreach ($name in $devEnvironment.Keys) {
        [Environment]::SetEnvironmentVariable($name, $devEnvironment[$name], 'Process')
    }

    Write-Host "Development temp: $($devEnvironment.TEMP)"
    Write-Host "Development WebView2 data: $($devEnvironment.WEBVIEW2_USER_DATA_FOLDER)"
    Write-Host "Development build: $($devEnvironment.CARGO_TARGET_DIR)"
    & node $tauriCli dev @args
    $devExitCode = $LASTEXITCODE
} finally {
    foreach ($name in $previousEnvironment.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previousEnvironment[$name], 'Process')
    }
    Pop-Location
}
exit $devExitCode
