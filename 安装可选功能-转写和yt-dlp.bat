@echo off
setlocal
chcp 936 >nul
cd /d "%~dp0"
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
set "PYTHONPATH=%~dp0src"

title 安装可选功能
if not exist ".venv\Scripts\python.exe" (
  echo 请先双击 启动ParkStudio.bat 完成首次安装，再运行本文件。
  pause
  exit /b 1
)
set "VPY=%CD%\.venv\Scripts\python.exe"
echo 正在安装 faster-whisper 本地语音转写，体积较大，和 yt-dlp 链接抓字幕...
"%VPY%" -m pip install "faster-whisper>=1.0" "yt-dlp>=2024.0"
if errorlevel 1 (
  echo [提醒] 官方源安装失败，正在换国内镜像重试...
  "%VPY%" -m pip install -i https://pypi.tuna.tsinghua.edu.cn/simple "faster-whisper>=1.0" "yt-dlp>=2024.0"
)
if errorlevel 1 (
  echo [错误] 安装失败。下一步：检查网络或开代理后重新双击本文件；不装也不影响选题、写稿、发布。
  pause
  exit /b 1
)
echo 安装完成。转写模型首次使用时会自动下载，small 模型约数百 MB，请保持联网并耐心等待。
pause
