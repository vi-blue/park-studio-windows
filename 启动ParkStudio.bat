@echo off
setlocal
chcp 936 >nul
cd /d "%~dp0"
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
set "PYTHONPATH=%~dp0src"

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
  echo        装完后重新双击本文件。
  pause
  exit /b 1
)
%PY% -c "import sys; raise SystemExit(0 if sys.version_info>=(3,11) else 1)"
if errorlevel 1 (
  echo [错误] Python 版本低于 3.11，请升级：https://www.python.org/downloads/
  echo        升级时勾选 Add python.exe to PATH，装完重新双击本文件。
  pause
  exit /b 1
)
if not exist ".venv\Scripts\python.exe" (
  echo 首次启动：正在创建运行环境 .venv ...
  %PY% -m venv .venv
  if errorlevel 1 (
    echo [错误] 创建 .venv 失败。常见原因：Python 安装不完整或文件夹无写入权限。
    echo        请把本文件夹移到 D 盘根目录等可写位置，再重新双击；仍失败把上方报错截图保存。
    pause
    exit /b 1
  )
)
set "VPY=%CD%\.venv\Scripts\python.exe"
"%VPY%" -c "import fastapi, uvicorn, yaml, httpx, websockets" >nul 2>nul
if errorlevel 1 (
  echo 首次启动：正在安装依赖，需要联网，约 1-3 分钟...
  "%VPY%" -m pip install --upgrade pip
  "%VPY%" -m pip install "fastapi>=0.110" "uvicorn>=0.29" "pyyaml>=6.0" "httpx>=0.27" "websockets>=12.0"
  if errorlevel 1 (
    echo [提醒] 官方源安装失败，正在换国内镜像重试...
    "%VPY%" -m pip install -i https://pypi.tuna.tsinghua.edu.cn/simple "fastapi>=0.110" "uvicorn>=0.29" "pyyaml>=6.0" "httpx>=0.27" "websockets>=12.0"
  )
  if errorlevel 1 (
    echo [错误] 依赖安装失败，多半是网络问题。
    echo        下一步：换个网络或开代理后重新双击本文件，会自动续装；不要删 .venv 文件夹。
    pause
    exit /b 1
  )
)
netstat -ano | findstr /C:":8792" | findstr /C:"LISTENING" >nul 2>nul
if not errorlevel 1 (
  powershell -NoProfile -Command "try { $r = Invoke-RestMethod -Uri 'http://127.0.0.1:8792/api/health' -TimeoutSec 2; if ($r.ok) { exit 0 } else { exit 1 } } catch { exit 1 }"
  if not errorlevel 1 (
    echo Park Studio 已经在运行，正在打开浏览器 http://127.0.0.1:8792
    start "" "http://127.0.0.1:8792"
    pause
    exit /b 0
  )
  echo [错误] 端口 8792 已被其他程序占用，Park Studio 无法启动。
  echo        下一步：先关掉之前开着的 Park Studio 黑窗口再重试；
  echo        还不行就打开 PowerShell 运行 netstat -ano ^| findstr :8792 查占用进程，关掉它再启动。
  pause
  exit /b 1
)
where ffmpeg >nul 2>nul
if errorlevel 1 (
  echo [提醒] 没检测到 ffmpeg：选题、写稿、发布能用，剪辑和封面功能需要它。
  echo        安装方法：打开 PowerShell 运行 winget install Gyan.FFmpeg，装完重开本窗口。
  echo.
)
start "" /min powershell -NoProfile -Command "Start-Sleep -Seconds 3; Start-Process 'http://127.0.0.1:8792'"
"%VPY%" -m park_studio.server serve --host 127.0.0.1 --port 8792
echo.
echo Park Studio 已停止。如果上面有报错，请截图保存后排查，窗口不会自动关闭。
pause
