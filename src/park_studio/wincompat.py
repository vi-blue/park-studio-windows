"""Windows port compatibility helpers (added in the Windows port; MIT, same license).

Centralises every OS-specific assumption so the rest of Park Studio does not
hard-code macOS paths: extra PATH dirs, browser discovery (Chrome/Edge/Brave),
ffmpeg lookup, opening folders, and UTF-8 console handling on Windows.
"""
from __future__ import annotations

import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path

IS_WINDOWS = sys.platform.startswith("win")
IS_MACOS = sys.platform == "darwin"


def ensure_utf8_stdio() -> None:
    """Windows 控制台默认 GBK，中文日志/子进程输出容易乱码或报错，统一切 UTF-8。"""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[union-attr]
        except Exception:
            pass
    os.environ.setdefault("PYTHONUTF8", "1")
    os.environ.setdefault("PYTHONIOENCODING", "utf-8")


def extra_bin_dirs() -> list[str]:
    """Directories that commonly hold CLI tools but may not be on PATH."""
    dirs: list[Path] = []
    if IS_WINDOWS:
        local = os.environ.get("LOCALAPPDATA", "")
        prog = os.environ.get("PROGRAMFILES", r"C:\Program Files")
        prog86 = os.environ.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)")
        program_data = os.environ.get("ProgramData", r"C:\ProgramData")
        candidates = [
            Path(r"C:\ffmpeg\bin"),
            Path(prog) / "ffmpeg" / "bin",
            Path(prog86) / "ffmpeg" / "bin",
            Path(program_data) / "chocolatey" / "bin",
            Path.home() / "scoop" / "shims",
            Path.home() / ".local" / "bin",
            Path(sys.executable).parent,
            Path(sys.executable).parent / "Scripts",
        ]
        if local:
            candidates += [
                Path(local) / "Microsoft" / "WinGet" / "Links",
                Path(local) / "Programs" / "ffmpeg" / "bin",
            ]
        dirs = candidates
    elif IS_MACOS:
        dirs = [
            Path.home() / "bin",
            Path("/opt/homebrew/bin"),
            Path("/usr/local/bin"),
            Path.home() / ".local" / "bin",
            Path(sys.executable).parent,
        ]
    else:
        dirs = [
            Path.home() / "bin",
            Path("/usr/local/bin"),
            Path.home() / ".local" / "bin",
            Path(sys.executable).parent,
        ]
    seen: list[str] = []
    for d in dirs:
        s = str(d)
        if s and s not in seen:
            seen.append(s)
    return seen


def path_env(base: dict[str, str] | None = None) -> dict[str, str]:
    env = dict(base or os.environ)
    parts = extra_bin_dirs() + [p for p in env.get("PATH", "").split(os.pathsep) if p]
    env["PATH"] = os.pathsep.join(dict.fromkeys(parts))
    env.setdefault("PYTHONUTF8", "1")
    env.setdefault("PYTHONIOENCODING", "utf-8")
    return env


def which(name: str) -> str | None:
    """shutil.which + extra dirs + Windows .exe/.cmd/.bat suffixes."""
    found = shutil.which(name, path=path_env()["PATH"])
    if found:
        return found
    suffixes = [".exe", ".cmd", ".bat", ""] if IS_WINDOWS else [""]
    for prefix in extra_bin_dirs():
        for suf in suffixes:
            cand = Path(prefix) / (name + suf)
            if cand.is_file():
                return str(cand)
    return None


def browser_candidates() -> list[str]:
    """Chrome-family browsers usable for CDP, best first (Chrome, Edge, Brave, Chromium)."""
    out: list[str] = []
    if IS_WINDOWS:
        local = os.environ.get("LOCALAPPDATA", "")
        prog = os.environ.get("PROGRAMFILES", r"C:\Program Files")
        prog86 = os.environ.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)")
        roots = [Path(prog), Path(prog86)] + ([Path(local)] if local else [])
        rels = [
            Path("Google/Chrome/Application/chrome.exe"),
            Path("Microsoft/Edge/Application/msedge.exe"),
            Path("BraveSoftware/Brave-Browser/Application/brave.exe"),
            Path("Chromium/Application/chrome.exe"),
        ]
        # Chrome first across all roots, then Edge, etc.
        for rel in rels:
            for root in roots:
                out.append(str(root / rel))
        for name in ("chrome", "msedge", "brave", "chromium"):
            w = which(name)
            if w:
                out.append(w)
    elif IS_MACOS:
        out = [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
    else:
        for name in ("google-chrome", "google-chrome-stable", "microsoft-edge", "brave-browser", "chromium", "chromium-browser"):
            w = shutil.which(name)
            if w:
                out.append(w)
    return out


def find_browser() -> str | None:
    for cand in browser_candidates():
        if cand and Path(cand).is_file():
            return cand
    return None


def open_path(target: Path) -> None:
    """用系统文件管理器打开目录（Windows 资源管理器 / macOS Finder / Linux xdg-open）。"""
    if IS_WINDOWS:
        os.startfile(str(target))  # type: ignore[attr-defined]
    elif IS_MACOS:
        subprocess.Popen(["open", str(target)])
    else:
        subprocess.Popen(["xdg-open", str(target)])


def detached_kwargs() -> dict:
    """Popen kwargs to detach a GUI child (Chrome) from this process, per-OS."""
    if IS_WINDOWS:
        return {"creationflags": getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)}
    return {"start_new_session": True}


def ffmpeg_install_hint() -> str:
    if IS_WINDOWS:
        return ("未检测到 ffmpeg。安装方法：打开 PowerShell 运行 winget install Gyan.FFmpeg，装完关闭并重开 Park Studio 窗口；"
                "或到 gyan.dev 下载完整版，解压后把 bin 目录加入系统 PATH，再重启 Park Studio。"
                "装好后双击 环境自检.bat 确认 ffmpeg 一行变 OK")
    if IS_MACOS:
        return "安装 ffmpeg：macOS 运行 brew install ffmpeg"
    return "安装 ffmpeg：用系统包管理器安装 ffmpeg（如 sudo apt install ffmpeg）"


def whisper_install_hint() -> str:
    if IS_MACOS and platform.machine().lower() in ("arm64", "aarch64"):
        return "安装本地语音转写：Apple Silicon 运行 pip install mlx-whisper"
    if IS_WINDOWS:
        return ("未安装本地语音转写（可选，不装也能用选题/写稿/发布）。"
                "安装方法：双击包内 安装可选功能-转写和yt-dlp.bat；"
                "首次转写会自动下载 small 模型（约数百 MB），请保持联网耐心等待，之后离线可用")
    return "安装本地语音转写：运行 pip install faster-whisper（可选，不装也能用其他功能）"
