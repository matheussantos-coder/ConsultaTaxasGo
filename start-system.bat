@echo off
setlocal EnableExtensions

cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\local-startup.ps1" %*
exit /b %errorlevel%
