@echo off
chcp 936 >nul
cd /d "%~dp0"
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
set PYTHONPATH=%~dp0src

schtasks /Delete /TN "ParkStudioServer" /F
echo 已取消开机自启（如果提示找不到任务，说明本来就没设置）。
pause
