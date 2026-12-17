# Windows 移植记录（PORTING）

基线：zinan92/park-studio v0.6.1（MIT），核心 Python ≥3.11 + FastAPI/uvicorn，本地服务 127.0.0.1:8792。

## 代码层真转换（不是改名包装）

新增 `src/park_studio/wincompat.py` 跨平台兼容层，并改造以下模块：

- `config.py`：Windows 数据目录 `%LOCALAPPDATA%\ParkStudio`；工程/监听目录改 `Videos\ParkStudio`；默认转写引擎 Windows 用 faster-whisper；Chrome 资料目录默认落数据目录。
- `cdp.py`：浏览器发现覆盖 Windows Chrome / Edge / Brave / Chromium 常见安装路径 + PATH；子进程分离用 `CREATE_NEW_PROCESS_GROUP`；找不到浏览器给中文指引。
- `deps.py`：PATH 用 `os.pathsep` 拼接（原版写死 `:` 在 Windows 会把盘符切碎）；ffmpeg/Node 缺失提示与一键安装改 winget（Gyan.FFmpeg / OpenJS.NodeJS.LTS）；浏览器检测含 Edge。
- `ai.py` / `cutter.py` / `platform_cli.py`：CLI 工具查找统一走 wincompat（支持 .exe/.cmd/.bat 后缀与 Windows 常见目录：`C:\ffmpeg\bin`、WinGet Links、scoop shims、chocolatey）。
- `cutter.py`：转写引擎顺序 Windows 优先 faster-whisper、排除 mlx-whisper；字体回退微软雅黑；ffmpeg 缺失中文指引。
- `covers.py`：封面字体候选加 Windows 微软雅黑/黑体；Swift 人脸选帧与分词在 Windows 自动走纯 Python 回退（原版已有降级分支，确认可用）。
- `daemon.py`：新增任务计划程序开机自启（schtasks ONLOGON，pythonw 无窗口），`install_daemon()` 按系统分发；macOS launchd 保留。
- `proactive.py`：Windows Toast 通知（PowerShell，失败静默降级到收件箱）。
- `app.py`：打开文件夹支持 Windows 资源管理器（`os.startfile`）；开机自启接口走跨平台入口。
- `server.py`：启动时强制 UTF-8 标准输出，防 Windows GBK 控制台中文乱码/报错。
- 全仓子进程 `text=True` 统一加 `encoding="utf-8", errors="replace"`（9 个文件）。
- `pyproject.toml`：可选依赖 `transcribe`（Windows faster-whisper / macOS mlx-whisper 条件标记）、`ytdlp`、`build`（pyinstaller）。

## 打包工具链（GitHub 开源 dev 工具）

- **PyInstaller**（pyinstaller/pyinstaller，GPL-2.0-or-later + bootloader 例外）：`packaging/windows/ParkStudio.spec`（onedir、含 static/bundled_catalog 数据、排除 mlx）+ `packaging/windows/launcher.py`（双击启动并自动打开浏览器）。
- **GitHub Actions**：`.github/workflows/build-windows.yml`，windows-latest 构建 + 健康检查冒烟 + 上传 artifact，`v*` tag 发 Release。
- PyInstaller/Nuitka/Briefcase 均不能跨平台编译，`.exe` 必须在 Windows 或 windows-latest runner 上构建；本仓库同时提供现在就能用的 .bat 启动包。
- 备选：Briefcase（beeware/briefcase，BSD-3-Clause）可产 MSI，未采用，避免双线半成品。

## Windows 启动脚本（GBK 编码 + CRLF，中文不乱码，报错不闪退）

`启动ParkStudio.bat`（首次自动 venv+装依赖+开浏览器）、`环境自检.bat`、`安装可选功能-转写和yt-dlp.bat`、`安装开机自启.bat` / `卸载开机自启.bat`、`构建Windows-exe.bat`。

## 移除的原版内容（Windows 仓库瘦身）

营销站 `site/`、macOS Swift 桌面壳 `desktop/`、macOS shell 脚本 `scripts/`、`agent-install.md`。原版 README 存档为 `README-original-macos.md`。

## 验证记录

- Linux 本机：venv 安装成功；`pytest tests -q` 69 passed；服务冒烟 `/api/health` ok、首页 HTTP 200；`doctor` 正常输出中文体检。
- 静态校验：PyInstaller spec / launcher 语法解析、workflow YAML 解析、.bat GBK 解码与 CRLF、Windows 浏览器候选路径模拟。
- 未验证：真 Windows 机器上的 .bat 双击、.exe 构建与运行、12 平台真实登录发布（需在 Windows 上跑 `构建Windows-exe.bat` 或 GitHub Actions 后实测）。

## v0.6.1-windows.1 完善记录（2026-12-17）

按四阶段完善：.bat 加固（端口检查/引号/镜像回退/自启包装脚本）、launcher 防重复启动与健康等待、workflow 加测试与 Release 权限、faster-whisper 模型配置与下载提示、ffmpeg/CDP 中文指引、封面字体回退与 drawtext 转义、README/CHANGELOG 与 wincompat 单元测试。详见 CHANGELOG.md。

更正：上文「pytest 69 passed」为移植当时记录；2026-12-17 复测基线为 68 passed + 1 failed（旧测试读取已被移除的 macOS Swift 壳文件），阶段四已适配该测试并新增 wincompat 测试，最终数字以仓库最新 pytest 输出为准。
