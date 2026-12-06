$ErrorActionPreference = 'Stop'
$fixtureProjectRoot = Split-Path -Parent $PSScriptRoot
$fixtureDesktopPath = Join-Path $fixtureProjectRoot 'src-tauri\target\debug\ai-director.exe'
$fixtureDesktop = [PSCustomObject]@{ ProcessId = 900001; ParentProcessId = 900000; Name = 'ai-director.exe'; ExecutablePath = $fixtureDesktopPath; CommandLine = $fixtureDesktopPath; CreationDate = [datetime]'2026-11-17T10:00:00' }
$fixtureCli = [PSCustomObject]@{ ProcessId = 900000; ParentProcessId = 1; Name = 'node.exe'; ExecutablePath = 'node.exe'; CommandLine = ('node "' + (Join-Path $fixtureProjectRoot 'node_modules\@tauri-apps\cli\tauri.js') + '" dev'); CreationDate = [datetime]'2026-11-17T09:59:59' }
$global:aidyStopTestAlive = @($fixtureDesktop, $fixtureCli)
$global:aidyStopTestStopped = @()
$global:aidyStopTestCanClose = $false

function Get-CimInstance {
    param($ClassName, [string]$Filter)
    if ($Filter -match 'ProcessId\s*=\s*(\d+)') { return @($global:aidyStopTestAlive | Where-Object ProcessId -eq ([int]$Matches[1])) }
    $global:aidyStopTestAlive
}
function Get-Process {
    param($Id, $ErrorAction)
    $fakeProcess = [PSCustomObject]@{ Id = $Id }
    $fakeProcess | Add-Member ScriptMethod CloseMainWindow {
        if ($global:aidyStopTestCanClose) { $global:aidyStopTestAlive = @($global:aidyStopTestAlive | Where-Object ProcessId -ne $this.Id) }
        $global:aidyStopTestCanClose
    }
    $fakeProcess | Add-Member ScriptMethod WaitForExit { param($Milliseconds) $true }
    $fakeProcess
}
function Stop-Process {
    param($Id, [switch]$Force, $ErrorAction)
    $global:aidyStopTestStopped += $Id
    $global:aidyStopTestAlive = @($global:aidyStopTestAlive | Where-Object ProcessId -ne $Id)
}

$failure = $null
try { & (Join-Path $fixtureProjectRoot 'scripts\stop-dev-desktop.ps1') } catch { $failure = $_ }
if (-not $failure -or $failure.ToString() -notmatch 'No development processes were terminated') { throw 'Expected an explicit refusal when the desktop cannot close.' }
if ($global:aidyStopTestStopped.Count -ne 0 -or $global:aidyStopTestAlive.Count -ne 2) { throw 'Unsaved desktop or its watcher was terminated.' }
Write-Host 'PASS: desktop refusing close preserves the desktop and its watcher.'

$global:aidyStopTestCanClose = $true
& (Join-Path $fixtureProjectRoot 'scripts\stop-dev-desktop.ps1')
if ($global:aidyStopTestStopped -notcontains $fixtureCli.ProcessId -or $global:aidyStopTestAlive.Count -ne 0) { throw 'Expected services to stop after the desktop closed normally.' }
Write-Host 'PASS: services stop only after the desktop has closed.'
