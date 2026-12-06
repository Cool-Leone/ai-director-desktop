param(
    [string]$GradioRoot = 'D:\AI\AIVision\MIniMax_H3'
)

$ErrorActionPreference = 'Stop'
$gradioRoot = (Resolve-Path -LiteralPath $GradioRoot).Path
$appPath = Join-Path $gradioRoot 'app.py'
$bridgePath = Join-Path $gradioRoot 'aidirector_results.py'
$source = [IO.File]::ReadAllText($appPath)
if (-not $source.Contains('results_bridge')) {
    if (-not $source.Contains('from ui_customizations import custom_ui') -or -not $source.Contains('with custom_ui():') -or -not $source.Contains('run_ui(results_queue)')) { throw 'Unexpected MiniMax-H3 app.py layout' }
    $backupPath = Join-Path $gradioRoot ('app.py.before-aidirector-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.bak')
    Copy-Item -LiteralPath $appPath -Destination $backupPath
    $source = $source.Replace('from ui_customizations import custom_ui', "from ui_customizations import custom_ui`nfrom aidirector_results import results_bridge")
    $source = $source.Replace('with custom_ui():', 'with custom_ui(), results_bridge(results_queue, manager) as recorded_queue:')
    $source = $source.Replace('run_ui(results_queue)', 'run_ui(recorded_queue)')
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'aidirector_results.py') -Destination $bridgePath
    [IO.File]::WriteAllText($appPath, $source, [Text.UTF8Encoding]::new($false))
    Write-Output "Installed result bridge; original app.py saved at $backupPath"
} else {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'aidirector_results.py') -Destination $bridgePath
    Write-Output 'Updated result bridge'
}
