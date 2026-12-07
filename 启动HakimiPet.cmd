@echo off
cd /d "%~dp0"
set "EXE=src-host\bin\Release\net11.0-windows10.0.19041.0\HakimiPet.exe"
if exist "%EXE%" (
  start "" "%EXE%"
  exit /b 0
)
echo HakimiPet.exe not found. Please build first.
pause
