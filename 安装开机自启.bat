@echo off
setlocal
chcp 936 >nul
cd /d "%~dp0"
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
set "PYTHONPATH=%~dp0src"

title Park Studio 开机自启
if not exist ".venv\Scripts\pythonw.exe" (
  echo 请先双击 启动ParkStudio.bat 完成首次安装，再运行本文件。
  pause
  exit /b 1
)
set "APPDIR=%LOCALAPPDATA%\ParkStudio"
if not exist "%APPDIR%" mkdir "%APPDIR%"
set "WRAPPER=%APPDIR%\park-studio-server.bat"
> "%WRAPPER%" echo @echo off
>> "%WRAPPER%" echo set PYTHONUTF8=1
>> "%WRAPPER%" echo set PYTHONIOENCODING=utf-8
>> "%WRAPPER%" echo set "PYTHONPATH=%~dp0src"
>> "%WRAPPER%" echo cd /d "%~dp0"
>> "%WRAPPER%" echo "%~dp0.venv\Scripts\pythonw.exe" -m park_studio.server serve --host 127.0.0.1 --port 8792
schtasks /Create /TN "ParkStudioServer" /TR "\"%WRAPPER%\"" /SC ONLOGON /F
if errorlevel 1 (
  echo [错误] 注册开机自启失败。下一步：右键本文件选择以管理员身份运行再试；
  echo        仍失败可先不用自启，每次手动双击 启动ParkStudio.bat 即可。
  pause
  exit /b 1
)
echo 已设置：每次登录 Windows 自动启动 Park Studio，无窗口。
echo 使用时浏览器打开 http://127.0.0.1:8792
echo 注意：如果以后移动了本文件夹，请重新双击本文件更新自启路径。
echo 取消自启：双击 卸载开机自启.bat
pause
