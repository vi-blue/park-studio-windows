@echo off
setlocal
chcp 936 >nul
cd /d "%~dp0"
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
set "PYTHONPATH=%~dp0src"

title Park Studio 环境自检
set PY=
where py >nul 2>nul && set PY=py -3
if not defined PY where python >nul 2>nul && set PY=python
if not defined PY (
  echo [错误] 没找到 Python 3.11+。请先双击 启动ParkStudio.bat 按提示安装。
  pause
  exit /b 1
)
%PY% -c "import sys; raise SystemExit(0 if sys.version_info>=(3,11) else 1)"
if errorlevel 1 (
  echo [错误] Python 版本低于 3.11，请升级：https://www.python.org/downloads/
  pause
  exit /b 1
)
if exist ".venv\Scripts\python.exe" set "PY=%CD%\.venv\Scripts\python.exe"
"%PY%" -m park_studio.server doctor
set RC=%errorlevel%
echo.
if not "%RC%"=="0" echo 自检有 FAIL 项，请按上面每行末尾的指引修复，再重新双击本文件。
pause
exit /b %RC%
