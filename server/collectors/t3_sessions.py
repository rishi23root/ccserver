from __future__ import annotations

import sqlite3
from collections import defaultdict
from datetime import datetime, timedelta
from typing import Any

from server.config import IST, T3_SQLITE_PATH


def _iso_to_ist_day(iso_str: str | None) -> str | None:
    if not iso_str:
        return None
    try:
        dt = datetime.fromisoformat(iso_str.replace("Z", "+00:00"))
        return dt.astimezone(IST).strftime("%Y-%m-%d")
    except Exception:
        return None


def _is_subagent_thread(thread_id: str) -> bool:
    return thread_id.startswith("thread:subagent:") or thread_id.startswith("thread:delegated-task:")


def collect_sessions(days: int = 30) -> dict[str, Any]:
    if not T3_SQLITE_PATH.exists():
        raise RuntimeError(f"T3 Code database not found at {T3_SQLITE_PATH}")

    uri = f"file:{T3_SQLITE_PATH}?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=3.0)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA busy_timeout = 2000")

        now_ist = datetime.now(IST)
        today_str = now_ist.strftime("%Y-%m-%d")
        d7_str = (now_ist - timedelta(days=6)).strftime("%Y-%m-%d")
        win_cutoff = (now_ist - timedelta(days=days - 1)).strftime("%Y-%m-%d") if days > 0 else None

        # Threads
        total_threads = 0
        top_level_threads = 0
        subagent_threads = 0
        today_threads = 0
        d7_threads = 0
        threads_by_provider: dict[str, int] = defaultdict(int)
        daily_threads: dict[str, int] = defaultdict(int)
        daily_top_threads: dict[str, int] = defaultdict(int)

        for row in conn.execute(
            "SELECT thread_id, default_provider, created_at FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL"
        ):
            tid = row["thread_id"] or ""
            prov = row["default_provider"] or "unknown"
            day = _iso_to_ist_day(row["created_at"])
            total_threads += 1
            if win_cutoff is None or (day and day >= win_cutoff):
                threads_by_provider[prov] += 1
            is_sub = _is_subagent_thread(tid)
            if is_sub:
                subagent_threads += 1
            else:
                top_level_threads += 1
            if day:
                daily_threads[day] += 1
                if not is_sub:
                    daily_top_threads[day] += 1
                if day == today_str:
                    today_threads += 1
                if day >= d7_str:
                    d7_threads += 1

        # Provider sessions (use updated_at for daily bucket since table has updated_at)
        total_sessions = 0
        today_sessions = 0
        d7_sessions = 0
        sessions_by_provider: dict[str, int] = defaultdict(int)
        daily_sessions: dict[str, int] = defaultdict(int)
        for row in conn.execute(
            "SELECT provider, updated_at FROM orchestration_v2_projection_provider_sessions"
        ):
            prov = row["provider"] or "unknown"
            day = _iso_to_ist_day(row["updated_at"])
            total_sessions += 1
            sessions_by_provider[prov] += 1
            if day:
                daily_sessions[day] += 1
                if day == today_str:
                    today_sessions += 1
                if day >= d7_str:
                    d7_sessions += 1

        # Runs
        total_runs = 0
        today_runs = 0
        active_runs = 0
        runs_by_status: dict[str, int] = defaultdict(int)
        daily_runs: dict[str, int] = defaultdict(int)
        for row in conn.execute(
            "SELECT status, requested_at FROM orchestration_v2_projection_runs"
        ):
            st = row["status"] or "unknown"
            day = _iso_to_ist_day(row["requested_at"])
            total_runs += 1
            runs_by_status[st] += 1
            if st in ("running", "queued", "preparing", "starting", "waiting"):
                active_runs += 1
            if day:
                daily_runs[day] += 1
                if day == today_str:
                    today_runs += 1

        # Sub-agents
        total_subagents = 0
        today_subagents = 0
        d7_subagents = 0
        subagents_by_provider: dict[str, int] = defaultdict(int)
        subagents_by_origin: dict[str, int] = defaultdict(int)
        daily_subagents: dict[str, int] = defaultdict(int)
        for row in conn.execute(
            "SELECT provider, origin, started_at, updated_at FROM orchestration_v2_projection_subagents"
        ):
            prov = row["provider"] or "unknown"
            origin = row["origin"] or "unknown"
            day = _iso_to_ist_day(row["started_at"] or row["updated_at"])
            total_subagents += 1
            subagents_by_provider[prov] += 1
            subagents_by_origin[origin] += 1
            if day:
                daily_subagents[day] += 1
                if day == today_str:
                    today_subagents += 1
                if day >= d7_str:
                    d7_subagents += 1

        # Build contiguous daily series
        all_days = set(daily_threads) | set(daily_sessions) | set(daily_subagents) | set(daily_runs)
        if days > 0:
            day_keys = [
                (now_ist - timedelta(days=i)).strftime("%Y-%m-%d")
                for i in range(days - 1, -1, -1)
            ]
        elif all_days:
            start_dt = datetime.strptime(min(all_days), "%Y-%m-%d")
            end_dt = datetime.strptime(today_str, "%Y-%m-%d")
            span = max(1, (end_dt - start_dt).days + 1)
            day_keys = [(start_dt + timedelta(days=i)).strftime("%Y-%m-%d") for i in range(span)]
        else:
            day_keys = [today_str]

        daily_series = [
            {
                "date": d,
                "threads": daily_threads.get(d, 0),
                "topThreads": daily_top_threads.get(d, 0),
                "sessions": daily_sessions.get(d, 0),
                "subagents": daily_subagents.get(d, 0),
                "runs": daily_runs.get(d, 0),
            }
            for d in day_keys
        ]

        leverage = round(total_subagents / top_level_threads, 2) if top_level_threads else 0.0
        win_threads = sum(pt["threads"] for pt in daily_series)
        win_top_threads = sum(pt["topThreads"] for pt in daily_series)
        win_sessions = sum(pt["sessions"] for pt in daily_series)
        win_subagents = sum(pt["subagents"] for pt in daily_series)
        win_runs = sum(pt["runs"] for pt in daily_series)
        win_leverage = round(win_subagents / win_top_threads, 2) if win_top_threads else leverage

        return {
            "summary": {
                "totalThreads": total_threads,
                "topLevelThreads": top_level_threads,
                "subagentThreads": subagent_threads,
                "todayThreads": today_threads,
                "d7Threads": d7_threads,
                "windowThreads": win_threads,
                "totalSessions": total_sessions,
                "todaySessions": today_sessions,
                "d7Sessions": d7_sessions,
                "windowSessions": win_sessions,
                "totalSubagents": total_subagents,
                "todaySubagents": today_subagents,
                "d7Subagents": d7_subagents,
                "windowSubagents": win_subagents,
                "totalRuns": total_runs,
                "todayRuns": today_runs,
                "windowRuns": win_runs,
                "activeRuns": active_runs,
                "orchestrationLeverage": win_leverage,
            },
            "byProvider": {
                "threads": dict(sorted(threads_by_provider.items(), key=lambda kv: kv[1], reverse=True)),
                "sessions": dict(sorted(sessions_by_provider.items(), key=lambda kv: kv[1], reverse=True)),
                "subagents": dict(sorted(subagents_by_provider.items(), key=lambda kv: kv[1], reverse=True)),
            },
            "subagentsByOrigin": dict(subagents_by_origin),
            "runsByStatus": dict(runs_by_status),
            "daily": daily_series,
        }
    finally:
        conn.close()
