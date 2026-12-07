@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo =========================================
echo   HakimiPet 便携版与增量更新包打包工具
echo =========================================
echo   1. 2x 超分完整免安装便携版 (hd, ~1.34 GB，新用户首次下载解压即用)
echo   2. 程序增量更新包 (update, ~84 MB，老用户应用内一键热更新)
echo.
set /p CHOICE=请选择操作 [1/2, 默认 1]: 

if "%CHOICE%"=="2" goto UPDATE_PACK

echo.
echo   1. 独立免安装版 (内置 .NET 运行时，发给朋友推荐)
echo   2. 轻量依赖版   (体积更小，对方电脑需已安装 .NET 11 Desktop Runtime)
echo.
set /p RT_CHOICE=请选择运行时模式 [1/2, 默认 1]: 
set "RT_FLAG="
if "%RT_CHOICE%"=="2" set "RT_FLAG=--no-self-contained"
echo.
echo 正在打包 2x 超分完整免安装便携版 %RT_FLAG% ...
node tools\package-release.mjs --tier hd %RT_FLAG%
echo.
pause
exit /b %errorlevel%

:UPDATE_PACK
echo.
echo 正在打包程序增量更新包 (update, ~84 MB，含运行时不含 1.25 GB 高清图集) ...
node tools\package-release.mjs --tier update
echo.
pause
