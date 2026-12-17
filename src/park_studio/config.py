"""Park Studio 本地配置管理（~/.park-studio/config.yaml）。"""
from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Any

import yaml

DEFAULT_CONFIG: dict[str, Any] = {
    "owner": "Creator",
    "aiBackend": "gemini",          # gemini | claude | codex | api
    "aiModel": "neon",              # Gemini CLI 默认模型（留空则走 CLI 默认）
    "cutAgentBackend": "inherit",   # inherit（跟随全局）| gemini | claude | codex | custom
    "cutAgentModel": "",            # 独立剪辑 Agent 模型（留空跟随该引擎默认）
    "cutAgentCmd": "",              # 自定义剪辑 CLI / Skill 命令（选 custom 时使用）
    "cutAgentAllowExec": False,     # 是否授权剪辑 Agent 在当前视频工程目录内读写文件并执行剪辑/封面脚本
    "editEngine": "auto",           # auto（中/重动效且 Editroom 在线时直连）| ffmpeg | editroom
    "editroomMcpUrl": "http://127.0.0.1:47920/mcp",
    "platformTransportMode": "cli_first",  # cli_first（官方 CLI 优先，未就绪自动回退 Chrome CDP）| cdp_only
    "proactiveEnabled": True,       # Milestone 2 主动性引擎总开关
    "watchEnabled": True,           # 原片目录自动监听开关
    "watchDir": "~/Videos/ParkStudio/Inbox" if sys.platform.startswith("win") else "~/Movies/ParkStudio/Inbox",
    "watchPollSec": 8,              # 目录监听轮询间隔（秒）
    "signalPollSec": 900,           # 24h/72h 爆款与 KPI 信号巡检间隔（秒）
    "proactiveQuietStart": "17:30", # 静默开始时间（不弹系统通知与飞书，仅静默写入收件箱）
    "proactiveQuietEnd": "11:00",   # 静默结束时间（默认仅在 11:00-17:30 主动推送）
    "proactiveNotifyMac": True,
    "proactiveNotifyFeishu": True,
    "viralMultiplier": 1.8,         # 24h/72h 播放达历史中位数多少倍触发爆款信号
    "apiBaseUrl": "https://api.deepseek.com/v1",
    "apiKey": "",
    "apiModel": "deepseek-chat",
    "geminiApiKey": "",
    "teardownMode": "standard",     # lite | standard | deep | custom
    "teardownModules": ["mainline", "opening", "segments", "angles7"],
    "teardownCustomPrompt": "",
    "benchmarkAutoTeardown": True,  # 每日同步抓到近 7 天新对标视频后自动转写并拆解（历史老片不批量拆）
    "benchmarkAutoTeardownDays": 7,
    "benchmarkAutoTeardownMaxPerDay": 5,
    "onboardingDone": False,
    "weeklyVideoGoal": 3,           # 每周目标发布条数 KPI
    "reach30dGoal": 1000000,        # 30 天目标触达人数（全平台播放量）
    "uiLang": "auto",               # auto | zh | en
    "platformStrategy": {
        "douyin":    {"lang": "zh", "format": "video"},
        "xhs":       {"lang": "zh", "format": "video"},
        "bilibili":  {"lang": "zh", "format": "video"},
        "channels":  {"lang": "zh", "format": "video"},
        "youtube":   {"lang": "zh", "format": "video"},
        "wechat":    {"lang": "zh", "format": "image_text"},
        "instagram": {"lang": "en", "format": "image_text"},
        "meta":      {"lang": "en", "format": "image_text"},
        "linkedin":  {"lang": "en", "format": "text"},
        "x":         {"lang": "en", "format": "text"},
        "threads":   {"lang": "en", "format": "text"},
        "tiktok":    {"lang": "en", "format": "image_text"},
    },
    "obsidianPath": "~/Documents/Obsidian",
    "newsletterItemsPath": "",
    "obsidianFolders": {
        "newsletter": "006_ai daily newsletter",
        "saved": "002_个人收藏",
        "clippings": "002_clippings",
        "benchmarks": "002_对标内容",
        "pete": "011_pete",
        "writing": "003_park原始输出",
        "kline": "007_kline daily newsletter",
    },
    "kbEnabledFolders": [],
    "catalogDir": "",
    "catalogStaticDir": "",
    "makePreviewsDir": "",
    "devRepos": [],
    "positioningFile": "",
    "profileFile": "",
    "personaDir": "",
    "projectRoot": "~/Videos/ParkStudio" if sys.platform.startswith("win") else "~/Movies/ParkStudio",
    "transcribeEngine": "faster-whisper" if sys.platform.startswith("win") else "mlx-whisper",
    "transcribeModel": "",  # 留空 = Windows CPU 默认 small（速度/精度均衡）；可填 tiny/base/medium/large-v3，越大越准越慢、下载越大
    "tikhubOptionalKey": "",
    "chromePort": 9333,
    "chromeProfile": "",  # 留空 = 数据目录下 chrome-profile（Windows: %LOCALAPPDATA%\ParkStudio）
    "feishuEnabled": False,
    "feishuWebhook": "",
    "feishuLogin": False,
    "wechatIlinkEnabled": False,
    "siteEnabled": False,
    "siteName": "",
    "siteUrl": "",
    "siteAdminPath": "/admin",
    "siteDashApi": "/api/admin/dashboard",
    "communityKey": "",
    "sharedBenchmarkOptIn": False,
    "telemetryOptIn": False,
    "coverStyleDir": "",            # 自定义封面风格参考目录（留空则自动检查 ~/.park-studio/cover-styles/）
    "codexCoverModel": "",          # 棚拍封面 image_gen 使用的 Codex 模型（留空则走本机 Codex 默认）
    "defaultPlatformTags": {},      # 各平台默认固定话题预设（如 {"douyin": ["抖音精选app", ...]}）
    "learnLinks": True,
    "modules": {
        "source": True,
        "clients": True,
        "site": True,
        "kline": False,
        "conversion": True,
    },
}


def data_dir() -> Path:
    raw = os.environ.get("PARK_STUDIO_DATA", "")
    if raw:
        p = Path(raw).expanduser()
    elif sys.platform.startswith("win"):
        # Windows port: 数据放 %LOCALAPPDATA%\ParkStudio，避免污染用户目录根部
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        p = Path(base) / "ParkStudio"
    else:
        p = Path("~/.park-studio").expanduser()
    p.mkdir(parents=True, exist_ok=True)
    return p


def config_path() -> Path:
    return data_dir() / "config.yaml"


def projects_dir() -> Path:
    p = data_dir() / "projects"
    p.mkdir(parents=True, exist_ok=True)
    return p


def _deep_merge(base: dict[str, Any], over: dict[str, Any]) -> dict[str, Any]:
    out = dict(base)
    for k, v in (over or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def load_config() -> dict[str, Any]:
    path = config_path()
    if not path.is_file():
        save_config(DEFAULT_CONFIG)
        return _deep_merge(DEFAULT_CONFIG, {})
    try:
        raw = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    except Exception:
        raw = {}
    return _deep_merge(DEFAULT_CONFIG, raw if isinstance(raw, dict) else {})


def save_config(patch: dict[str, Any]) -> dict[str, Any]:
    path = config_path()
    current = DEFAULT_CONFIG
    if path.is_file():
        try:
            loaded = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
            if isinstance(loaded, dict):
                current = _deep_merge(DEFAULT_CONFIG, loaded)
        except Exception:
            pass
    merged = _deep_merge(current, patch)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(yaml.safe_dump(merged, allow_unicode=True, sort_keys=False), encoding="utf-8")
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    return merged
