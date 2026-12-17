# Park Studio — Windows 版

一个人跑通 12 个平台的本地 AI 内容生产线：选题、写稿、剪辑、发布、运营、复盘全在本机完成，数据不上传。

> 本仓库是 [zinan92/park-studio](https://github.com/zinan92/park-studio)（原作者 Park，MIT 许可证）的 **Windows 移植版**。原版以 macOS 为主（Swift 桌面壳、launchd、mlx-whisper、macOS Vision），本移植版把代码层改成跨平台，并用开源 dev 工具链 [PyInstaller](https://github.com/pyinstaller/pyinstaller) + GitHub Actions（windows-latest）构建 Windows `.exe`。原作者与许可见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)，移植改动记录见 [PORTING.md](PORTING.md)，原版 README 存档为 [README-original-macos.md](README-original-macos.md)。

## Windows 快速开始（现在就能用）

1. 解压/克隆本仓库到固定文件夹（如 `D:\ParkStudio`）。
2. 双击 **`启动ParkStudio.bat`**：首次自动建 `.venv`、装依赖，启动后浏览器打开 http://127.0.0.1:8792 。
3. 需要预装：Python 3.11+（勾选 Add to PATH）；发布用 Chrome 或 Edge；剪辑/封面用 ffmpeg（`winget install Gyan.FFmpeg`）。

详细说明（12 平台登录、数据目录、开机自启、常见报错）见 [README-Windows.md](README-Windows.md)。

## 打包 .exe

PyInstaller 不能跨平台编译，Windows `.exe` 必须在 Windows 上构建，两条路任选：

- **本机**：双击 `构建Windows-exe.bat` → `dist\ParkStudio\ParkStudio.exe`，整个文件夹可拷到其他 Windows 电脑双击使用。
- **GitHub Actions**：在 Actions 页运行 `build-windows` workflow（`.github/workflows/build-windows.yml`，windows-latest + PyInstaller，含健康检查冒烟），下载 artifact `ParkStudio-windows.zip`；打 `v*` tag 时自动发 Release。

## 与原版的差异 / 功能降级

| 原 Mac 功能 | Windows 版 |
|---|---|
| Swift 桌面 App | .bat 启动 / PyInstaller .exe |
| launchd 开机自启 | 任务计划程序（schtasks，`安装开机自启.bat`） |
| mlx-whisper（Apple 芯片） | faster-whisper（可选，`安装可选功能-转写和yt-dlp.bat`） |
| macOS Vision 人脸选帧 | 降级为采样选帧，封面照常生成 |
| Swift 中文分词断行 | 纯 Python 断行回退 |
| Editroom 多轨精剪 | 内置 ffmpeg 剪辑 |
| macOS 通知 | Windows Toast + 首页收件箱 |
| 数据目录 `~/.park-studio` | `%LOCALAPPDATA%\ParkStudio`，工程目录 `Videos\ParkStudio` |

核心功能（中控、选题、写稿、粗剪、12 平台 CDP 自动填表发布、运营复盘、MCP）与原版一致。12 平台：抖音、小红书、B站、视频号、YouTube、X、公众号、TikTok、Instagram、Threads、LinkedIn、Meta，专用 Chrome/Edge 隔离资料目录扫码登录，发布前人工确认。

## 开发

```bash
pip install -e . pytest
python -m pytest tests -q
park-studio doctor   # 环境自检
park-studio serve    # http://127.0.0.1:8792
```

跨平台兼容层在 `src/park_studio/wincompat.py`（浏览器/ffmpeg 发现、PATH、编码、打开文件夹、进程分离）。

## 许可证

MIT。原项目 © 2026 Park (zinan92)，Windows 移植改动同为 MIT 发布。打包工具 PyInstaller 为 GPL-2.0-or-later（带 bootloader 例外条款，允许分发打包产物）；GitHub Actions 为 GitHub 托管服务。备选打包工具 Briefcase（beeware/briefcase，BSD-3-Clause）可产 MSI，本仓库未采用，避免双线维护。
