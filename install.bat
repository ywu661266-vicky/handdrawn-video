@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion
cd /d "%~dp0"

echo 正在准备运行环境（自动探测 WorkBuddy 自带的 Node / ffmpeg / Python / 浏览器）...
echo.
node tools/setup.mjs
echo.
if errorlevel 1 (
  echo [提示] 有工具没准备好，请看上面的说明。装好后再双击一次本文件即可。
) else (
  echo [OK] 运行环境已就绪。打开 WorkBuddy，把 prompts\提示词.txt 的内容贴过去，或直接说一句话就能生成视频。
)
echo.
pause
