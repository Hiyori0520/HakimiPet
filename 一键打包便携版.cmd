@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo =========================================
echo   HakimiPet 便携版与清晰度资源包打包工具
echo =========================================
echo   1. 原画无损便携版 (native, 推荐直接分享)
echo   2. 轻量精简便携版 (compact, 小体积)
echo   3. 2x 超分高清便携版 (hd, 大屏旗舰)
echo   4. 纯本体轻装版 (lite, 不含雪碧图，朋友运行 HakimiPetAssetSetup.exe 自选下载清晰度)
echo   5. 仅生成清晰度资源包 ZIP (compact/native/hd，供上传直链或网盘，并自动写入 sha256)
echo   6. 程序增量更新包 (update, ~70MB 含运行时，不含高清图集，供老用户应用内一键升级)
echo.
set /p CHOICE=请选择操作 [1/2/3/4/5/6, 默认 1]: 

if "%CHOICE%"=="5" goto ASSET_PACKS
if "%CHOICE%"=="6" goto UPDATE_PACK

set "TIER=native"
if "%CHOICE%"=="2" set "TIER=compact"
if "%CHOICE%"=="3" set "TIER=hd"
if "%CHOICE%"=="4" set "TIER=lite"
echo.
echo   1. 独立免安装版 (内置 .NET 运行时，发给朋友推荐，首次打包需联网下载运行时)
echo   2. 轻量依赖版   (体积更小，但对方电脑需已安装 .NET 11 Desktop Runtime)
echo.
set /p RT_CHOICE=请选择运行时模式 [1/2, 默认 1]: 
set "RT_FLAG="
if "%RT_CHOICE%"=="2" set "RT_FLAG=--no-self-contained"
echo.
echo 正在打包 %TIER% 便携版 %RT_FLAG% ...
node tools\package-release.mjs --tier %TIER% %RT_FLAG%
echo.
pause
exit /b %errorlevel%

:ASSET_PACKS
echo.
echo 请选择要生成的独立清晰度资源包：
echo   1. 全部三档 (compact + native + hd)
echo   2. 仅 compact (轻量精简)
echo   3. 仅 native  (原画无损)
echo   4. 仅 hd      (2x 超分高清)
echo.
set /p PACK_CHOICE=请选择 [1/2/3/4, 默认 1]: 
set "PACKS=compact,native,hd"
if "%PACK_CHOICE%"=="2" set "PACKS=compact"
if "%PACK_CHOICE%"=="3" set "PACKS=native"
if "%PACK_CHOICE%"=="4" set "PACKS=hd"
echo.
echo 正在生成清晰度资源包 (%PACKS%) 并回填 asset-sources.json ...
node tools\package-release.mjs --asset-packs %PACKS%
echo.
pause
exit /b %errorlevel%

:UPDATE_PACK
echo.
echo 正在打包程序增量更新包 (update, ~70MB 含运行时，不含高清图集) ...
node tools\package-release.mjs --tier update
echo.
pause
