@echo off
title Codex2Web
powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0scripts\start.ps1"
exit /b %errorlevel%
