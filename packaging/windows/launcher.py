"""Park Studio Windows .exe 入口（PyInstaller 打包用）。

双击 ParkStudio.exe（无参数）= 启动本地服务，健康检查通过后自动打开浏览器；
若已有 Park Studio 在运行，只打开浏览器不重复启动；
端口被其他程序占用时给中文报错并停留窗口（待真机验证）。
带参数时透传给 park-studio CLI（serve / doctor / cookies / mcp）。
"""
from __future__ import annotations

import sys
import threading
import time
import webbrowser

HOST = "127.0.0.1"
PORT = 8792
URL = f"http://{HOST}:{PORT}"


def _probe() -> str:
    """返回 'free' | 'park_studio' | 'occupied'（复用 server 的探测逻辑）。"""
    try:
        from park_studio.server import _probe_port

        return _probe_port(HOST, PORT)
    except Exception:
        return "free"


def _open_when_ready(timeout_s: float = 30.0) -> None:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        if _probe() == "park_studio":
            try:
                webbrowser.open(URL)
            except Exception:
                pass
            return
        time.sleep(0.5)
    print(f"服务启动较慢，请稍后手动打开浏览器访问 {URL}")


if __name__ == "__main__":
    from park_studio import wincompat

    wincompat.ensure_utf8_stdio()
    if len(sys.argv) <= 1:
        state = _probe()
        if state == "park_studio":
            print(f"Park Studio 已在运行，正在打开浏览器 {URL}")
            try:
                webbrowser.open(URL)
            except Exception:
                pass
            raise SystemExit(0)
        if state == "occupied":
            print(f"[错误] 端口 {PORT} 已被其他程序占用，Park Studio 无法启动。")
            print("下一步：关掉占用该端口的程序后重新双击；")
            print("        可在 PowerShell 运行 netstat -ano | findstr :8792 查看占用进程。")
            try:
                input("按回车键退出...")
            except EOFError:
                pass
            raise SystemExit(1)
        threading.Thread(target=_open_when_ready, daemon=True).start()
        print(f"Park Studio 正在启动，浏览器将自动打开 {URL}")
        print("关闭此窗口即停止服务。")
    from park_studio.server import main

    try:
        main()
    except KeyboardInterrupt:
        print("\nPark Studio 已停止。")
