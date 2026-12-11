from __future__ import annotations

import concurrent.futures
import json
import math
import os
import re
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
    AGY_BIN,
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


_USER_AGY_REL_PATHS: tuple[tuple[str, ...], ...] = (
    (".local", "bin", "agy"),
    ("bin", "agy"),
    (".antigravity", "bin", "agy"),
    (".npm-global", "bin", "agy"),
    (".volta", "bin", "agy"),
    (".asdf", "shims", "agy"),
    (".local", "share", "pnpm", "agy"),
    (".bun", "bin", "agy"),
)

_SYSTEM_AGY_PATHS: tuple[Path, ...] = (
    Path("/usr/local/bin/agy"),
    Path("/opt/homebrew/bin/agy"),
    Path("/home/linuxbrew/.linuxbrew/bin/agy"),
)

_AGY_CLI_TIMEOUT = 20

_RE_URL = re.compile(r"https?://\S+", re.IGNORECASE)
_RE_REFRESH_TOKEN = re.compile(r"1//[A-Za-z0-9._-]+")
_RE_PATH = re.compile(r"(?:[A-Za-z]:\\[^\s:'\",;]+|~/[^\s:'\",;]+|/(?:[^\s:'\",;/]+/)+[^\s:'\",;/]*)")
_RE_SECRET = re.compile(
    r"(?:"
    r"authorization\s*[:=]\s*(?:(?:bearer|basic|token)\s+)?[\"']?[^\s,\"'{}]+[\"']?"
    r"|bearer\s+[\"']?[^\s,\"'{}]+[\"']?"
    r"|(?:ya29|eyJ|AIza|gho_|ghp_|sk-)[A-Za-z0-9._+/=-]+"
    r"|[\"']?(?:access_token|refresh_token|id_token|api[_-]?key|client_secret|secret|password|token)[\"']?\s*[:=]\s*[\"']?[^\s,\"'{}]+[\"']?"
    r")",
    re.IGNORECASE,
)


def _is_executable_file(path: Path) -> bool:
    try:
        return path.is_file() and os.access(path, os.X_OK)
    except OSError:
        return False


def _resolved_key(path: Path | str) -> str:
    try:
        return str(Path(path).resolve())
    except OSError:
        return str(path)


def _configured_agy_bin() -> str:
    env_val = os.environ.get("CCSERVER_AGY_BIN")
    if env_val is not None:
        return env_val.strip()
    return AGY_BIN


def _resolve_override_bin(raw: str) -> Path | None:
    if os.sep in raw or (os.altsep and os.altsep in raw) or raw.startswith(("~", ".")):
        cand = Path(raw).expanduser()
        if not _is_executable_file(cand):
            return None
        try:
            return cand.resolve()
        except OSError:
            return cand
    found = shutil.which(raw)
    if found:
        cand = Path(found)
        if _is_executable_file(cand):
            return cand
    return None


def _find_t3_antigravity_bins() -> list[Path]:
    roots = [T3_USERDATA_DIR.parent / "tools" / "antigravity-acp"]
    default_root = HOME / ".t3" / "tools" / "antigravity-acp"
    if default_root not in roots:
        roots.append(default_root)

    bin_names = ("antigravity", "antigravity.exe")
    active_bins: list[Path] = []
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
                            if _is_executable_file(cand):
                                active_bins.append(cand)
                                break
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
                    if _is_executable_file(cand):
                        try:
                            fallback_bins.append((cand.stat().st_mtime, cand))
                        except OSError:
                            pass

    fallback_bins.sort(key=lambda item: item[0], reverse=True)
    ordered: list[Path] = []
    seen: set[str] = set()
    for cand in [*active_bins, *(item[1] for item in fallback_bins)]:
        key = _resolved_key(cand)
        if key not in seen:
            seen.add(key)
            ordered.append(cand)
    return ordered


def _find_t3_antigravity_bin() -> Path | None:
    bins = _find_t3_antigravity_bins()
    return bins[0] if bins else None


def _find_t3_antigravity_usage_homes() -> list[Path]:
    providers_dir = T3_USERDATA_DIR / "providers" / "antigravity"
    if not providers_dir.is_dir():
        return []

    candidates: list[tuple[int, float, Path]] = []
    try:
        profile_dirs = list(providers_dir.iterdir())
    except OSError:
        return []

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

    candidates.sort(key=lambda item: (item[0], item[1]), reverse=True)
    ordered: list[Path] = []
    seen: set[str] = set()
    for _, _, usage_home in candidates:
        key = _resolved_key(usage_home)
        if key not in seen:
            seen.add(key)
            ordered.append(usage_home)
    return ordered


def _find_t3_antigravity_usage_home() -> Path | None:
    homes = _find_t3_antigravity_usage_homes()
    return homes[0] if homes else None


def _has_t3_acp_only_profile() -> bool:
    providers_dir = T3_USERDATA_DIR / "providers" / "antigravity"
    if not providers_dir.is_dir():
        return False
    try:
        profile_dirs = list(providers_dir.iterdir())
    except OSError:
        return False
    for profile_dir in profile_dirs:
        if profile_dir.is_dir() and (profile_dir / "antigravity-acp").is_dir():
            return True
    return False


def _discover_antigravity_candidates() -> tuple[list[tuple[str, dict[str, str] | None, str, str]], list[str]]:
    candidates: list[tuple[str, dict[str, str] | None, str, str]] = []
    pre_failures: list[str] = []
    seen: set[tuple[str, str | None]] = set()

    def add_candidate(
        cli_bin: str,
        env: dict[str, str] | None,
        source_label: str,
        diag_label: str,
    ) -> None:
        home_key = _resolved_key(env["HOME"]) if env and "HOME" in env else None
        key = (_resolved_key(cli_bin), home_key)
        if key in seen:
            return
        seen.add(key)
        candidates.append((cli_bin, env, source_label, diag_label))

    override_raw = _configured_agy_bin()
    if override_raw:
        override_path = _resolve_override_bin(override_raw)
        if override_path is not None:
            add_candidate(str(override_path), None, "agy --print /usage (env)", "env override")
        else:
            pre_failures.append("env override: binary not found or not executable")

    path_agy = shutil.which("agy")
    if path_agy and _is_executable_file(Path(path_agy)):
        add_candidate(path_agy, None, "agy --print /usage", "agy (PATH)")

    local_idx = 0
    for cand_path in [*(HOME.joinpath(*rel) for rel in _USER_AGY_REL_PATHS), *_SYSTEM_AGY_PATHS]:
        if _is_executable_file(cand_path):
            key = (_resolved_key(cand_path), None)
            if key in seen:
                continue
            local_idx += 1
            diag = "agy (local bin)" if local_idx == 1 else f"agy (local bin #{local_idx})"
            add_candidate(str(cand_path), None, "agy --print /usage", diag)

    t3_bins = _find_t3_antigravity_bins()
    if t3_bins:
        usage_homes = _find_t3_antigravity_usage_homes()
        if not usage_homes:
            if _has_t3_acp_only_profile():
                pre_failures.append(
                    "t3 antigravity: no usage-home profile found (antigravity-acp cannot be used directly)"
                )
            else:
                pre_failures.append("t3 antigravity: no authenticated usage-home profile found")
        else:
            for bin_idx, t3_bin in enumerate(t3_bins, 1):
                for prof_idx, usage_home in enumerate(usage_homes, 1):
                    env = os.environ.copy()
                    env["HOME"] = str(usage_home)
                    if len(t3_bins) == 1 and len(usage_homes) == 1:
                        diag = "t3 antigravity"
                    elif len(t3_bins) == 1:
                        diag = f"t3 antigravity (profile #{prof_idx})"
                    else:
                        diag = f"t3 antigravity #{bin_idx} (profile #{prof_idx})"
                    add_candidate(str(t3_bin), env, "t3 antigravity --print /usage", diag)

    return candidates, pre_failures


def _antigravity_cli_candidates() -> list[tuple[str, dict[str, str] | None, str]]:
    candidates, _ = _discover_antigravity_candidates()
    return [(cli_bin, env, source_label) for cli_bin, env, source_label, _ in candidates]


def _sanitize_cli_error(returncode: int, raw_output: str) -> str:
    lowered = raw_output.lower()
    if any(
        marker in lowered
        for marker in (
            "authentication required",
            "not logged in",
            "please log in",
            "login required",
            "please visit the url to log in",
            "invalid_grant",
            "token expired",
        )
    ):
        return f"exited {returncode} (authentication required)"

    cleaned = _RE_URL.sub("[redacted]", raw_output)
    cleaned = _RE_REFRESH_TOKEN.sub("[redacted]", cleaned)
    cleaned = _RE_PATH.sub("[path]", cleaned)
    cleaned = _RE_SECRET.sub("[redacted]", cleaned)
    cleaned = " ".join(cleaned.split()).strip()
    if not cleaned or cleaned.replace("[redacted]", "").replace("[path]", "").strip(" :,-.") == "":
        return f"exited {returncode}"
    return f"exited {returncode}: {cleaned[:80]}"


def _parse_antigravity_groups(payload: dict[str, Any]) -> list[dict[str, Any]]:
    command = payload.get("command")
    data = command.get("data") if isinstance(command, dict) else None
    groups_raw = data.get("groups") if isinstance(data, dict) else None
    if not isinstance(groups_raw, list):
        return []

    groups: list[dict[str, Any]] = []
    for g in groups_raw:
        if not isinstance(g, dict):
            continue
        windows: list[dict[str, Any]] = []
        buckets = g.get("buckets")
        if isinstance(buckets, list):
            for b in buckets:
                if not isinstance(b, dict):
                    continue
                try:
                    rem_frac = float(b.get("remaining_fraction", 1.0))
                except (OverflowError, TypeError, ValueError):
                    rem_frac = 1.0
                if not math.isfinite(rem_frac):
                    rem_frac = 1.0
                remaining_pct = round(max(0.0, min(100.0, rem_frac * 100.0)), 1)
                used_pct = round(100.0 - remaining_pct, 1)
                window_kind = b.get("window", "")
                win_secs = (
                    7 * 86400
                    if window_kind == "weekly"
                    else (5 * 3600 if window_kind == "5h" else None)
                )
                reset_ts = _parse_iso(b.get("reset_time"))
                windows.append(
                    {
                        "id": b.get("id"),
                        "label": (
                            "Weekly"
                            if window_kind == "weekly"
                            else ("5-hour" if window_kind == "5h" else b.get("name"))
                        ),
                        "window": window_kind,
                        "usedPct": used_pct,
                        "remainingPct": remaining_pct,
                        "resetAt": (
                            datetime.fromtimestamp(reset_ts, tz=timezone.utc).isoformat()
                            if reset_ts
                            else None
                        ),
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
    return groups


def _fetch_antigravity() -> dict[str, Any]:
    candidates, failures = _discover_antigravity_candidates()
    if not candidates and not failures:
        raise RuntimeError(
            "Antigravity CLI not found (checked CCSERVER_AGY_BIN, PATH/standard bin paths, and T3 Code)"
        )

    for cli_bin, env, cand_source, diag_label in candidates:
        try:
            res = subprocess.run(
                [cli_bin, "--print", "/usage", "--output-format", "json", "--log-file", "/dev/null"],
                stdin=subprocess.DEVNULL,
                env=env,
                capture_output=True,
                text=True,
                errors="replace",
                timeout=_AGY_CLI_TIMEOUT,
                check=False,
            )
        except subprocess.TimeoutExpired:
            failures.append(f"{diag_label}: timed out after {_AGY_CLI_TIMEOUT}s")
            continue
        except OSError as exc:
            reason = exc.strerror or type(exc).__name__
            failures.append(f"{diag_label}: exec failed ({reason})")
            continue

        if res.returncode != 0:
            failures.append(
                f"{diag_label}: {_sanitize_cli_error(res.returncode, res.stderr or res.stdout or '')}"
            )
            continue

        try:
            parsed = json.loads(res.stdout)
        except json.JSONDecodeError:
            failures.append(f"{diag_label}: invalid JSON output")
            continue
        if not isinstance(parsed, dict):
            failures.append(f"{diag_label}: unexpected JSON payload")
            continue

        groups = _parse_antigravity_groups(parsed)
        if not groups:
            failures.append(f"{diag_label}: empty quota groups")
            continue

        return {
            "id": "antigravity",
            "name": "Antigravity",
            "plan": "Google Antigravity",
            "source": cand_source,
            "groups": groups,
        }

    raise RuntimeError(f"Antigravity limits unavailable: {'; '.join(failures)}")


_CODEX_HOME_RE = re.compile(r"^\.codex(?:[-_](\d+))?$")


def _t3_codex_homes() -> list[Path]:
    """Codex homes T3 has configured (providerInstances.<id>.config.homePath)."""
    try:
        settings = json.loads((T3_USERDATA_DIR / "settings.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    instances = settings.get("providerInstances") if isinstance(settings, dict) else None
    homes: list[Path] = []
    for inst in (instances or {}).values() if isinstance(instances, dict) else []:
        config = inst.get("config") if isinstance(inst, dict) else None
        home = config.get("homePath") if isinstance(config, dict) else None
        if isinstance(home, str) and Path(home).expanduser().name.startswith(".codex"):
            homes.append(Path(home).expanduser())
    return homes


def _codex_card_id(home: Path) -> str:
    m = _CODEX_HOME_RE.fullmatch(home.name)
    if m:
        return f"codex-{m.group(1)}" if m.group(1) and m.group(1) != "1" else "codex"
    return "codex-" + re.sub(r"[^a-z0-9]+", "-", home.name.lstrip(".").lower()).removeprefix("codex-")


def _codex_auth_paths() -> list[Path]:
    """Codex auth files: the default home, numbered ~/.codex-N homes, and T3-configured homes.

    T3's default Codex instance has no homePath (it uses ~/.codex), so homes from
    T3 settings are added to the scan rather than replacing it.
    """
    homes: list[Path] = [HOME / ".codex"]
    try:
        homes += [p for p in HOME.iterdir() if p.is_dir() and _CODEX_HOME_RE.fullmatch(p.name)]
    except OSError:
        pass
    homes += _t3_codex_homes()
    found = [h / "auth.json" for h in dict.fromkeys(homes) if (h / "auth.json").is_file()]

    def order(path: Path) -> tuple[int, int, str]:
        m = _CODEX_HOME_RE.fullmatch(path.parent.name)
        return (0, int(m.group(1) or 1), "") if m else (1, 0, path.parent.name)

    found.sort(key=order)
    return found or [CODEX_AUTH_PATH]


def _fetch_codex(auth_path: Path = CODEX_AUTH_PATH) -> dict[str, Any]:
    if not auth_path.exists():
        raise RuntimeError("Codex auth not found")
    auth = json.loads(auth_path.read_text(encoding="utf-8"))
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
        "planType": plan_type,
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


def _codex_specs() -> list[tuple[str, Any, float, float, str]]:
    """One (cache key, fetcher, ttl, min backoff, account id) per distinct Codex account."""
    specs: list[tuple[str, Any, float, float, str]] = []
    seen_accounts: set[str] = set()
    for auth_path in _codex_auth_paths():
        try:
            auth = json.loads(auth_path.read_text(encoding="utf-8"))
            account_id = str((auth.get("tokens") or {}).get("account_id") or "")
        except (OSError, ValueError, AttributeError):
            account_id = ""
        if account_id and account_id in seen_accounts:
            continue
        if account_id:
            seen_accounts.add(account_id)
        card_id = _codex_card_id(auth_path.parent)
        if any(spec[4] == card_id for spec in specs):
            continue
        specs.append(
            (f"limits:{card_id}", lambda path=auth_path: _fetch_codex(path), TTL_LIMITS_CODEX, 60.0, card_id)
        )
    return specs


def _merge_accounts(name: str, accounts: list[tuple[str, dict[str, Any]]]) -> dict[str, Any]:
    """Fold several accounts of one provider into a single card entry.

    Each account becomes one labelled group ("Codex (2) · Plus") so the UI keeps
    one card per provider. A single account passes through unchanged. A failed
    account becomes an empty group carrying its error; the others still show.
    """
    if len(accounts) == 1:
        return accounts[0][1]

    groups: list[dict[str, Any]] = []
    warnings: list[str] = []
    base: dict[str, Any] | None = None
    for account_id, entry in accounts:
        suffix = account_id.removeprefix(name).lstrip("-") or "1"
        data = entry.get("data")
        if entry.get("warning"):
            warnings.append(f"({suffix}) {entry['warning']}")
        if not data:
            title = name.capitalize()
            groups.append(
                {"name": f"{title} ({suffix})", "windows": [], "error": entry.get("error") or "Unavailable"}
            )
            continue
        base = base or data
        label = f"{data.get('name') or name.capitalize()} ({suffix})"
        if data.get("planType"):
            label += f" · {data['planType']}"
        windows = [
            {**w, "id": f"{account_id}-{w['id'].removeprefix(name + '-')}" if w.get("id") else account_id}
            for g in data.get("groups") or []
            for w in g.get("windows") or []
        ]
        groups.append({"name": label, "windows": windows})

    live = [e for _, e in accounts if e.get("data")]
    if not live or base is None:
        errors = "; ".join(g["name"] + ": " + g["error"] for g in groups)
        return {**accounts[0][1], "ok": False, "data": None, "error": errors}

    ages = [e["ageSeconds"] for e in live if e.get("ageSeconds") is not None]
    oldest = max(live, key=lambda e: e.get("ageSeconds") or 0)
    return {
        "ok": True,
        "cached": all(e.get("cached") for e in live),
        "stale": any(e.get("stale") for e in live),
        "fetchedAt": oldest.get("fetchedAt"),
        "ageSeconds": max(ages) if ages else None,
        "warning": "; ".join(warnings) or None,
        "error": None,
        "data": {
            **{k: v for k, v in base.items() if k != "planType"},
            "id": name,
            "allowed": any((e["data"].get("allowed", True)) for e in live),
            "limitReached": all((e["data"].get("limitReached", False)) for e in live),
            "groups": groups,
        },
    }


def collect_limits(cache: OnDemandCache, force_refresh: bool = False) -> dict[str, Any]:
    codex_specs = _codex_specs()
    specs = [
        ("limits:antigravity", _fetch_antigravity, TTL_LIMITS_AGY, 60.0),
        ("limits:claude", _fetch_claude, TTL_LIMITS_CLAUDE, 180.0),
        ("limits:cursor", _fetch_cursor, TTL_LIMITS_CURSOR, 30.0),
    ]

    results: dict[str, dict[str, Any]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=4 + len(codex_specs)) as pool:
        futs = {
            pool.submit(cache.get, key, fn, ttl, force_refresh, True, min_bo, 900.0): name
            for key, fn, ttl, min_bo, name in codex_specs
        }
        futs.update({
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
        })
        for fut, name in futs.items():
            results[name] = fut.result()

    providers: list[dict[str, Any]] = []
    risks: list[dict[str, str]] = []
    results["codex"] = _merge_accounts("codex", [(spec[4], results[spec[4]]) for spec in codex_specs])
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
