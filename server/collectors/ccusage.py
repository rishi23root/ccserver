from __future__ import annotations

import glob
import json
import os
import shutil
import subprocess
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from server.config import HOME, IST, T3_USERDATA_DIR


def _load_t3_cursor_usage() -> dict[str, dict[str, Any]]:
    """Read T3 Code's synced Cursor account usage cache (usage-cursor-account-cache-v*.json).

    Returns { "YYYY-MM-DD": { "tokens": int, "cost": float, "models": { model: { "tokens": int, "cost": float } } } }.
    """
    candidates = sorted(T3_USERDATA_DIR.glob("usage-cursor-account-cache-v*.json"))
    if not candidates:
        return {}
    path = candidates[-1]
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}

    strings = raw.get("strings") or []
    accounts = raw.get("accounts") or {}
    by_day: dict[str, dict[str, Any]] = {}
    seen_ids: set[str] = set()

    for acc in accounts.values():
        for rec in acc.get("records") or []:
            if not isinstance(rec, list) or len(rec) < 8:
                continue
            eid = rec[8] if len(rec) > 8 and isinstance(rec[8], str) else None
            if eid:
                if eid in seen_ids:
                    continue
                seen_ids.add(eid)
            ts_ms = rec[0]
            if not isinstance(ts_ms, (int, float)) or ts_ms <= 0:
                continue
            day = datetime.fromtimestamp(ts_ms / 1000.0, IST).strftime("%Y-%m-%d")
            m_idx = rec[1]
            mname = strings[m_idx] if isinstance(m_idx, int) and 0 <= m_idx < len(strings) else "cursor-unknown"
            toks = int(rec[3] or 0) + int(rec[4] or 0) + int(rec[5] or 0) + int(rec[6] or 0)
            cost = float(rec[7] or 0.0)

            d = by_day.setdefault(day, {"tokens": 0, "cost": 0.0, "models": {}})
            d["tokens"] += toks
            d["cost"] += cost
            dm = d["models"].setdefault(mname, {"tokens": 0, "cost": 0.0})
            dm["tokens"] += toks
            dm["cost"] += cost

    for d in by_day.values():
        d["cost"] = round(d["cost"], 4)
        for dm in d["models"].values():
            dm["cost"] = round(dm["cost"], 4)
    return by_day


def _detect_antigravity_dirs() -> str | None:
    patterns = [
        str(HOME / ".t3" / "userdata" / "providers" / "antigravity" / "*" / "antigravity-acp"),
        str(HOME / ".gemini" / "antigravity*"),
        str(HOME / ".config" / "antigravity"),
    ]
    found: list[str] = []
    for pat in patterns:
        for p in sorted(glob.glob(pat)):
            if Path(p).is_dir():
                found.append(p)
    return ",".join(found) if found else None


def _find_ccusage_bin() -> str:
    found = shutil.which("ccusage")
    if found:
        return found
    nvm_matches = sorted(glob.glob(str(HOME / ".nvm" / "versions" / "node" / "*" / "bin" / "ccusage")))
    if nvm_matches:
        return nvm_matches[-1]
    raise RuntimeError("ccusage binary not found on PATH; install it with: npm install -g ccusage")


def collect_ccusage() -> dict[str, Any]:
    ccusage_bin = _find_ccusage_bin()
    env = os.environ.copy()
    if not env.get("ANTIGRAVITY_DATA_DIR"):
        ag_dirs = _detect_antigravity_dirs()
        if ag_dirs:
            env["ANTIGRAVITY_DATA_DIR"] = ag_dirs

    # Ensure node directory is on PATH if ccusage came from nvm
    bin_dir = str(Path(ccusage_bin).parent)
    if bin_dir not in env.get("PATH", ""):
        env["PATH"] = f"{bin_dir}:{env.get('PATH', '')}"

    res = subprocess.run(
        [ccusage_bin, "daily", "--json", "--by-agent"],
        capture_output=True,
        text=True,
        env=env,
        timeout=45,
        check=False,
    )
    if res.returncode != 0:
        err = (res.stderr or res.stdout or "").strip()[:300]
        raise RuntimeError(f"ccusage exited {res.returncode}: {err}")

    raw = json.loads(res.stdout)
    daily_rows = raw.get("daily") or []

    now_ist = datetime.now(IST)
    today_str = now_ist.strftime("%Y-%m-%d")
    d7_str = (now_ist - timedelta(days=6)).strftime("%Y-%m-%d")
    d30_str = (now_ist - timedelta(days=29)).strftime("%Y-%m-%d")

    provider_stats: dict[str, dict[str, Any]] = {}
    model_stats: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"tokens": 0, "cost": 0.0, "agentCost": defaultdict(float)}
    )
    daily_by_date: dict[str, dict[str, Any]] = {}
    all_providers: set[str] = set()

    def _add_provider_day(period: str, name: str, toks: int, cost: float, models: dict[str, dict[str, Any]]) -> None:
        all_providers.add(name)
        st = provider_stats.setdefault(
            name,
            {
                "provider": name,
                "today": {"tokens": 0, "cost": 0.0},
                "d7": {"tokens": 0, "cost": 0.0},
                "d30": {"tokens": 0, "cost": 0.0},
                "all": {"tokens": 0, "cost": 0.0},
                "since": period,
            },
        )
        if period < st["since"]:
            st["since"] = period
        st["all"]["tokens"] += toks
        st["all"]["cost"] += cost
        if period >= d30_str:
            st["d30"]["tokens"] += toks
            st["d30"]["cost"] += cost
        if period >= d7_str:
            st["d7"]["tokens"] += toks
            st["d7"]["cost"] += cost
        if period == today_str:
            st["today"]["tokens"] += toks
            st["today"]["cost"] += cost

        day_rec = daily_by_date.setdefault(
            period,
            {"date": period, "totalTokens": 0, "totalCost": 0.0, "byProvider": {}},
        )
        day_rec["totalTokens"] += toks
        day_rec["totalCost"] += cost
        day_prov = day_rec["byProvider"].setdefault(name, {"tokens": 0, "cost": 0.0, "models": {}})
        day_prov["tokens"] += toks
        day_prov["cost"] = round(day_prov["cost"] + cost, 4)

        for mname, mv in models.items():
            mtoks = int(mv.get("tokens") or 0)
            mcost = float(mv.get("cost") or 0.0)
            model_stats[mname]["tokens"] += mtoks
            model_stats[mname]["cost"] += mcost
            model_stats[mname]["agentCost"][name] += mcost if mcost > 0 else mtoks * 1e-9
            dm = day_prov["models"].setdefault(mname, {"tokens": 0, "cost": 0.0})
            dm["tokens"] += mtoks
            dm["cost"] = round(dm["cost"] + mcost, 4)

    for row in daily_rows:
        period = row.get("period") or row.get("date")
        if not period:
            continue
        for ag in row.get("agents") or []:
            name = ag.get("agent") or "unknown"
            toks = int(ag.get("totalTokens") or 0)
            cost = float(ag.get("totalCost") or 0.0)
            models_map: dict[str, dict[str, Any]] = {}
            for mb in ag.get("modelBreakdowns") or []:
                mname = mb.get("modelName") or "unknown"
                mtoks = (
                    int(mb.get("inputTokens") or 0)
                    + int(mb.get("outputTokens") or 0)
                    + int(mb.get("cacheCreationTokens") or 0)
                    + int(mb.get("cacheReadTokens") or 0)
                )
                mcost = float(mb.get("cost") or 0.0)
                dm = models_map.setdefault(mname, {"tokens": 0, "cost": 0.0})
                dm["tokens"] += mtoks
                dm["cost"] += mcost
            _add_provider_day(period, name, toks, cost, models_map)

    # Merge T3 Code's synced Cursor usage cache (fills 90+ days of Cursor spend & tokens)
    t3_cursor = _load_t3_cursor_usage()
    for period, cvals in t3_cursor.items():
        _add_provider_day(period, "cursor", cvals["tokens"], cvals["cost"], cvals["models"])

    daily_series = sorted(daily_by_date.values(), key=lambda x: x["date"])
    for d in daily_series:
        d["totalCost"] = round(d["totalCost"], 4)

    providers_list = sorted(provider_stats.values(), key=lambda x: x["all"]["cost"], reverse=True)
    totals = {
        "today": {"tokens": 0, "cost": 0.0},
        "d7": {"tokens": 0, "cost": 0.0},
        "d30": {"tokens": 0, "cost": 0.0},
        "all": {"tokens": 0, "cost": 0.0},
    }
    for p in providers_list:
        for k in ("today", "d7", "d30", "all"):
            totals[k]["tokens"] += p[k]["tokens"]
            totals[k]["cost"] += p[k]["cost"]
            p[k]["cost"] = round(p[k]["cost"], 2)
    for k in ("today", "d7", "d30", "all"):
        totals[k]["cost"] = round(totals[k]["cost"], 2)

    top_models = sorted(
        [
            {
                "model": m,
                "agent": max(v["agentCost"].items(), key=lambda kv: kv[1])[0] if v["agentCost"] else "unknown",
                "tokens": v["tokens"],
                "cost": round(v["cost"], 2),
            }
            for m, v in model_stats.items()
        ],
        key=lambda x: (x["cost"], x["tokens"]),
        reverse=True,
    )[:8]

    return {
        "providers": providers_list,
        "providerOrder": [p["provider"] for p in providers_list],
        "totals": totals,
        "daily": daily_series,
        "topModels": top_models,
        "note": (
            "ccusage + T3 Cursor cache · API-equivalent estimate; unpriced models count as $0."
            if t3_cursor
            else "API-equivalent estimate; models without pricing count as $0."
        ),
    }
