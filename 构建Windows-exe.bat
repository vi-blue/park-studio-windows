@echo off
chcp 936 >nul
cd /d "%~dp0"
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
set PYTHONPATH=%~dp0src

title 构建 ParkStudio.exe（PyInstaller）
echo 用 PyInstaller 在本机 Windows 上打包 .exe（约 3-8 分钟）...
set PY=
where py >nul 2>nul && set PY=py -3
if not defined PY where python >nul 2>nul && set PY=python
if not defined PY ( echo [错误] 没找到 Python 3.11+ & pause & exit /b 1 )
if not exist ".venv\Scripts\python.exe" %PY% -m venv .venv
.venv\Scripts\python.exe -m pip install --upgrade pip
.venv\Scripts\python.exe -m pip install . "pyinstaller>=6.0"
if errorlevel 1 ( echo [错误] 依赖安装失败 & pause & exit /b 1 )
.venv\Scripts\python.exe -m PyInstaller packaging\windows\ParkStudio.spec --noconfirm
if errorlevel 1 ( echo [错误] 打包失败，把上面的报错截图发给 Muse & pause & exit /b 1 )
echo.
echo 打包完成：dist\ParkStudio\ParkStudio.exe
echo 整个 dist\ParkStudio 文件夹可以拷到其他 Windows 电脑双击使用（无需装 Python）。
pause
