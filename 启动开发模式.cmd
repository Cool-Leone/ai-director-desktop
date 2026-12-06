@echo off
setlocal
title AI Director - Development
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\dev-desktop.ps1" %*
set "devExitCode=%errorlevel%"
if not "%devExitCode%"=="0" pause
exit /b %devExitCode%
