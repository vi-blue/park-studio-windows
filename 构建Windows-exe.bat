@echo off
setlocal
chcp 936 >nul
cd /d "%~dp0"
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
set "PYTHONPATH=%~dp0src"

title 构建 ParkStudio.exe
echo 用 PyInstaller 在本机 Windows 上打包 .exe，约 3-8 分钟...
set PY=
where py >nul 2>nul && set PY=py -3
if not defined PY where python >nul 2>nul && set PY=python
if not defined PY (
  echo [错误] 没找到 Python。请先安装 Python 3.11+：https://www.python.org/downloads/
  echo        安装时勾选 Add python.exe to PATH，装完重新双击本文件。
  pause
  exit /b 1
)
%PY% -c "import sys; raise SystemExit(0 if sys.version_info>=(3,11) else 1)"
if errorlevel 1 (
  echo [错误] Python 版本低于 3.11，请升级后再打包：https://www.python.org/downloads/
  pause
  exit /b 1
)
if not exist ".venv\Scripts\python.exe" (
  %PY% -m venv .venv
  if errorlevel 1 (
    echo [错误] 创建 .venv 失败，请把本文件夹移到可写位置后重试。
    pause
    exit /b 1
  )
)
set "VPY=%CD%\.venv\Scripts\python.exe"
"%VPY%" -m pip install --upgrade pip
"%VPY%" -m pip install . "pyinstaller>=6.0"
if errorlevel 1 (
  echo [提醒] 官方源安装失败，正在换国内镜像重试...
  "%VPY%" -m pip install -i https://pypi.tuna.tsinghua.edu.cn/simple . "pyinstaller>=6.0"
)
if errorlevel 1 (
  echo [错误] 依赖安装失败。下一步：检查网络或开代理后重新双击本文件。
  pause
  exit /b 1
)
"%VPY%" -m PyInstaller packaging\windows\ParkStudio.spec --noconfirm
if errorlevel 1 (
  echo [错误] 打包失败。请把上方报错截图保存；常见原因是杀毒软件拦截，可临时加入信任后重试。
  pause
  exit /b 1
)
echo.
echo 打包完成：dist\ParkStudio\ParkStudio.exe
echo 整个 dist\ParkStudio 文件夹可以拷到其他 Windows 电脑双击使用，无需装 Python。
pause
