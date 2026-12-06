function Get-ProjectDevTargetDirectory {
    param([Parameter(Mandatory = $true)][string]$ProjectRoot)

    $normalizedRoot = [IO.Path]::GetFullPath($ProjectRoot).TrimEnd('\').ToLowerInvariant()
    $hashAlgorithm = [Security.Cryptography.SHA256]::Create()
    try {
        $projectKey = ([BitConverter]::ToString($hashAlgorithm.ComputeHash([Text.Encoding]::UTF8.GetBytes($normalizedRoot)))).Replace('-', '').Substring(0, 12).ToLowerInvariant()
    } finally { $hashAlgorithm.Dispose() }
    $buildRoot = $env:AIDY_DEV_BUILD_ROOT
    if (-not $buildRoot) {
        $buildRoot = Join-Path (Split-Path -Parent $normalizedRoot) '.aidy-desktop-dev'
    }
    Join-Path ([IO.Path]::GetFullPath($buildRoot)) "$projectKey\target"
}

function Get-ProjectDevProcesses {
    param([Parameter(Mandatory = $true)][string]$ProjectRoot)

    $targetDirectory = Get-ProjectDevTargetDirectory -ProjectRoot $ProjectRoot
    # Include the old location so an earlier development instance is also protected.
    $desktopExecutables = @(
        (Join-Path $ProjectRoot 'src-tauri\target\debug\ai-director.exe'),
        (Join-Path $ProjectRoot 'src-tauri\target\release\ai-director.exe'),
        (Join-Path $targetDirectory 'debug\ai-director.exe'),
        (Join-Path $targetDirectory 'release\ai-director.exe')
    )
    $tauriCli = Join-Path $ProjectRoot 'node_modules\@tauri-apps\cli\tauri.js'
    $modulesPath = Join-Path $ProjectRoot 'node_modules\'
    $processes = @(Get-CimInstance Win32_Process)
    $projectEsbuildPids = @(
        $processes |
            Where-Object {
                $_.Name -eq 'esbuild.exe' -and
                ([string]$_.CommandLine).Replace('/', '\').IndexOf($modulesPath, [StringComparison]::OrdinalIgnoreCase) -ge 0
            } |
            ForEach-Object { [int]$_.ProcessId }
    )
    $processes | Where-Object {
        $command = ([string]$_.CommandLine).Replace('/', '\')
        $processId = [int]$_.ProcessId
        ($_.Name -eq 'ai-director.exe' -and $desktopExecutables -contains $_.ExecutablePath) -or
        ($_.Name -eq 'node.exe' -and (
            ($command.IndexOf($tauriCli, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and $command -match '\sdev(?:\s|$)') -or
            ($command.IndexOf($modulesPath, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and $command -match '\\vite\\bin\\vite\.js(?:"|\s|$)') -or
            # npm may launch Vite with a relative node_modules path. Its
            # project-specific esbuild child gives us a safe ownership check.
            ($command -match '(?:^|[\s"\\/])node_modules[\\/]((?:\.bin[\\/]\.\.[\\/])?vite)[\\/]bin[\\/]vite\.js(?:"|\s|$)' -and
                @($processes | Where-Object {
                    $_.ParentProcessId -eq $processId -and
                    $projectEsbuildPids -contains [int]$_.ProcessId
                }).Count -gt 0)
        ))
    }
}
