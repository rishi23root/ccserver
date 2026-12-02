from __future__ import annotations

import json
import sqlite3
from collections import defaultdict
from datetime import datetime, timedelta
from typing import Any

from server.config import IST, T3_SQLITE_PATH, T3_USERDATA_DIR


def _load_t3_cursor_history(before_day: str) -> tuple[dict[str, int], dict[str, int]]:
    """Backfill historical Cursor sessions & sub-agents from T3's synced Cursor cache
    strictly for dates before T3 SQLite's earliest day (avoids any double-counting).

    Returns (daily_sessions, daily_subagents).
    """
    candidates = sorted(T3_USERDATA_DIR.glob("usage-cursor-account-cache-v*.json"))
    if not candidates:
        return {}, {}
    try:
        raw = json.loads(candidates[-1].read_text(encoding="utf-8"))
    except Exception:
        return {}, {}

    strings = raw.get("strings") or []
    accounts = raw.get("accounts") or {}
    sess_first: dict[str, str] = {}
    sub_first: dict[str, str] = {}

    for acc in accounts.values():
        for rec in acc.get("records") or []:
            if not isinstance(rec, list) or len(rec) < 3:
                continue
            ts_ms = rec[0]
            if not isinstance(ts_ms, (int, float)) or ts_ms <= 0:
                continue
            day = datetime.fromtimestamp(ts_ms / 1000.0, IST).strftime("%Y-%m-%d")
            if day >= before_day:
                continue
            s_idx = rec[2]
            sid = strings[s_idx] if isinstance(s_idx, int) and 0 <= s_idx < len(strings) else ""
            if not sid or sid == "unknown":
                continue
            bucket = sub_first if (sid.startswith("sand-subagent") or "subagent" in sid) else sess_first
            if sid not in bucket or day < bucket[sid]:
                bucket[sid] = day

    daily_sess: dict[str, int] = defaultdict(int)
    daily_sub: dict[str, int] = defaultdict(int)
    for d in sess_first.values():
        daily_sess[d] += 1
    for d in sub_first.values():
        daily_sub[d] += 1
    return dict(daily_sess), dict(daily_sub)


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
        conn.execute("PRAGMA query_only = ON")

        now_ist = datetime.now(IST)
        today_str = now_ist.strftime("%Y-%m-%d")
        d7_str = (now_ist - timedelta(days=6)).strftime("%Y-%m-%d")
        win_cutoff = (now_ist - timedelta(days=days - 1)).strftime("%Y-%m-%d") if days > 0 else None

        # Project lookup map
        project_names: dict[str, str] = {}
        try:
            for row in conn.execute("SELECT project_id, title FROM projection_projects WHERE deleted_at IS NULL"):
                project_names[row["project_id"]] = row["title"] or row["project_id"]
        except sqlite3.Error:
            pass

        # Threads
        total_threads = 0
        top_level_threads = 0
        subagent_threads = 0
        today_threads = 0
        d7_threads = 0
        threads_by_provider: dict[str, int] = defaultdict(int)
        daily_threads: dict[str, int] = defaultdict(int)
        daily_top_threads: dict[str, int] = defaultdict(int)
        thread_project: dict[str, str] = {}
        project_stats: dict[str, dict[str, int]] = defaultdict(lambda: {"threads": 0, "runs": 0, "subagents": 0})

        for row in conn.execute(
            "SELECT thread_id, project_id, default_provider, created_at FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL"
        ):
            tid = row["thread_id"] or ""
            pid = row["project_id"] or ""
            pname = project_names.get(pid, "Other") if pid else "Other"
            thread_project[tid] = pname
            prov = row["default_provider"] or "unknown"
            day = _iso_to_ist_day(row["created_at"])
            total_threads += 1
            is_sub = _is_subagent_thread(tid)
            if is_sub:
                subagent_threads += 1
            else:
                top_level_threads += 1
            in_win = win_cutoff is None or (day is not None and day >= win_cutoff)
            if in_win:
                threads_by_provider[prov] += 1
                if not is_sub:
                    project_stats[pname]["threads"] += 1
            if day:
                daily_threads[day] += 1
                if not is_sub:
                    daily_top_threads[day] += 1
                if day == today_str:
                    today_threads += 1
                if day >= d7_str:
                    d7_threads += 1

        # Provider sessions (live/warm vs stopped)
        total_sessions = 0
        today_sessions = 0
        d7_sessions = 0
        warm_sessions = 0
        sessions_by_provider: dict[str, int] = defaultdict(int)
        daily_sessions: dict[str, int] = defaultdict(int)
        for row in conn.execute(
            "SELECT provider, status, updated_at FROM orchestration_v2_projection_provider_sessions"
        ):
            prov = row["provider"] or "unknown"
            st = row["status"] or ""
            day = _iso_to_ist_day(row["updated_at"])
            total_sessions += 1
            if st == "ready":
                warm_sessions += 1
            if win_cutoff is None or (day is not None and day >= win_cutoff):
                sessions_by_provider[prov] += 1
            if day:
                daily_sessions[day] += 1
                if day == today_str:
                    today_sessions += 1
                if day >= d7_str:
                    d7_sessions += 1

        # Runs (with duration & success rate)
        total_runs = 0
        today_runs = 0
        active_runs = 0
        win_completed_runs = 0
        win_terminal_runs = 0
        win_dur_sum = 0.0
        win_dur_cnt = 0
        runs_by_status: dict[str, int] = defaultdict(int)
        daily_runs: dict[str, int] = defaultdict(int)

        for row in conn.execute(
            """
            SELECT thread_id, status, requested_at, completed_at,
                   CASE WHEN completed_at IS NOT NULL AND requested_at IS NOT NULL
                        THEN (julianday(completed_at) - julianday(requested_at)) * 86400.0
                        ELSE NULL END AS dur_sec
            FROM orchestration_v2_projection_runs
            """
        ):
            st = row["status"] or "unknown"
            day = _iso_to_ist_day(row["requested_at"])
            total_runs += 1
            runs_by_status[st] += 1
            if st in ("running", "queued", "preparing", "starting", "waiting"):
                active_runs += 1
            in_win = win_cutoff is None or (day is not None and day >= win_cutoff)
            if in_win:
                pname = thread_project.get(row["thread_id"] or "", "Other")
                project_stats[pname]["runs"] += 1
                if st in ("completed", "failed", "interrupted", "cancelled", "rolled_back"):
                    win_terminal_runs += 1
                    if st == "completed":
                        win_completed_runs += 1
                dur = row["dur_sec"]
                if st == "completed" and dur is not None and 0 <= dur <= 7200:
                    win_dur_sum += float(dur)
                    win_dur_cnt += 1
            if day:
                daily_runs[day] += 1
                if day == today_str:
                    today_runs += 1

        # Sub-agents (provider scorecard: completed/failed/origin/avg duration)
        total_subagents = 0
        today_subagents = 0
        d7_subagents = 0
        subagents_by_provider: dict[str, int] = defaultdict(int)
        subagents_by_origin: dict[str, int] = defaultdict(int)
        daily_subagents: dict[str, int] = defaultdict(int)
        scorecard: dict[str, dict[str, Any]] = defaultdict(
            lambda: {
                "total": 0,
                "completed": 0,
                "failed": 0,
                "interrupted": 0,
                "appOwned": 0,
                "native": 0,
                "durSum": 0.0,
                "durCnt": 0,
            }
        )

        for row in conn.execute(
            """
            SELECT thread_id, provider, origin, status, started_at, updated_at,
                   CASE WHEN completed_at IS NOT NULL AND started_at IS NOT NULL
                        THEN (julianday(completed_at) - julianday(started_at)) * 86400.0
                        ELSE NULL END AS dur_sec
            FROM orchestration_v2_projection_subagents
            """
        ):
            prov = row["provider"] or "unknown"
            origin = row["origin"] or "unknown"
            st = row["status"] or "unknown"
            day = _iso_to_ist_day(row["started_at"] or row["updated_at"])
            total_subagents += 1
            in_win = win_cutoff is None or (day is not None and day >= win_cutoff)
            if in_win:
                subagents_by_provider[prov] += 1
                subagents_by_origin[origin] += 1
                pname = thread_project.get(row["thread_id"] or "", "Other")
                project_stats[pname]["subagents"] += 1
                sc = scorecard[prov]
                sc["total"] += 1
                if st == "completed":
                    sc["completed"] += 1
                elif st == "failed":
                    sc["failed"] += 1
                elif st in ("interrupted", "cancelled"):
                    sc["interrupted"] += 1
                if origin == "app_owned":
                    sc["appOwned"] += 1
                elif origin == "provider_native":
                    sc["native"] += 1
                dur = row["dur_sec"]
                if st == "completed" and dur is not None and 0 <= dur <= 7200:
                    sc["durSum"] += float(dur)
                    sc["durCnt"] += 1
            if day:
                daily_subagents[day] += 1
                if day == today_str:
                    today_subagents += 1
                if day >= d7_str:
                    d7_subagents += 1

        # Pending runtime requests (approvals / user input)
        pending_approvals: list[dict[str, Any]] = []
        try:
            for row in conn.execute(
                "SELECT kind, COUNT(*) AS cnt FROM orchestration_v2_projection_runtime_requests WHERE status = 'pending' GROUP BY kind"
            ):
                pending_approvals.append({"kind": row["kind"], "count": int(row["cnt"])})
        except sqlite3.Error:
            pass
        pending_total = sum(p["count"] for p in pending_approvals)

        # Backfill pre-SQLite Cursor cloud sessions & sub-agents from T3's synced Cursor cache
        sqlite_days = set(daily_threads) | set(daily_sessions) | set(daily_subagents) | set(daily_runs)
        earliest_sqlite_day = min(sqlite_days) if sqlite_days else today_str
        cur_hist_sess, cur_hist_sub = _load_t3_cursor_history(earliest_sqlite_day)
        for d, cnt in cur_hist_sess.items():
            daily_sessions[d] += cnt
            daily_threads[d] += cnt
            daily_top_threads[d] += cnt
            total_sessions += cnt
            total_threads += cnt
            top_level_threads += cnt
            if win_cutoff is None or d >= win_cutoff:
                sessions_by_provider["cursor"] += cnt
                threads_by_provider["cursor"] += cnt
        for d, cnt in cur_hist_sub.items():
            daily_subagents[d] += cnt
            daily_threads[d] += cnt
            total_subagents += cnt
            total_threads += cnt
            subagent_threads += cnt
            if win_cutoff is None or d >= win_cutoff:
                subagents_by_provider["cursor"] += cnt
                threads_by_provider["cursor"] += cnt
                sc = scorecard["cursor"]
                sc["total"] += cnt
                sc["completed"] += cnt
                sc["native"] += cnt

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
        run_success_pct = round((win_completed_runs / win_terminal_runs) * 100, 1) if win_terminal_runs else 100.0
        avg_run_sec = round(win_dur_sum / win_dur_cnt, 1) if win_dur_cnt else 0.0

        provider_scorecard = sorted(
            [
                {
                    "provider": prov,
                    "total": v["total"],
                    "completed": v["completed"],
                    "failed": v["failed"],
                    "interrupted": v["interrupted"],
                    "appOwned": v["appOwned"],
                    "native": v["native"],
                    "successPct": round((v["completed"] / (v["completed"] + v["failed"])) * 100, 1)
                    if (v["completed"] + v["failed"]) > 0
                    else 100.0,
                    "avgSec": round(v["durSum"] / v["durCnt"], 1) if v["durCnt"] > 0 else 0.0,
                }
                for prov, v in scorecard.items()
            ],
            key=lambda x: x["total"],
            reverse=True,
        )

        top_projects = sorted(
            [
                {
                    "project": name,
                    "threads": st["threads"],
                    "runs": st["runs"],
                    "subagents": st["subagents"],
                }
                for name, st in project_stats.items()
                if (st["runs"] > 0 or st["subagents"] > 0) and name != "Other"
            ],
            key=lambda x: (x["runs"], x["subagents"]),
            reverse=True,
        )[:7]

        risks: list[dict[str, Any]] = []
        if pending_total > 0:
            kinds = ", ".join(f"{p['count']} {p['kind']}" for p in pending_approvals)
            risks.append(
                {
                    "source": "T3 Approvals",
                    "level": "medium",
                    "message": f"{pending_total} pending ({kinds})",
                    "target": "sessions",
                }
            )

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
                "warmSessions": warm_sessions,
                "totalSubagents": total_subagents,
                "todaySubagents": today_subagents,
                "d7Subagents": d7_subagents,
                "windowSubagents": win_subagents,
                "totalRuns": total_runs,
                "todayRuns": today_runs,
                "windowRuns": win_runs,
                "activeRuns": active_runs,
                "runSuccessPct": run_success_pct,
                "avgRunSec": avg_run_sec,
                "pendingApprovals": pending_total,
                "orchestrationLeverage": win_leverage,
            },
            "byProvider": {
                "threads": dict(sorted(threads_by_provider.items(), key=lambda kv: kv[1], reverse=True)),
                "sessions": dict(sorted(sessions_by_provider.items(), key=lambda kv: kv[1], reverse=True)),
                "subagents": dict(sorted(subagents_by_provider.items(), key=lambda kv: kv[1], reverse=True)),
            },
            "providerScorecard": provider_scorecard,
            "topProjects": top_projects,
            "subagentsByOrigin": dict(subagents_by_origin),
            "runsByStatus": dict(runs_by_status),
            "daily": daily_series,
            "risks": risks,
        }
    finally:
        conn.close()
