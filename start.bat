@echo off
chcp 65001 >nul
rem 双击即可启动：数据服务 + 右上角置顶悬浮窗
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1"
if %errorlevel% neq 0 (
  echo.
  echo 启动遇到问题，请阅读上方提示。
  pause
)
