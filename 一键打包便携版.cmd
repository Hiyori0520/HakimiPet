@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo =========================================
echo   HakimiPet 便携版与更新包一键打包工具
echo =========================================
echo   1. 标准发布（完整免安装版 + 轻量应用内更新包，推荐）
echo   2. 仅轻量更新包（~80 MB，仅改代码/界面时快速出包）
echo   3. 轻量依赖版（需目标电脑已安装 .NET 11 Desktop Runtime）
echo.
set /p RT_CHOICE=请选择打包模式 [1/2/3, 默认 1]: 
set "PKG_FLAGS="
if "%RT_CHOICE%"=="2" set "PKG_FLAGS=--update-only"
if "%RT_CHOICE%"=="3" set "PKG_FLAGS=--no-self-contained"
echo.
echo 正在打包 HakimiPet %PKG_FLAGS% ...
node tools\package-release.mjs %PKG_FLAGS%
echo.
pause
exit /b %errorlevel%
