# Park Studio Windows 版使用说明

Park Studio 是 MIT 开源的本地 AI 内容生产线（选题 / 写稿 / 剪辑 / 12 平台发布 / 运营 / 复盘），原版为 macOS 工具，本包是 Windows 移植版：核心代码跨平台改造 + Windows 启动脚本 + PyInstaller 打包配置。原作者 Park (zinan92)，许可证见 LICENSE，移植改动保留原版权声明。

## 第一步：双击启动（现在就能用）

1. 把 zip 解压到一个固定文件夹（比如 `D:\ParkStudio`），不要在压缩包里直接运行。
2. 双击 **`启动ParkStudio.bat`**。
   - 首次启动会自动创建 `.venv` 运行环境并安装依赖（需要联网，约 1–3 分钟）。
   - 启动后浏览器会自动打开 http://127.0.0.1:8792 。
   - 黑色窗口是服务本体，关掉窗口 = 停止服务；报错时窗口不会闪退，截图发给 Muse 即可。

## 需要预装什么

| 软件 | 必需？ | 说明 |
|---|---|---|
| Python 3.11+ | 必需 | python.org 下载，安装时勾选 **Add python.exe to PATH** |
| Chrome 或 Edge | 发布/采数必需 | 12 平台登录填表用专用浏览器窗口；Edge 是 Windows 自带，也能用 |
| ffmpeg | 剪辑/封面必需 | PowerShell 运行 `winget install Gyan.FFmpeg`，装完重开启动窗口 |
| AI 引擎 | 写稿/拆解必需其一 | 本机装 claude / codex / gemini 任一 CLI 并登录，或在系统页填 API Key |

不装 ffmpeg / AI 引擎也能先打开界面看中控、选题、发布台。

## 可选功能

- **本地语音转写 + 链接抓字幕**：双击 `安装可选功能-转写和yt-dlp.bat`（装 faster-whisper + yt-dlp，体积较大）。转写模型首次使用自动下载。没装时剪辑转写功能会明确提示，不影响其他功能。
- **环境自检**：双击 `环境自检.bat`，逐项显示 Python / 依赖 / ffmpeg / 浏览器 / AI 引擎是否就绪。
- **开机自启**：双击 `安装开机自启.bat`（任务计划程序，登录自动无窗口启动）；取消双击 `卸载开机自启.bat`。

## 12 平台怎么登录发布

在 Park Studio 界面里点对应平台的登录/打开按钮，会弹出一个专用 Chrome/Edge 窗口（独立资料目录，不碰你日常浏览器），在里面扫码登录抖音、小红书、B站、视频号、YouTube、X、公众号、TikTok、Instagram、Threads、LinkedIn、Meta。登录态保存在本机 `%LOCALAPPDATA%\ParkStudio\chrome-profile`，一次登录长期保活。发布走自动填表 + 你最后确认，账号密码不经过 Park Studio 服务器（它根本没有服务器，全部在本机运行）。

## 数据放哪

- 配置与数据库：`%LOCALAPPDATA%\ParkStudio\`（config.yaml、studio.db、chrome-profile）
- 视频工程默认：`%USERPROFILE%\Videos\ParkStudio\`，原片监听 `Videos\ParkStudio\Inbox`
- 卸载：删掉解压文件夹 + `%LOCALAPPDATA%\ParkStudio` 即可；装过开机自启先双击 `卸载开机自启.bat`。

## 降级说明（Mac 专属功能在 Windows 上的替代）

| 原 Mac 功能 | Windows 版 |
|---|---|
| Swift 桌面 App 外壳 | .bat 启动 / PyInstaller .exe（见下） |
| launchd 开机自启 | 任务计划程序（schtasks） |
| mlx-whisper（Apple 芯片转写） | faster-whisper（可选安装） |
| macOS Vision 人脸选帧（Swift） | 自动降级：按清晰度/时间采样选帧，封面照常生成 |
| Swift 中文分词断行 | 纯 Python 断行回退 |
| Editroom 多轨精剪（Mac App） | 内置 ffmpeg 剪辑 |
| macOS 通知中心 | Windows Toast 通知（尽力而为）+ 首页收件箱 |
| 苹方字体 | 微软雅黑 |

## 打包成 .exe（两种方式，任选）

PyInstaller 不能跨平台编译，Windows .exe 必须在 Windows 上构建：

1. **本机打包**：双击 `构建Windows-exe.bat`，产出 `dist\ParkStudio\ParkStudio.exe`，整个文件夹拷到别的 Windows 电脑双击就能用（无需装 Python）。
2. **GitHub Actions 云构建**：把本目录推到你的 GitHub 仓库后，在 Actions 页运行 `build-windows` workflow（配置在 `.github/workflows/build-windows.yml`，windows-latest + PyInstaller），下载产出的 ParkStudio-windows.zip。是否推仓库由你决定，本包没有替你发布任何东西。

## 常见报错

- **没找到 Python**：装 Python 3.11+ 并勾选 Add to PATH，装完重新双击启动文件。
- **依赖安装失败**：启动脚本会自动换国内镜像重试一次；仍失败多半是网络问题，换网络/开代理后重新双击，会自动续装，不要删 `.venv`。
- **转写首次很慢**：faster-whisper 首次自动下载 small 模型（约数百 MB），保持联网等待；网络慢可在配置把 `transcribeModel` 改为 `tiny`/`base`。
- **平台登录态失效**：点该平台「去登录」重新扫码，不要删 `%LOCALAPPDATA%\ParkStudio\chrome-profile`（待真机验证）。
- **端口 8792 被占用**：启动脚本会先检查——已有 Park Studio 在运行就直接打开浏览器；被其他程序占用会中文报错并停留窗口，按提示用 `netstat -ano | findstr :8792` 查占用进程，关掉后重试。
- **剪辑提示缺 ffmpeg**：`winget install Gyan.FFmpeg` 后重开启动窗口，再跑 `环境自检.bat` 确认。
- **发布时浏览器没弹出**：确认装了 Chrome 或 Edge 能正常打开；跑 `环境自检.bat` 看浏览器一行。
- **杀毒软件拦截 .bat/.exe**：本包是开源 Python 程序，.bat 内容可右键编辑查看；PyInstaller 打的 exe 偶有误报，加入信任即可。

## 安全说明

全部在本机 127.0.0.1 运行，不上传数据到作者服务器（代码审查未发现遥测外联，telemetry 开关默认关且无发送实现）。外联只发生在你主动使用时：你配置的 AI API、12 个平台的官方页面、你填的飞书 webhook。包里不含任何账号、密码或 Cookie。
