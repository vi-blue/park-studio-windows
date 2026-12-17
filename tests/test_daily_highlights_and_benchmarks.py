"""测试：AI 日报钱与增长高亮（移除 Pete）、Topic Studio 同款对标链接/视频反查解析、最新排序、安装向导对标与每日同步。"""
from __future__ import annotations

import asyncio
from pathlib import Path

from fastapi.testclient import TestClient

from park_studio import app as app_mod, benchmarks, cdp, config, db, vault


def test_ai_daily_money_and_growth_highlights_precision(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("PARK_STUDIO_DATA", str(tmp_path / "data"))
    obs = tmp_path / "obs"
    nl_dir = obs / "006_ai daily newsletter"
    nl_dir.mkdir(parents=True)
    (nl_dir / "26-12-06.md").write_text(
        """# AI Daily Newsletter — 2026-12-06
## 快讯
### 底层工具
- **Qwen** | [Qwen4-35B 量化变体可在 16GB 纯 CPU 运行](https://x.com/qwen/status/1)
  每百万 token 定价为 0.80 美元，支持 1e26 FLOPs 与 2027 年迁移路线，整合 85 个 MCP 工具。
- **Google** | [Gemini 4 Neon 两周里程碑](https://x.com/google/status/2)
  Pichai 称 Antigravity 日活增长超过 60%、Ultra 付费订阅翻倍，部分指标未说明比较基期。
### 工作流
- **kenshi** | [heyyyy 以部门分工组织智能体运营](https://x.com/kenshi/status/3)
  三人团队七个月达到 8000 万美元年化收入并盈利的说法未经核验。
### 内容
- **黄小木** | [涨粉复盘：从公开实测积累长文教程](https://x.com/xm/status/4)
  原作者自报一个月 20 篇长文、357 万浏览和约 9000 新增粉丝，数据未经独立核验。
""",
        encoding="utf-8",
    )
    cfg = config.save_config({"obsidianPath": str(obs)})
    iss = vault.parse_newsletter_issue("2026-12-06", cfg=cfg)
    assert iss is not None
    hls = iss["highlights"]
    titles = [h["title"] for h in hls]
    # 纯参数/token定价条目必须被过滤，不进搞钱与增长高亮
    assert not any("Qwen4-35B" in t for t in titles)
    assert len(hls) == 3
    # 含钱的数字必须排在前面
    assert hls[0]["hasMoney"] is True
    assert any(s["kind"] == "money" and "8000" in s["value"] for h in hls for s in h["stats"])
    assert any(s["kind"] == "growth" and "60%" in s["value"] for h in hls for s in h["stats"])
    assert any(s["kind"] == "growth" and "9000" in s["value"] and "粉" in s["label"] for h in hls for s in h["stats"])
    assert all(h["unverified"] is True for h in hls)


def test_benchmark_url_and_video_to_author_resolution(monkeypatch) -> None:
    # 1. 抖音主页链接直接识别
    r1 = asyncio.run(benchmarks.resolve_benchmark_input("https://www.douyin.com/user/MS4wLjABAAAA6S1IqPN_test", cfg={}))
    assert r1["platform"] == "douyin"
    assert r1["fromVideo"] is False
    assert r1["url"] == "https://www.douyin.com/user/MS4wLjABAAAA6S1IqPN_test"

    # 2. X 裸 @handle 与单条推文链接直接识别
    r2 = asyncio.run(benchmarks.resolve_benchmark_input("@dontbesilent", cfg={}))
    assert r2["platform"] == "x" and r2["url"] == "https://x.com/dontbesilent"
    r3 = asyncio.run(benchmarks.resolve_benchmark_input("看这条 https://x.com/oran_ge/status/2129152682414022928 太强了", cfg={}))
    assert r3["platform"] == "x" and r3["name"] == "oran_ge" and r3["fromVideo"] is True

    # 3. 抖音单条视频链接 → TikHub 自动反查作者 Profile
    monkeypatch.setattr(
        benchmarks,
        "_tikhub_get",
        lambda key, path, params: {
            "aweme_detail": {
                "author": {
                    "sec_uid": "MS4wLjABAAAA_FROM_VIDEO_1",
                    "nickname": "视频作者甲",
                    "follower_count": 88000,
                }
            }
        },
    )
    r4 = asyncio.run(
        benchmarks.resolve_benchmark_input(
            "4.38 复制打开抖音 https://www.douyin.com/video/7698554777763990822 看看这条",
            cfg={"tikhubOptionalKey": "tk_demo"},
        )
    )
    assert r4["platform"] == "douyin"
    assert r4["fromVideo"] is True
    assert r4["via"] == "tikhub"
    assert r4["name"] == "视频作者甲"
    assert r4["url"] == "https://www.douyin.com/user/MS4wLjABAAAA_FROM_VIDEO_1"

    # 4. 无 TikHub Key 时自动回退免费 Chrome CDP 反查作者 Profile
    async def _fake_cdp(url, plat, cfg):
        return "https://www.douyin.com/user/MS4wLjABAAAA_CDP_AUTHOR", "CDP反查作者", 12345

    monkeypatch.setattr(benchmarks, "_resolve_author_via_cdp", _fake_cdp)
    r5 = asyncio.run(benchmarks.resolve_benchmark_input("https://www.douyin.com/video/7698554777763990822", cfg={}))
    assert r5["platform"] == "douyin"
    assert r5["fromVideo"] is True
    assert r5["via"] == "cdp"
    assert r5["name"] == "CDP反查作者"
    assert r5["url"] == "https://www.douyin.com/user/MS4wLjABAAAA_CDP_AUTHOR"


def test_benchmark_latest_default_sort_onboarding_and_daily_sync(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("PARK_STUDIO_DATA", str(tmp_path / "data"))
    config.save_config({"obsidianPath": str(tmp_path / "empty")})
    db_file = tmp_path / "data" / "studio.db"
    client = TestClient(app_mod.create_app(db_file, start_proactive=False))

    # 1. Onboarding 一步写入初始对标与老师账号
    r_ob = client.post("/api/onboarding/complete", json={
        "platforms": ["douyin", "xhs"],
        "benchmarks": [
            {"name": "dontbesilent", "platform": "douyin", "url": "https://www.douyin.com/user/MS4wLjABAAAA_DBS", "kind": "benchmark", "followers": 500000},
            {"name": "徐兆猛", "platform": "douyin", "url": "https://www.douyin.com/user/MS4wLjABAAAA_XZM", "kind": "teacher", "followers": 46000},
        ],
    })
    assert r_ob.status_code == 200
    assert r_ob.json()["benchmarksAdded"] == 2
    tracked = r_ob.json()["benchmarks"]["tracked"]
    assert len(tracked) == 2
    assert {t["kind"] for t in tracked} == {"benchmark", "teacher"}

    # 2. 插入两条不同日期的作品，验证默认 GET /api/benchmarks 按最新日期置顶
    conn = db.connect(db_file)
    ts = db.now_iso()
    conn.execute(
        """INSERT INTO benchmark_items(title, author, platform, url, published, likes, multiple, mainline, why_hit, body, created_at)
           VALUES ('老爆款', '徐兆猛', 'douyin', 'https://www.douyin.com/video/1', '2026-09-21', 90000, 12.0, '', '', '', ?),
                  ('今日最新作品', 'dontbesilent', 'douyin', 'https://www.douyin.com/video/2', '2026-12-06', 5000, 2.5, '', '', '', ?)""",
        (ts, ts),
    )
    conn.commit()

    r_list = client.get("/api/benchmarks")
    assert r_list.status_code == 200
    items = r_list.json()["items"]
    assert items[0]["title"] == "今日最新作品"
    assert items[1]["title"] == "老爆款"

    # 3. 每日自动同步：Chrome 离线且无 TikHub Key 时优雅跳过不报错；有 TikHub 时自动入库并识别 3x 爆款
    monkeypatch.setattr(cdp, "chrome_status", lambda cfg=None: {"online": False, "port": 9333})
    r_skip = asyncio.run(benchmarks.sync_due_benchmark_accounts(conn, cfg={}, allow_launch_chrome=False))
    assert r_skip["ok"] is True and r_skip.get("skippedReason") == "chrome_offline"

    monkeypatch.setattr(
        benchmarks,
        "_fetch_douyin_works_tikhub",
        lambda url, key: [
            {"title": "日常更新1", "url": f"{url}/v1", "likes": 1000, "published": "2026-12-05"},
            {"title": "日常更新2", "url": f"{url}/v2", "likes": 1200, "published": "2026-12-05"},
            {"title": "超级新爆款", "url": f"{url}/v3", "likes": 8000, "published": "2026-12-06"},
        ],
    )
    r_sync = asyncio.run(benchmarks.sync_due_benchmark_accounts(conn, cfg={"tikhubOptionalKey": "tk_demo"}, allow_launch_chrome=False))
    assert r_sync["synced"] == 2
    assert len(r_sync["viralHits"]) >= 2
    # 刚同步完再次调用应全部跳过（all_fresh）
    r_fresh = asyncio.run(benchmarks.sync_due_benchmark_accounts(conn, cfg={"tikhubOptionalKey": "tk_demo"}, allow_launch_chrome=False))
    assert r_fresh.get("skippedReason") == "all_fresh"
    conn.close()


def test_douyin_real_publish_date_dom_cleaning_and_incremental_auto_teardown(tmp_path: Path, monkeypatch) -> None:
    # 1. 抖音雪花 ID 还原真实发布日 & 清洗置顶/点赞前缀（绝不把标题里的年份 2026 当成点赞数）
    assert benchmarks._douyin_published_from_url("https://www.douyin.com/video/7612227309759646986") == "2026-03-01"
    t1, lk1, top1 = benchmarks._parse_douyin_dom_card("置顶 35.9万 Codex零基础使用教程他来了！")
    assert t1 == "Codex零基础使用教程他来了！" and lk1 == 359000 and top1 is True
    t2, lk2, top2 = benchmarks._parse_douyin_dom_card("7938 2026全网最全自媒体爆款变现指南")
    assert t2 == "2026全网最全自媒体爆款变现指南" and lk2 == 7938 and top2 is False

    # 2. 每日增量自动拆解：只拆近 7 天新发未拆视频，跳过老视频，且原地更新保留真实发布日与点赞
    monkeypatch.setenv("PARK_STUDIO_DATA", str(tmp_path / "data"))
    config.save_config({"obsidianPath": str(tmp_path / "empty")})
    conn = db.connect(tmp_path / "data" / "studio.db")
    db.init_db(conn)
    ts = db.now_iso()
    today_s = benchmarks.datetime.now(benchmarks.CN).strftime("%Y-%m-%d")
    conn.execute(
        """INSERT INTO benchmark_items(title, author, platform, url, published, likes, multiple, mainline, why_hit, body, created_at)
           VALUES ('半年前置顶老视频', '知雪', 'douyin', 'https://www.douyin.com/video/7612227309759646986', '2026-03-01', 359000, 12.0, '', '', '', ?),
                  ('今天刚发的新对标', 'dontbesilent', 'douyin', 'https://www.douyin.com/video/7712227309759646986', ?, 8800, 4.2, '', '', '', ?)""",
        (ts, today_s, ts),
    )
    conn.commit()

    monkeypatch.setattr(
        benchmarks,
        "fetch_url_transcript",
        lambda url, cfg=None: {"title": "今天刚发的新对标", "author": "dontbesilent", "url": url, "transcript": "这是完整转写逐字稿示例。"},
    )
    from park_studio import ai as ai_mod
    monkeypatch.setattr(
        ai_mod,
        "run_prompt",
        lambda prompt, cfg=None: {
            "text": '{"mainline":"测试主线结论","why_hit":["反差强"],"hooks":["开头1"],"my_angle":"结合我方切入"}',
            "backend": "mock",
            "model": "mock-1",
        },
    )

    res = benchmarks.auto_teardown_recent_benchmarks(conn, lookback_days=7, max_per_run=5)
    assert res["candidates"] == 1
    assert res["processedCount"] == 1
    assert res["processed"][0]["title"] == "今天刚发的新对标"
    assert res["processed"][0]["transcribed"] is True

    # 验证原地更新：总条数仍是 2（没插重复行），且保留了真实点赞 8800、倍数 4.2 与逐字稿
    assert conn.execute("SELECT COUNT(*) FROM benchmark_items").fetchone()[0] == 2
    row_new = conn.execute("SELECT published, likes, multiple, mainline, body FROM benchmark_items WHERE title='今天刚发的新对标'").fetchone()
    assert row_new["published"] == today_s and row_new["likes"] == 8800 and row_new["multiple"] == 4.2
    assert row_new["mainline"] == "测试主线结论" and "这是完整转写逐字稿示例" in row_new["body"]
    # 老视频保持未自动拆解
    row_old = conn.execute("SELECT mainline FROM benchmark_items WHERE title='半年前置顶老视频'").fetchone()
    assert row_old["mainline"] == ""
    conn.close()
