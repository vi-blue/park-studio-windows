@echo off
setlocal
chcp 936 >nul
cd /d "%~dp0"
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
set "PYTHONPATH=%~dp0src"

schtasks /Delete /TN "ParkStudioServer" /F
if errorlevel 1 (
  echo 未找到开机自启任务，说明本来就没设置，无需处理。
) else (
  echo 已取消开机自启。
)
if exist "%LOCALAPPDATA%\ParkStudio\park-studio-server.bat" del "%LOCALAPPDATA%\ParkStudio\park-studio-server.bat"
pause
