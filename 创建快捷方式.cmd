@echo off
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\create-shortcut.ps1" %*
if errorlevel 1 (
  pause
  exit /b 1
)
echo Done! You can now double-click HakimiPet.lnk directly (no console window).
timeout /t 2 >nul
