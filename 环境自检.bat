@echo off
chcp 936 >nul
cd /d "%~dp0"
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
set PYTHONPATH=%~dp0src

title Park Studio 环境自检
set PY=
where py >nul 2>nul && set PY=py -3
if not defined PY where python >nul 2>nul && set PY=python
if not defined PY ( echo [错误] 没找到 Python 3.11+，请先双击 启动ParkStudio.bat 按提示安装 & pause & exit /b 1 )
if exist ".venv\Scripts\python.exe" set PY=.venv\Scripts\python.exe
%PY% -m park_studio.server doctor
echo.
pause
