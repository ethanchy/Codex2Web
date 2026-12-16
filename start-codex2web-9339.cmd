@echo off
title Codex2Web
powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0scripts\start.ps1" -Port 4237 -DebugPort 9339
exit /b %errorlevel%
