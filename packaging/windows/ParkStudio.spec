# -*- mode: python ; coding: utf-8 -*-
# Park Studio Windows 打包配置（PyInstaller, github.com/pyinstaller/pyinstaller）
# 必须在 Windows 上构建（PyInstaller 不能跨平台编译）：
#   pip install pyinstaller && pyinstaller packaging/windows/ParkStudio.spec --noconfirm
# 产出 dist/ParkStudio/ParkStudio.exe（onedir，双击即用，启动更快、杀软误报更少）
import os

ROOT = os.path.abspath(os.path.join(SPECPATH, "..", ".."))
SRC = os.path.join(ROOT, "src")
PKG = os.path.join(SRC, "park_studio")

datas = [
    (os.path.join(PKG, "static"), os.path.join("park_studio", "static")),
    (os.path.join(PKG, "bundled_catalog"), os.path.join("park_studio", "bundled_catalog")),
    (os.path.join(ROOT, "LICENSE"), "."),
    (os.path.join(ROOT, "NOTICE"), "."),
]

hiddenimports = [
    "uvicorn.logging",
    "uvicorn.loops.auto",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan.on",
    "websockets",
    "yaml",
]

a = Analysis(
    [os.path.join(SPECPATH, "launcher.py")],
    pathex=[SRC],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["mlx_whisper", "mlx", "tkinter"],  # faster-whisper/yt-dlp 若构建环境已装则一并打包，未装则界面给中文指引
    noarchive=False,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="ParkStudio",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,  # 保留控制台：能看到中文日志，关窗即停服务
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="ParkStudio",
)
