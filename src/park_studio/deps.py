"""Park Studio 本地依赖体检与一键安装器（Standalone 开箱即用核心模块）。

支持检测并一键安装：
- ffmpeg（视频粗剪、-16 LUFS 响度统一、ASS 字幕烧录、封面抽帧排版）
- mlx-whisper / faster-whisper（本机零费用离线语音转写）
- yt-dlp（粘贴 YouTube / B 站 / 抖音 / X 链接自动抓字幕与音频用于 7 角度拆解）
- node（可选：用于 Remotion / HTML 渲染类高级剪辑脚本）
- chrome（专用 Chrome 隔离多平台填表）
"""
from __future__ import annotations

import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any, Callable

from . import wincompat

EXTRA_PATH = os.pathsep.join(wincompat.extra_bin_dirs())


def _env() -> dict[str, str]:
    return wincompat.path_env()


def _which(name: str) -> str:
    return wincompat.which(name) or ""


def _can_import(mod: str) -> bool:
    try:
        __import__(mod)
        return True
    except Exception:
        return False


def _detect_chrome() -> str:
    return wincompat.find_browser() or ""


def check_all_deps() -> dict[str, Any]:
    arch = platform.machine().lower()
    is_apple_silicon = platform.system() == "Darwin" and arch in ("arm64", "aarch64")

    ff = _which("ffmpeg")
    ytdlp = _which("yt-dlp") or (sys.executable if _can_import("yt_dlp") else "")
    has_mlx = _can_import("mlx_whisper") or bool(_which("mlx_whisper"))
    has_faster = _can_import("faster_whisper")
    whisper_ready = has_mlx or has_faster
    whisper_name = "mlx-whisper" if has_mlx else ("faster-whisper" if has_faster else ("mlx-whisper" if is_apple_silicon else "faster-whisper"))
    node = _which("node")
    chrome = _detect_chrome()
    brew = _which("brew")

    items = [
        {
            "id": "ffmpeg",
            "name": "FFmpeg",
            "role": "本地粗剪、响度统一、字幕烧录与封面生成",
            "installed": bool(ff),
            "path": ff,
            "required": True,
            "installable": bool(brew) or wincompat.IS_WINDOWS,
            "hint": wincompat.ffmpeg_install_hint(),
        },
        {
            "id": "whisper",
            "name": whisper_name,
            "role": "本机零费用离线语音转写 + 自动标口误",
            "installed": whisper_ready,
            "path": whisper_name if whisper_ready else "",
            "required": True,
            "installable": True,
            "hint": f"pip install {'mlx-whisper' if is_apple_silicon else 'faster-whisper'}",
        },
        {
            "id": "ytdlp",
            "name": "yt-dlp",
            "role": "粘贴视频链接自动拉取字幕用于 7 角度爆款拆解",
            "installed": bool(ytdlp),
            "path": ytdlp,
            "required": True,
            "installable": True,
            "hint": "pip install yt-dlp",
        },
        {
            "id": "node",
            "name": "Node.js",
            "role": "可选：支持剪辑 Agent 运行 Remotion / HTML 动效与封面脚本",
            "installed": bool(node),
            "path": node,
            "required": False,
            "installable": bool(brew) or wincompat.IS_WINDOWS,
            "hint": "winget install OpenJS.NodeJS.LTS" if wincompat.IS_WINDOWS else "brew install node",
        },
        {
            "id": "chrome",
            "name": "Chrome / Edge 浏览器",
            "role": "隔离 Profile 专用浏览器（12 平台自动填表与采数）",
            "installed": bool(chrome),
            "path": chrome,
            "required": True,
            "installable": False,
            "hint": "https://www.google.com/chrome/",
        },
    ]
    missing_installable = [it["id"] for it in items if not it["installed"] and it["installable"]]
    required_ready = all(it["installed"] for it in items if it["required"])
    return {
        "arch": arch,
        "isAppleSilicon": is_apple_silicon,
        "hasBrew": bool(brew),
        "requiredReady": required_ready,
        "missingInstallable": missing_installable,
        "items": items,
    }


def install_deps(targets: list[str] | None = None, *, log: Callable[[str], None] | None = None) -> dict[str, Any]:
    """按需自动安装缺失的本地依赖（pip / brew），返回安装后完整体检结果。"""
    _log = log or (lambda _m: None)
    status = check_all_deps()
    want = targets if targets else status["missingInstallable"]
    want = [t for t in want if t in ("ffmpeg", "whisper", "ytdlp", "node")]
    if not want:
        _log("所有可自动安装的依赖已就绪 ✓")
        return {"ok": True, "installed": [], "deps": status}

    env = _env()
    brew = _which("brew")
    is_as = status["isAppleSilicon"]
    installed: list[str] = []

    def _run_cmd(argv: list[str], label: str) -> bool:
        _log(f"正在安装 {label}：{' '.join(argv)}")
        proc = subprocess.Popen(
            argv,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True, encoding="utf-8", errors="replace",
            env=env,
        )
        assert proc.stdout is not None
        tail: list[str] = []
        for raw in proc.stdout:
            line = raw.strip()
            if line:
                tail.append(line)
                if len(tail) % 6 == 1 or any(k in line.lower() for k in ("successfully", "pouring", "error", "already", "installed")):
                    _log(line[:140])
        rc = proc.wait()
        if rc == 0:
            _log(f"✓ {label} 安装完成")
            return True
        _log(f"✗ {label} 安装失败（退出码 {rc}）：{' | '.join(tail[-2:])[:180]}")
        return False

    for dep in want:
        if dep == "ytdlp":
            if _run_cmd([sys.executable, "-m", "pip", "install", "-U", "yt-dlp"], "yt-dlp"):
                installed.append("ytdlp")
        elif dep == "whisper":
            pkg = "mlx-whisper" if is_as else "faster-whisper"
            if _run_cmd([sys.executable, "-m", "pip", "install", "-U", pkg], pkg):
                installed.append("whisper")
        elif dep == "ffmpeg":
            winget = wincompat.which("winget") if wincompat.IS_WINDOWS else None
            if winget:
                if _run_cmd([winget, "install", "--id", "Gyan.FFmpeg", "-e", "--accept-source-agreements", "--accept-package-agreements"], "FFmpeg"):
                    installed.append("ffmpeg")
            elif not brew:
                _log(wincompat.ffmpeg_install_hint())
            elif _run_cmd([brew, "install", "ffmpeg"], "FFmpeg"):
                installed.append("ffmpeg")
        elif dep == "node":
            winget = wincompat.which("winget") if wincompat.IS_WINDOWS else None
            if winget:
                if _run_cmd([winget, "install", "--id", "OpenJS.NodeJS.LTS", "-e", "--accept-source-agreements", "--accept-package-agreements"], "Node.js"):
                    installed.append("node")
            elif not brew:
                _log("未检测到包管理器，无法自动安装 Node.js（可选依赖，可跳过）")
            elif _run_cmd([brew, "install", "node"], "Node.js"):
                installed.append("node")

    after = check_all_deps()
    return {"ok": len(installed) == len(want), "installed": installed, "deps": after}
