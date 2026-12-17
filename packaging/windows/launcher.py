"""Park Studio Windows .exe 入口（PyInstaller 打包用）。

双击 ParkStudio.exe（无参数）= 启动本地服务并自动打开浏览器；
带参数时透传给 park-studio CLI（serve / doctor / cookies / mcp）。
"""
from __future__ import annotations

import sys
import threading
import webbrowser


def _open_browser() -> None:
    try:
        webbrowser.open("http://127.0.0.1:8792")
    except Exception:
        pass


if __name__ == "__main__":
    from park_studio import wincompat

    wincompat.ensure_utf8_stdio()
    if len(sys.argv) <= 1:
        threading.Timer(2.5, _open_browser).start()
        print("Park Studio 正在启动，浏览器将自动打开 http://127.0.0.1:8792")
        print("关闭此窗口即停止服务。")
    from park_studio.server import main

    main()
