"""Windows 移植兼容层单元测试（mock Windows 环境，不依赖真机；真机行为待真机验证）。"""
from __future__ import annotations

import os
from pathlib import Path

from park_studio import covers, cutter, daemon, wincompat


def _as_windows(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setattr(wincompat, "IS_WINDOWS", True)
    monkeypatch.setattr(wincompat, "IS_MACOS", False)
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "Local"))
    monkeypatch.setenv("PROGRAMFILES", str(tmp_path / "Program Files"))
    monkeypatch.setenv("PROGRAMFILES(X86)", str(tmp_path / "Program Files (x86)"))


def test_windows_browser_candidates_chrome_first(monkeypatch, tmp_path: Path) -> None:
    _as_windows(monkeypatch, tmp_path)
    cands = wincompat.browser_candidates()
    assert cands, "Windows 浏览器候选不应为空"
    assert cands[0].endswith("Google/Chrome/Application/chrome.exe") or cands[0].endswith(
        "Google\\Chrome\\Application\\chrome.exe"
    )
    joined = "\n".join(cands)
    assert "msedge.exe" in joined
    assert "brave.exe" in joined
    # Chrome 排在 Edge 之前
    assert joined.index("chrome.exe") < joined.index("msedge.exe")


def test_windows_find_browser_uses_existing_file(monkeypatch, tmp_path: Path) -> None:
    _as_windows(monkeypatch, tmp_path)
    edge = tmp_path / "Program Files" / "Microsoft" / "Edge" / "Application" / "msedge.exe"
    edge.parent.mkdir(parents=True)
    edge.write_bytes(b"MZ")
    found = wincompat.find_browser()
    assert found is not None and found.endswith("msedge.exe")


def test_path_env_uses_pathsep_and_utf8(monkeypatch, tmp_path: Path) -> None:
    _as_windows(monkeypatch, tmp_path)
    monkeypatch.setattr(os, "pathsep", ";")  # 模拟 Windows 的 PATH 分隔符
    env = wincompat.path_env({"PATH": r"C:\Windows\system32"})
    assert ";" in env["PATH"]
    assert r"C:\Windows\system32" in env["PATH"].split(";")
    assert env["PYTHONUTF8"] == "1"
    assert env["PYTHONIOENCODING"] == "utf-8"


def test_windows_which_suffixes(monkeypatch, tmp_path: Path) -> None:
    _as_windows(monkeypatch, tmp_path)
    bindir = tmp_path / "bin"
    bindir.mkdir()
    (bindir / "ffmpeg.exe").write_bytes(b"MZ")
    monkeypatch.setattr(wincompat, "extra_bin_dirs", lambda: [str(bindir)])
    monkeypatch.setattr(wincompat.shutil, "which", lambda *a, **k: None)
    found = wincompat.which("ffmpeg")
    assert found is not None and found.endswith("ffmpeg.exe")


def test_windows_hints_are_chinese_with_next_step(monkeypatch, tmp_path: Path) -> None:
    _as_windows(monkeypatch, tmp_path)
    ff = wincompat.ffmpeg_install_hint()
    assert "winget install Gyan.FFmpeg" in ff
    assert "PATH" in ff and "重启" in ff
    wh = wincompat.whisper_install_hint()
    assert "安装可选功能" in wh
    assert "首次" in wh


def test_detached_kwargs_windows(monkeypatch, tmp_path: Path) -> None:
    _as_windows(monkeypatch, tmp_path)
    kw = wincompat.detached_kwargs()
    assert "creationflags" in kw
    assert "start_new_session" not in kw


def test_faster_whisper_model_default_and_override() -> None:
    assert cutter.faster_whisper_model_name({}, "") == "small"
    assert cutter.faster_whisper_model_name({"transcribeModel": "base"}, "") == "base"
    assert cutter.faster_whisper_model_name({"transcribeModel": "base"}, "tiny") == "tiny"


def test_cover_font_fallback_windows(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setattr(covers.wincompat, "IS_WINDOWS", True)
    windir = tmp_path / "Windows"
    fonts = windir / "Fonts"
    fonts.mkdir(parents=True)
    # 没有微软雅黑时应回退到黑体
    (fonts / "simhei.ttf").write_bytes(b"font")
    monkeypatch.setenv("WINDIR", str(windir))
    assert covers._pick_font_file().endswith("simhei.ttf")
    # 雅黑存在时优先雅黑
    (fonts / "msyh.ttc").write_bytes(b"font")
    assert covers._pick_font_file().endswith("msyh.ttc")


def test_drawtext_path_escaping_windows() -> None:
    assert covers._esc_drawtext_path(r"C:\Windows\Fonts\msyh.ttc") == r"C\:/Windows/Fonts/msyh.ttc"


def test_windows_task_command_quotes_spaced_path(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setattr(daemon.platform, "system", lambda: "Windows")
    captured: dict = {}

    class _R:
        returncode = 0
        stdout = ""
        stderr = ""

    def fake_run(argv, **kwargs):
        captured["argv"] = argv
        return _R()

    monkeypatch.setattr(daemon.subprocess, "run", fake_run)
    monkeypatch.setattr(daemon, "_windows_task_status", lambda: {"installed": True})
    daemon.install_windows_task(port=8792)
    tr = captured["argv"][captured["argv"].index("/TR") + 1]
    assert 'set "PYTHONPATH=' in tr
    assert "PYTHONUTF8=1" in tr
