"""macOS launchd 后台守护进程生成与状态检测（开机自启 + 崩溃自动拉起）。"""
from __future__ import annotations

import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape as _xml_esc

from . import config

LABEL = "com.parkstudio.server"


def plist_path() -> Path:
    return Path.home() / "Library/LaunchAgents" / f"{LABEL}.plist"


def render_plist(port: int = 8792) -> str:
    py = sys.executable or shutil.which("python3") or "/usr/local/bin/python3"
    src_dir = str(Path(__file__).resolve().parent.parent)
    log_dir = config.data_dir() / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    home = str(Path.home())
    default_path = f"{home}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    cur_path = os.environ.get("PATH", "")
    merged_parts = list(dict.fromkeys([p for p in (cur_path.split(":") + default_path.split(":")) if p]))
    env_vars: dict[str, str] = {
        "PYTHONPATH": src_dir,
        "PATH": ":".join(merged_parts),
    }
    # 继承本机已配置的 API Key / 代理环境变量，保证 launchd 后台与终端能力完全一致
    for k in ("GOOGLE_API_KEY", "GEMINI_API_KEY", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        v = os.environ.get(k, "").strip()
        if v:
            env_vars[k] = v
    env_xml = "\n".join(
        f"    <key>{_xml_esc(k)}</key>\n    <string>{_xml_esc(v)}</string>"
        for k, v in env_vars.items()
    )
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{_xml_esc(py)}</string>
    <string>-m</string>
    <string>park_studio.server</string>
    <string>serve</string>
    <string>--host</string>
    <string>127.0.0.1</string>
    <string>--port</string>
    <string>{port}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
{env_xml}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>{_xml_esc(str(log_dir / "server.out.log"))}</string>
  <key>StandardErrorPath</key>
  <string>{_xml_esc(str(log_dir / "server.err.log"))}</string>
</dict>
</plist>
"""


def daemon_status() -> dict[str, Any]:
    if platform.system() == "Windows":
        return _windows_task_status()
    path = plist_path()
    installed = path.is_file()
    loaded = False
    if platform.system() == "Darwin" and installed:
        try:
            r = subprocess.run(["launchctl", "list", LABEL], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=2, check=False)
            loaded = r.returncode == 0
        except Exception:
            loaded = False
    return {
        "os": platform.system(),
        "label": LABEL,
        "plistPath": str(path),
        "installed": installed,
        "loaded": loaded,
    }


def install_launchd(port: int = 8792, *, load: bool = False) -> dict[str, Any]:
    if platform.system() != "Darwin":
        raise RuntimeError("当前系统不是 macOS，无法生成 launchd 配置")
    path = plist_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(render_plist(port=port), encoding="utf-8")
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    if load:
        subprocess.run(["launchctl", "unload", str(path)], capture_output=True, check=False)
        subprocess.run(["launchctl", "load", "-w", str(path)], capture_output=True, check=False)
    return daemon_status()


# ---------- Windows port: 任务计划程序（Task Scheduler）开机自启 ----------
WIN_TASK_NAME = "ParkStudioServer"


def _windows_task_status() -> dict[str, Any]:
    installed = False
    loaded = False
    try:
        r = subprocess.run(
            ["schtasks", "/Query", "/TN", WIN_TASK_NAME],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=5, check=False,
        )
        installed = r.returncode == 0
        loaded = installed and ("Running" in (r.stdout or "") or "正在运行" in (r.stdout or ""))
    except Exception:
        pass
    return {
        "os": platform.system(),
        "label": LABEL,
        "taskName": WIN_TASK_NAME,
        "plistPath": "",
        "installed": installed,
        "loaded": loaded,
        "hint": "Windows 开机自启由任务计划程序托管；也可用包内 安装开机自启.bat / 卸载开机自启.bat",
    }


def install_windows_task(port: int = 8792, *, load: bool = False) -> dict[str, Any]:
    """用 schtasks 注册登录自启任务（当前用户权限，无需管理员）。"""
    if platform.system() != "Windows":
        raise RuntimeError("当前系统不是 Windows，无法注册任务计划程序任务")
    py = sys.executable or shutil.which("python") or "python"
    src_dir = str(Path(__file__).resolve().parent.parent)
    # pythonw 无黑窗；没有则退回 python
    pyw = Path(py).with_name("pythonw.exe")
    exe = str(pyw) if pyw.is_file() else py
    tr = f'"{exe}" -m park_studio.server serve --host 127.0.0.1 --port {port}'
    env_note = src_dir  # PYTHONPATH 由启动脚本/包内 sitecustomize 处理时可省略；此处写入任务注释不可行，改用 cmd 包装
    tr = f'cmd /c set PYTHONPATH={src_dir}&& "{exe}" -m park_studio.server serve --host 127.0.0.1 --port {port}'
    r = subprocess.run(
        ["schtasks", "/Create", "/TN", WIN_TASK_NAME, "/TR", tr, "/SC", "ONLOGON", "/F"],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=15, check=False,
    )
    if r.returncode != 0:
        raise RuntimeError(f"任务计划程序注册失败：{(r.stderr or r.stdout or '').strip()[:200]}")
    if load:
        subprocess.run(["schtasks", "/Run", "/TN", WIN_TASK_NAME], capture_output=True, check=False)
    return _windows_task_status()


def install_daemon(port: int = 8792, *, load: bool = False) -> dict[str, Any]:
    """跨平台开机自启入口：Windows → 任务计划程序；macOS → launchd。"""
    if platform.system() == "Windows":
        return install_windows_task(port=port, load=load)
    return install_launchd(port=port, load=load)
