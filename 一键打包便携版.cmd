@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo =========================================
echo   HakimiPet 便携版一键打包工具
echo =========================================
echo   1. 独立免安装版 (内置 .NET 运行时，推荐，直接解压即用)
echo   2. 轻量依赖版   (需目标电脑已安装 .NET 11 Desktop Runtime)
echo.
set /p RT_CHOICE=请选择运行时模式 [1/2, 默认 1]: 
set "RT_FLAG="
if "%RT_CHOICE%"=="2" set "RT_FLAG=--no-self-contained"
echo.
echo 正在打包 2x 超分完整免安装便携版 %RT_FLAG% ...
node tools\package-release.mjs %RT_FLAG%
echo.
pause
exit /b %errorlevel%
