$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'dev-desktop-processes.ps1')

$roots = @(Get-ProjectDevProcesses -ProjectRoot $projectRoot)
if ($roots.Count -eq 0) {
    Write-Host 'No development instance is running for this project.'
    exit 0
}

# Capture descendants before closing the application or its watcher.
$snapshot = @(Get-CimInstance Win32_Process)
$targets = @{}
foreach ($root in $roots) { $targets[[int]$root.ProcessId] = $root }
do {
    $added = $false
    foreach ($candidate in $snapshot) {
        $parent = $targets[[int]$candidate.ParentProcessId]
        if ($parent -and -not $targets.ContainsKey([int]$candidate.ProcessId) -and
            $candidate.CreationDate -ge $parent.CreationDate) {
            $targets[[int]$candidate.ProcessId] = $candidate
            $added = $true
        }
    }
} while ($added)

foreach ($desktop in ($roots | Where-Object Name -eq 'ai-director.exe')) {
    $process = Get-Process -Id $desktop.ProcessId -ErrorAction SilentlyContinue
    if ($process) {
        if ($process.CloseMainWindow()) { $null = $process.WaitForExit(15000) }
    }
}

# A failed save deliberately keeps the window open. Never kill that window or
# its CLI parent, because terminating the watcher would also discard the draft.
foreach ($desktop in ($roots | Where-Object Name -eq 'ai-director.exe')) {
    $remaining = Get-CimInstance Win32_Process -Filter "ProcessId = $($desktop.ProcessId)"
    if ($remaining -and $remaining.CreationDate -eq $desktop.CreationDate) {
        throw 'The desktop window is still open, possibly because saving failed. Save or close it manually, then retry. No development processes were terminated.'
    }
}

# Stop the CLI first to prevent its watcher restarting the desktop application.
# Compare creation times so a recycled PID can never select an unrelated process.
foreach ($target in (@($roots | Where-Object Name -eq 'node.exe') + @($targets.Values))) {
    $current = Get-CimInstance Win32_Process -Filter "ProcessId = $($target.ProcessId)"
    if ($current -and $current.CreationDate -eq $target.CreationDate) {
        $stoppingProcess = Get-Process -Id $current.ProcessId -ErrorAction SilentlyContinue
        Stop-Process -Id $current.ProcessId -Force -ErrorAction SilentlyContinue
        if ($stoppingProcess) { $null = $stoppingProcess.WaitForExit(3000) }
    }
}

# CIM can briefly retain a process after termination has completed.
$stopDeadline = [DateTime]::UtcNow.AddSeconds(5)
while (@(Get-ProjectDevProcesses -ProjectRoot $projectRoot).Count -gt 0 -and [DateTime]::UtcNow -lt $stopDeadline) {
    Start-Sleep -Milliseconds 200
}
if (@(Get-ProjectDevProcesses -ProjectRoot $projectRoot).Count -gt 0) {
    throw 'A development process is still running. Close its development terminal and retry.'
}
Write-Host 'Development desktop and services stopped for this project.'
