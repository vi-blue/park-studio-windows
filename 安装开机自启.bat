@echo off
chcp 936 >nul
cd /d "%~dp0"
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
set PYTHONPATH=%~dp0src

title Park Studio 开机自启
if not exist ".venv\Scripts\pythonw.exe" (
  echo 请先双击 启动ParkStudio.bat 完成首次安装，再运行本文件。
  pause
  exit /b 1
)
schtasks /Create /TN "ParkStudioServer" /TR "cmd /c set PYTHONPATH=%~dp0src&& set PYTHONUTF8=1&& \"%~dp0.venv\Scripts\pythonw.exe\" -m park_studio.server serve --host 127.0.0.1 --port 8792" /SC ONLOGON /F
if errorlevel 1 ( echo [错误] 注册失败，请右键以管理员身份运行本文件再试 & pause & exit /b 1 )
echo 已设置：每次登录 Windows 自动启动 Park Studio（无窗口）。
echo 使用时浏览器打开 http://127.0.0.1:8792
echo 取消自启：双击 卸载开机自启.bat
pause
