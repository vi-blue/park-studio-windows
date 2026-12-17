@echo off
chcp 936 >nul
cd /d "%~dp0"
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
set PYTHONPATH=%~dp0src

title 安装可选功能
if not exist ".venv\Scripts\python.exe" (
  echo 请先双击 启动ParkStudio.bat 完成首次安装，再运行本文件。
  pause
  exit /b 1
)
echo 正在安装 faster-whisper（本地语音转写，体积较大）和 yt-dlp（链接抓字幕）...
.venv\Scripts\python.exe -m pip install "faster-whisper>=1.0" "yt-dlp>=2024.0"
if errorlevel 1 ( echo [错误] 安装失败，检查网络后重试 & pause & exit /b 1 )
echo 安装完成。转写模型首次使用时会自动下载。
pause
