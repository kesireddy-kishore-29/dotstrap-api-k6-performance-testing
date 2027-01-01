@echo off
rem One-click runner. Examples:  perf.bat   |   perf.bat -Profile smoke   |   perf.bat -Module m2 -Profile load
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0perf.ps1" %*
pause
