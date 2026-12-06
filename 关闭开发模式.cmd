@echo off
setlocal
title AI Director - Stop Development
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\stop-dev-desktop.ps1"
set "devExitCode=%errorlevel%"
if not "%devExitCode%"=="0" pause
exit /b %devExitCode%
