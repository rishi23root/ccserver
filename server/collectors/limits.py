from __future__ import annotations

import concurrent.futures
import json
import math
import os
import shutil
import subprocess
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from server.cache import OnDemandCache
from server.config import (
    CLAUDE_CREDS_PATH,
    CODEX_AUTH_PATH,
    CURSOR_AUTH_PATH,
    CURSOR_CLI_CONFIG_PATH,
    HOME,
    T3_USERDATA_DIR,
    TTL_LIMITS_AGY,
    TTL_LIMITS_CLAUDE,
    TTL_LIMITS_CODEX,
    TTL_LIMITS_CURSOR,
)


class RateLimitError(RuntimeError):
    def __init__(self, message: str, retry_after: float | None = None) -> None:
        super().__init__(message)
        self.retry_after = retry_after


def _parse_iso(ts: str | None) -> float | None:
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        if dt.year <= 1971:
            return None
        return dt.timestamp()
    except Exception:
        return None


def _compute_pace(reset_ts: float | None, window_seconds: float | None, used_pct: float) -> dict[str, Any] | None:
    if not reset_ts or not window_seconds or window_seconds <= 0:
        return None
    now = time.time()
    remaining_secs = max(0.0, reset_ts - now)
    elapsed_secs = max(0.0, window_seconds - remaining_secs)
    expected_used_pct = round(min(100.0, max(0.0, (elapsed_secs / window_seconds) * 100.0)), 1)
    expected_remaining_pct = round(100.0 - expected_used_pct, 1)
    delta = round(used_pct - expected_used_pct, 1)
    status = "ahead" if delta > 12 else ("under" if delta < -12 else "on_pace")
    return {
        "expectedUsedPct": expected_used_pct,
        "expectedRemainingPct": expected_remaining_pct,
        "deltaPct": delta,
        "status": status,
    }


def _format_reset_in(reset_ts: float | None) -> str | None:
    if not reset_ts:
        return None
    secs = int(reset_ts - time.time())
    if secs <= 0:
        return "now"
    days, rem = divmod(secs, 86400)
    hours, rem = divmod(rem, 3600)
    mins, _ = divmod(rem, 60)
    if days > 0:
        return f"{days}d {hours}h"
    if hours > 0:
        return f"{hours}h {mins}m"
    return f"{mins}m"


def _find_t3_antigravity_bin() -> Path | None:
    roots = [T3_USERDATA_DIR.parent / "tools" / "antigravity-acp"]
    default_root = HOME / ".t3" / "tools" / "antigravity-acp"
    if default_root not in roots:
        roots.append(default_root)

    bin_names = ("antigravity", "antigravity.exe")
    fallback_bins: list[tuple[float, Path]] = []

    for root in roots:
        if not root.is_dir():
            continue
        try:
            platform_dirs = sorted(p for p in root.iterdir() if p.is_dir())
        except OSError:
            continue

        for pdir in platform_dirs:
            active_path = pdir / "active.json"
            if active_path.is_file():
                try:
                    active = json.loads(active_path.read_text(encoding="utf-8"))
                    release_id = active.get("releaseId")
                    if isinstance(release_id, str) and release_id:
                        for name in bin_names:
                            cand = pdir / "versions" / release_id / name
                            if cand.is_file() and os.access(cand, os.X_OK):
                                return cand
                except Exception:
                    pass

            versions_dir = pdir / "versions"
            if not versions_dir.is_dir():
                continue
            try:
                ver_dirs = list(versions_dir.iterdir())
            except OSError:
                continue
            for vdir in ver_dirs:
                if not vdir.is_dir():
                    continue
                for name in bin_names:
                    cand = vdir / name
                    if cand.is_file() and os.access(cand, os.X_OK):
                        try:
                            fallback_bins.append((cand.stat().st_mtime, cand))
                        except OSError:
                            pass

    if fallback_bins:
        fallback_bins.sort(key=lambda item: item[0], reverse=True)
        return fallback_bins[0][1]
    return None


def _find_t3_antigravity_usage_home() -> Path | None:
    providers_dir = T3_USERDATA_DIR / "providers" / "antigravity"
    if not providers_dir.is_dir():
        return None

    candidates: list[tuple[int, float, Path]] = []
    try:
        profile_dirs = list(providers_dir.iterdir())
    except OSError:
        return None

    for profile_dir in profile_dirs:
        if not profile_dir.is_dir():
            continue
        usage_home = profile_dir / "usage-home"
        if not usage_home.is_dir():
            continue
        token_path = usage_home / ".gemini" / "antigravity-cli" / "antigravity-oauth-token"
        if token_path.is_file():
            try:
                candidates.append((1, token_path.stat().st_mtime, usage_home))
                continue
            except OSError:
                pass
        gemini_dir = usage_home / ".gemini"
        if gemini_dir.is_dir():
            try:
                candidates.append((0, gemini_dir.stat().st_mtime, usage_home))
            except OSError:
                pass

    if candidates:
        candidates.sort(key=lambda item: (item[0], item[1]), reverse=True)
        return candidates[0][2]
    return None


def _antigravity_cli_candidates() -> list[tuple[str, dict[str, str] | None, str]]:
    candidates: list[tuple[str, dict[str, str] | None, str]] = []

    agy_bin = shutil.which("agy")
    if not agy_bin:
        local_agy = HOME / ".local" / "bin" / "agy"
        if local_agy.is_file():
            agy_bin = str(local_agy)
    if agy_bin and os.path.exists(agy_bin):
        candidates.append((agy_bin, None, "agy --print /usage"))

    t3_bin = _find_t3_antigravity_bin()
    if t3_bin is not None:
        usage_home = _find_t3_antigravity_usage_home()
        env: dict[str, str] | None = None
        if usage_home is not None:
            env = os.environ.copy()
            env["HOME"] = str(usage_home)
        candidates.append((str(t3_bin), env, "t3 antigravity --print /usage"))

    return candidates


def _fetch_antigravity() -> dict[str, Any]:
    candidates = _antigravity_cli_candidates()
    if not candidates:
        raise RuntimeError("agy CLI not installed")

    payload: dict[str, Any] | None = None
    source = "agy --print /usage"
    last_err: str | None = None

    for cli_bin, env, cand_source in candidates:
        try:
            res = subprocess.run(
                [cli_bin, "--print", "/usage", "--output-format", "json", "--log-file", "/dev/null"],
                stdin=subprocess.DEVNULL,
                env=env,
                capture_output=True,
                text=True,
                timeout=20,
                check=False,
            )
        except (subprocess.TimeoutExpired, OSError) as exc:
            last_err = str(exc)
            continue

        if res.returncode != 0:
            err = (res.stderr or res.stdout or "").strip()[:200]
            last_err = f"agy exited {res.returncode}: {err}"
            continue

        try:
            parsed = json.loads(res.stdout)
        except json.JSONDecodeError as exc:
            last_err = f"agy returned invalid JSON: {exc}"
            continue
        if not isinstance(parsed, dict):
            last_err = "agy returned unexpected JSON payload"
            continue
        payload = parsed
        source = cand_source
        break

    if payload is None:
        raise RuntimeError(last_err or "agy CLI failed")

    groups_raw = ((payload.get("command") or {}).get("data") or {}).get("groups") or []
    groups: list[dict[str, Any]] = []
    for g in groups_raw:
        windows: list[dict[str, Any]] = []
        for b in g.get("buckets") or []:
            rem_frac = float(b.get("remaining_fraction", 1.0))
            remaining_pct = round(max(0.0, min(100.0, rem_frac * 100.0)), 1)
            used_pct = round(100.0 - remaining_pct, 1)
            window_kind = b.get("window", "")
            win_secs = 7 * 86400 if window_kind == "weekly" else (5 * 3600 if window_kind == "5h" else None)
            reset_ts = _parse_iso(b.get("reset_time"))
            windows.append(
                {
                    "id": b.get("id"),
                    "label": "Weekly" if window_kind == "weekly" else ("5-hour" if window_kind == "5h" else b.get("name")),
                    "window": window_kind,
                    "usedPct": used_pct,
                    "remainingPct": remaining_pct,
                    "resetAt": datetime.fromtimestamp(reset_ts, tz=timezone.utc).isoformat() if reset_ts else None,
                    "resetsIn": _format_reset_in(reset_ts),
                    "pace": _compute_pace(reset_ts, win_secs, used_pct),
                }
            )
        groups.append(
            {
                "name": g.get("name", "Antigravity"),
                "description": g.get("description", ""),
                "windows": windows,
            }
        )

    return {
        "id": "antigravity",
        "name": "Antigravity",
        "plan": "Google Antigravity",
        "source": source,
        "groups": groups,
    }


def _fetch_codex() -> dict[str, Any]:
    if not CODEX_AUTH_PATH.exists():
        raise RuntimeError("Codex auth not found")
    auth = json.loads(CODEX_AUTH_PATH.read_text(encoding="utf-8"))
    tokens = auth.get("tokens") or {}
    access_token = tokens.get("access_token")
    if not access_token:
        raise RuntimeError("Codex access token missing")

    headers = {
        "Authorization": f"Bearer {access_token}",
        "User-Agent": "ccserver/1.0",
        "Accept": "application/json",
    }
    if tokens.get("account_id"):
        headers["ChatGPT-Account-Id"] = tokens["account_id"]

    req = urllib.request.Request("https://chatgpt.com/backend-api/wham/usage", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        retry_after = e.headers.get("Retry-After")
        ra_val = float(retry_after) if retry_after and retry_after.isdigit() else None
        if e.code == 429:
            raise RateLimitError("Codex rate limited (429)", retry_after=ra_val or 180)
        raise RuntimeError(f"Codex HTTP {e.code}")

    rl = data.get("rate_limit") or {}
    windows: list[dict[str, Any]] = []
    for key, fallback_label in (("primary_window", "Primary"), ("secondary_window", "Secondary")):
        w = rl.get(key)
        if not isinstance(w, dict):
            continue
        used_pct = round(float(w.get("used_percent", 0.0)), 1)
        remaining_pct = round(max(0.0, 100.0 - used_pct), 1)
        win_secs = w.get("limit_window_seconds")
        reset_at = w.get("reset_at")
        reset_ts = float(reset_at) if reset_at else (
            time.time() + float(w["reset_after_seconds"]) if w.get("reset_after_seconds") else None
        )
        if win_secs:
            days = win_secs / 86400
            if days >= 27:
                label = "Monthly"
            elif days >= 6:
                label = "Weekly"
            else:
                label = f"{int(round(win_secs / 3600))}-hour"
        else:
            label = fallback_label
        windows.append(
            {
                "id": f"codex-{key}",
                "label": label,
                "window": label.lower(),
                "usedPct": used_pct,
                "remainingPct": remaining_pct,
                "resetAt": datetime.fromtimestamp(reset_ts, tz=timezone.utc).isoformat() if reset_ts else None,
                "resetsIn": _format_reset_in(reset_ts),
                "pace": _compute_pace(reset_ts, win_secs, used_pct),
            }
        )

    plan_type = (data.get("plan_type") or "chatgpt").capitalize()
    return {
        "id": "codex",
        "name": "Codex",
        "plan": f"ChatGPT {plan_type}",
        "source": "wham/usage",
        "allowed": rl.get("allowed", True),
        "limitReached": rl.get("limit_reached", False),
        "groups": [{"name": f"Codex ({plan_type})", "windows": windows}],
    }


def _fetch_claude() -> dict[str, Any]:
    if not CLAUDE_CREDS_PATH.exists():
        raise RuntimeError("Claude credentials not found")
    creds = json.loads(CLAUDE_CREDS_PATH.read_text(encoding="utf-8"))
    oauth = creds.get("claudeAiOauth") or {}
    token = oauth.get("accessToken")
    if not token:
        raise RuntimeError("Claude OAuth token missing")

    req = urllib.request.Request(
        "https://api.anthropic.com/api/oauth/usage",
        headers={
            "Authorization": f"Bearer {token}",
            "anthropic-beta": "oauth-2025-04-20",
            "User-Agent": "claude-code/2.1.334",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        retry_after = e.headers.get("Retry-After")
        ra_val = float(retry_after) if retry_after and retry_after.isdigit() else None
        if e.code == 429:
            raise RateLimitError("Anthropic usage API rate limited (429)", retry_after=ra_val or 300)
        raise RuntimeError(f"Claude HTTP {e.code}")

    known_labels = {
        "five_hour": ("5-hour", 5 * 3600),
        "seven_day": ("Weekly (All)", 7 * 86400),
        "seven_day_sonnet": ("Weekly (Sonnet)", 7 * 86400),
        "seven_day_opus": ("Weekly (Opus)", 7 * 86400),
        "seven_day_fable": ("Weekly (Fable)", 7 * 86400),
    }
    ordered_keys = list(known_labels.keys()) + [
        k for k in data.keys() if k not in known_labels and isinstance(data.get(k), dict) and data[k].get("utilization") is not None
    ]
    windows: list[dict[str, Any]] = []
    for field in ordered_keys:
        w = data.get(field)
        if not isinstance(w, dict) or w.get("utilization") is None:
            continue
        if field in known_labels:
            label, win_secs = known_labels[field]
        else:
            label = field.replace("seven_day_", "Weekly (").replace("_", " ").title()
            if field.startswith("seven_day_"):
                label += ")"
            win_secs = 7 * 86400 if "seven_day" in field else 5 * 3600
        used_pct = round(float(w["utilization"]), 1)
        remaining_pct = round(max(0.0, 100.0 - used_pct), 1)
        reset_ts = _parse_iso(w.get("resets_at"))
        windows.append(
            {
                "id": f"claude-{field}",
                "label": label,
                "window": field,
                "usedPct": used_pct,
                "remainingPct": remaining_pct,
                "resetAt": datetime.fromtimestamp(reset_ts, tz=timezone.utc).isoformat() if reset_ts else None,
                "resetsIn": _format_reset_in(reset_ts),
                "pace": _compute_pace(reset_ts, win_secs, used_pct),
            }
        )

    weekly_indexes = {w["label"].casefold(): i for i, w in enumerate(windows) if w["label"].startswith("Weekly")}
    scoped_limits = data.get("limits")
    if isinstance(scoped_limits, list):
        for limit in scoped_limits:
            if not isinstance(limit, dict) or limit.get("kind") != "weekly_scoped":
                continue
            scope = limit.get("scope")
            model = scope.get("model") if isinstance(scope, dict) else None
            name = model.get("display_name") if isinstance(model, dict) else None
            percent = limit.get("percent")
            reset_ts = _parse_iso(limit.get("resets_at"))
            if not isinstance(name, str) or not name.strip() or percent is None:
                continue

            label = f"Weekly ({name.strip()})"
            try:
                used_pct = round(float(percent), 1)
            except (OverflowError, TypeError, ValueError):
                continue
            if not math.isfinite(used_pct):
                continue
            remaining_pct = round(max(0.0, 100.0 - used_pct), 1)
            field = "seven_day_" + "_".join(name.strip().lower().split())
            scoped_window = {
                "id": f"claude-{field}",
                "label": label,
                "window": field,
                "usedPct": used_pct,
                "remainingPct": remaining_pct,
                "resetAt": datetime.fromtimestamp(reset_ts, tz=timezone.utc).isoformat() if reset_ts else None,
                "resetsIn": _format_reset_in(reset_ts),
                "pace": _compute_pace(reset_ts, 7 * 86400, used_pct),
            }
            label_key = label.casefold()
            if label_key in weekly_indexes:
                windows[weekly_indexes[label_key]] = scoped_window
            else:
                weekly_indexes[label_key] = len(windows)
                windows.append(scoped_window)

    sub_type = (oauth.get("subscriptionType") or "pro").replace("_", " ").title()
    tier = oauth.get("rateLimitTier") or ""
    plan = f"Claude {sub_type}" + (f" · {tier.replace('default_claude_', '').replace('_', ' ')}" if tier else "")

    return {
        "id": "claude",
        "name": "Claude",
        "plan": plan,
        "source": "anthropic oauth/usage",
        "groups": [{"name": "Claude Code", "windows": windows}],
    }


def _fetch_cursor() -> dict[str, Any]:
    if not CURSOR_AUTH_PATH.exists():
        raise RuntimeError("Cursor auth not found (~/.config/cursor/auth.json)")
    auth = json.loads(CURSOR_AUTH_PATH.read_text(encoding="utf-8"))
    token = auth.get("accessToken") or auth.get("access_token")
    if not token:
        raise RuntimeError("Cursor accessToken missing")

    req = urllib.request.Request(
        "https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage",
        data=b"{}",
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "Connect-Protocol-Version": "1",
            "User-Agent": "ccserver/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        retry_after = e.headers.get("Retry-After")
        ra_val = float(retry_after) if retry_after and retry_after.isdigit() else None
        if e.code == 429:
            raise RateLimitError("Cursor usage API rate limited (429)", retry_after=ra_val or 180)
        raise RuntimeError(f"Cursor HTTP {e.code}")

    start_ms = float(data.get("billingCycleStart") or 0)
    end_ms = float(data.get("billingCycleEnd") or 0)
    reset_ts = end_ms / 1000.0 if end_ms > 0 else None
    win_secs = (end_ms - start_ms) / 1000.0 if (end_ms > start_ms > 0) else 30 * 86400

    pu = data.get("planUsage") or {}
    windows: list[dict[str, Any]] = []
    for field, label in (
        ("totalPercentUsed", "Included Total"),
        ("autoPercentUsed", "Auto Models"),
        ("apiPercentUsed", "API / Named"),
    ):
        val = pu.get(field)
        if val is None:
            continue
        used_pct = round(max(0.0, min(100.0, float(val))), 1)
        remaining_pct = round(max(0.0, 100.0 - used_pct), 1)
        windows.append(
            {
                "id": f"cursor-{field}",
                "label": label,
                "window": "monthly",
                "usedPct": used_pct,
                "remainingPct": remaining_pct,
                "resetAt": datetime.fromtimestamp(reset_ts, tz=timezone.utc).isoformat() if reset_ts else None,
                "resetsIn": _format_reset_in(reset_ts),
                "pace": _compute_pace(reset_ts, win_secs, used_pct),
            }
        )

    email = None
    if CURSOR_CLI_CONFIG_PATH.exists():
        try:
            cfg = json.loads(CURSOR_CLI_CONFIG_PATH.read_text(encoding="utf-8"))
            email = (cfg.get("authInfo") or {}).get("email")
        except Exception:
            pass

    return {
        "id": "cursor",
        "name": "Cursor",
        "plan": email or "Cursor Pro",
        "source": "cursor GetCurrentPeriodUsage",
        "groups": [{"name": "Cursor Plan", "windows": windows}],
    }


def collect_limits(cache: OnDemandCache, force_refresh: bool = False) -> dict[str, Any]:
    specs = [
        ("limits:antigravity", _fetch_antigravity, TTL_LIMITS_AGY, 60.0),
        ("limits:codex", _fetch_codex, TTL_LIMITS_CODEX, 60.0),
        ("limits:claude", _fetch_claude, TTL_LIMITS_CLAUDE, 180.0),
        ("limits:cursor", _fetch_cursor, TTL_LIMITS_CURSOR, 30.0),
    ]

    results: dict[str, dict[str, Any]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        futs = {
            pool.submit(
                cache.get,
                key,
                fn,
                ttl,
                force_refresh,
                True,
                min_bo,
                900.0,
            ): key.split(":", 1)[1]
            for key, fn, ttl, min_bo in specs
        }
        for fut, name in futs.items():
            results[name] = fut.result()

    providers: list[dict[str, Any]] = []
    risks: list[dict[str, str]] = []
    for name in ("antigravity", "codex", "claude", "cursor"):
        entry = results[name]
        item = {
            "id": name,
            "ok": entry["ok"],
            "cached": entry["cached"],
            "stale": entry["stale"],
            "fetchedAt": entry["fetchedAt"],
            "ageSeconds": entry["ageSeconds"],
            "warning": entry.get("warning"),
            "error": entry.get("error"),
            "data": entry["data"],
        }
        providers.append(item)

        if entry["data"]:
            for g in entry["data"].get("groups") or []:
                for w in g.get("windows") or []:
                    rem = w.get("remainingPct")
                    if rem is not None and rem <= 20:
                        risks.append(
                            {
                                "level": "high" if rem <= 10 else "warn",
                                "source": f"{entry['data']['name']} · {g['name']}",
                                "message": f"{w['label']} quota low: {rem:.0f}% remaining (resets in {w.get('resetsIn') or 'soon'})",
                                "target": f"limits:{name}",
                            }
                        )

    return {"providers": providers, "risks": risks}
