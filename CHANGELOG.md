# Changelog

## v0.6.1-windows.1 — 2026-12-17

基于 zinan92/park-studio v0.6.1（MIT）的 Windows 移植完善版。原作者 Park (zinan92)，许可见 LICENSE / NOTICE。

### 阶段一：Windows 真机可用性
- 6 个 .bat 全面加固：setlocal、路径引号（含空格/中文路径）、Python 版本检查、pip 失败自动换国内镜像重试、启动前端口 8792 占用检查（已有实例只开浏览器、被占用中文报错不闪退）、开机自启改包装脚本避免 schtasks 引号问题。
- 清理残留 macOS 假设：daemon 任务命令 PYTHONPATH 引号与 UTF-8、covers 的 Homebrew codex 路径仅 macOS 检查、Editroom 在 Windows 不再广告 macOS .app 路径、自定义剪辑命令的 {dir} 在 Windows 含空格时加引号、Cookie 提示去掉 AirDrop 表述。

### 阶段二：.exe 打包与启动器
- launcher 防重复启动、健康检查通过后再开浏览器、端口占用中文报错停留窗口、Ctrl+C 干净退出。
- PyInstaller spec 数据文件补 NOTICE（static / bundled_catalog 已含），排除 mlx 等 Mac 专属依赖。
- GitHub Actions workflow 增加 pytest、pip 缓存、并发取消、Release 权限与说明生成、artifact 保留 30 天。

### 阶段三：功能补强
- faster-whisper 新增 transcribeModel 配置（Windows CPU 默认 small + int8），首次下载中文提示，模型加载失败给重试/换小模型指引。
- ffmpeg 缺失指引补 winget、手动 PATH、重启与自检确认；剪辑/转写报错统一带安装指引。
- CDP 登录态状态增加资料目录与失效重扫提示（待真机验证）。
- 封面字体回退扩充（雅黑/黑体/等线/楷体/仿宋/宋体/Arial），drawtext 路径转义处理 Windows 盘符与反斜杠。

### 阶段四：仓库与测试
- README 增加截图、FAQ、待真机验证清单、仓库简介与 Topics 建议；新增本 CHANGELOG。
- 新增 tests/test_wincompat.py（Windows 浏览器发现、PATH、which 后缀、中文指引、字体回退、任务命令引号等 mock 测试）；test_step6 适配 Windows 仓库已移除 macOS Swift 壳。
- .gitignore 补发布 zip、覆盖率与数据库文件。

### 未验证
- 真 Windows 机器上的 .bat 双击、.exe 构建运行、12 平台登录发布均待真机验证；Linux 上 pytest 与服务冒烟已验证（见 PORTING.md）。
