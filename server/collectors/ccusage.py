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

from server.config import HOME, IST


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
    raise RuntimeError("ccusage binary not found on PATH")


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
    daily_series: list[dict[str, Any]] = []
    all_providers: set[str] = set()

    for row in daily_rows:
        period = row.get("period") or row.get("date")
        if not period:
            continue
        day_agents: dict[str, dict[str, Any]] = {}
        day_tokens = 0
        day_cost = 0.0

        for ag in row.get("agents") or []:
            name = ag.get("agent") or "unknown"
            all_providers.add(name)
            toks = int(ag.get("totalTokens") or 0)
            cost = float(ag.get("totalCost") or 0.0)
            day_tokens += toks
            day_cost += cost
            day_agents[name] = {"tokens": toks, "cost": round(cost, 4)}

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

            for mb in ag.get("modelBreakdowns") or []:
                mname = mb.get("modelName") or "unknown"
                mtoks = (
                    int(mb.get("inputTokens") or 0)
                    + int(mb.get("outputTokens") or 0)
                    + int(mb.get("cacheCreationTokens") or 0)
                    + int(mb.get("cacheReadTokens") or 0)
                )
                mcost = float(mb.get("cost") or 0.0)
                model_stats[mname]["tokens"] += mtoks
                model_stats[mname]["cost"] += mcost
                model_stats[mname]["agentCost"][name] += mcost if mcost > 0 else mtoks * 1e-9
                day_models = day_agents[name].setdefault("models", {})
                dm = day_models.setdefault(mname, {"tokens": 0, "cost": 0.0})
                dm["tokens"] += mtoks
                dm["cost"] = round(dm["cost"] + mcost, 4)

        daily_series.append(
            {
                "date": period,
                "totalTokens": day_tokens,
                "totalCost": round(day_cost, 4),
                "byProvider": day_agents,
            }
        )

    daily_series.sort(key=lambda x: x["date"])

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
        "note": "API-equivalent estimate; models without pricing count as $0.",
    }
