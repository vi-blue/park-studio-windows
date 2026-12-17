@echo off
chcp 936 >nul
cd /d "%~dp0"
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
set PYTHONPATH=%~dp0src

title Park Studio
echo ============================================
echo  Park Studio Windows 版
echo  启动后浏览器打开 http://127.0.0.1:8792
echo  关闭此窗口即停止服务
echo ============================================
set PY=
where py >nul 2>nul && set PY=py -3
if not defined PY where python >nul 2>nul && set PY=python
if not defined PY (
  echo [错误] 没找到 Python。请先安装 Python 3.11 或更高版本：
  echo        https://www.python.org/downloads/  安装时勾选 Add python.exe to PATH
  pause
  exit /b 1
)
%PY% -c "import sys; raise SystemExit(0 if sys.version_info>=(3,11) else 1)"
if errorlevel 1 (
  echo [错误] Python 版本低于 3.11，请升级：https://www.python.org/downloads/
  pause
  exit /b 1
)
if not exist ".venv\Scripts\python.exe" (
  echo 首次启动：正在创建运行环境 .venv ...
  %PY% -m venv .venv
  if errorlevel 1 ( echo [错误] 创建 .venv 失败，请把上面的报错截图发给 Muse & pause & exit /b 1 )
)
set VPY=.venv\Scripts\python.exe
%VPY% -c "import fastapi, uvicorn, yaml, httpx, websockets" >nul 2>nul
if errorlevel 1 (
  echo 首次启动：正在安装依赖（需要联网，约 1-3 分钟）...
  %VPY% -m pip install --upgrade pip
  %VPY% -m pip install "fastapi>=0.110" "uvicorn>=0.29" "pyyaml>=6.0" "httpx>=0.27" "websockets>=12.0"
  if errorlevel 1 (
    echo [错误] 依赖安装失败，多半是网络问题。换个网络后重新双击本文件即可。
    pause
    exit /b 1
  )
)
where ffmpeg >nul 2>nul
if errorlevel 1 (
  echo [提醒] 没检测到 ffmpeg：选题/写稿/发布能用，剪辑和封面功能需要它。
  echo        安装方法：打开 PowerShell 运行 winget install Gyan.FFmpeg，装完重开本窗口。
  echo.
)
start "" /min powershell -NoProfile -Command "Start-Sleep -Seconds 3; Start-Process 'http://127.0.0.1:8792'"
%VPY% -m park_studio.server serve --host 127.0.0.1 --port 8792
echo.
echo Park Studio 已停止。如果上面有报错，截图发给 Muse。
pause
