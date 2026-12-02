from __future__ import annotations

import gzip
import json
import mimetypes
import signal
import sys
import threading
from datetime import datetime, timedelta
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from server.cache import OnDemandCache
from server.collectors.ccusage import collect_ccusage
from server.collectors.github_prs import collect_prs
from server.collectors.limits import collect_limits
from server.collectors.system import collect_system
from server.collectors.t3_sessions import collect_sessions
from server.config import (
    HOST,
    IST,
    PORT,
    SNAPSHOT_CACHE_PATH,
    TTL_CCUSAGE,
    TTL_PRS,
    TTL_SESSIONS,
    TTL_SYSTEM,
    WEB_DIR,
)

CACHE = OnDemandCache(persist_path=SNAPSHOT_CACHE_PATH)


def _parse_days(qs: dict[str, list[str]], default: int = 30) -> int:
    raw = (qs.get("days") or [str(default)])[0].strip().lower()
    if raw in ("all", "0"):
        return 0
    try:
        val = int(raw)
        return max(1, min(365, val))
    except ValueError:
        return default


def _parse_refresh(qs: dict[str, list[str]]) -> bool:
    raw = (qs.get("refresh") or ["0"])[0].strip().lower()
    return raw in ("1", "true", "yes")


class DashboardHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        # Keep systemd journal clean and concise
        sys.stderr.write(f"[ccserver] {self.address_string()} - {format % args}\n")

    def _accepts_gzip(self) -> bool:
        return "gzip" in (self.headers.get("Accept-Encoding") or "").lower()

    def _write_body(self, data: bytes) -> None:
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _send_json(self, payload: Any, status: int = HTTPStatus.OK) -> None:
        body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        use_gzip = len(body) > 1024 and self._accepts_gzip()
        if use_gzip:
            body = gzip.compress(body, compresslevel=5)
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        if use_gzip:
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self._write_body(body)

    def _serve_static(self, rel_path: str) -> None:
        clean = rel_path.lstrip("/") or "index.html"
        if clean == "favicon.ico":
            clean = "favicon.svg"
        target = (WEB_DIR / clean).resolve()
        if not str(target).startswith(str(WEB_DIR.resolve())) or not target.is_file():
            self._send_json({"error": "Not found"}, status=HTTPStatus.NOT_FOUND)
            return
        st = target.stat()
        etag = f'W/"{st.st_mtime_ns:x}-{st.st_size:x}"'
        if self.headers.get("If-None-Match") == etag:
            self.send_response(HTTPStatus.NOT_MODIFIED)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            return
        ctype, _ = mimetypes.guess_type(str(target))
        if target.suffix == ".svg":
            ctype = "image/svg+xml"
        elif not ctype:
            ctype = "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json", "image/svg+xml"):
            ctype = f"{ctype}; charset=utf-8"
        data = target.read_bytes()
        use_gzip = len(data) > 1024 and self._accepts_gzip()
        if use_gzip:
            data = gzip.compress(data, compresslevel=5)
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        if use_gzip:
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        self.send_header("ETag", etag)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self._write_body(data)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)
        refresh = _parse_refresh(qs)

        if path == "/api/health":
            self._send_json({"ok": True, "service": "ccserver", "port": PORT})
            return

        if path == "/api/system":
            res = CACHE.get("system", collect_system, ttl=TTL_SYSTEM, force_refresh=refresh, persist=False)
            self._send_json(res)
            return

        if path == "/api/limits":
            data = collect_limits(CACHE, force_refresh=refresh)
            self._send_json({"ok": True, "data": data})
            return

        if path == "/api/ccusage":
            res = CACHE.get("ccusage", collect_ccusage, ttl=TTL_CCUSAGE, force_refresh=refresh, persist=True)
            days = _parse_days(qs, default=30)
            if res["ok"] and res["data"]:
                all_daily = res["data"].get("daily") or []
                if days > 0:
                    cutoff = (datetime.now(IST) - timedelta(days=days - 1)).strftime("%Y-%m-%d")
                    daily = [r for r in all_daily if r["date"] >= cutoff]
                else:
                    daily = all_daily
                # Compute per-provider and per-model window totals for the selected timeframe
                win_by_prov: dict[str, dict[str, Any]] = {}
                win_models: dict[str, dict[str, Any]] = {}
                win_tokens = 0
                win_cost = 0.0
                for row in daily:
                    win_tokens += int(row.get("totalTokens") or 0)
                    win_cost += float(row.get("totalCost") or 0.0)
                    for prov, vals in (row.get("byProvider") or {}).items():
                        cur = win_by_prov.setdefault(prov, {"tokens": 0, "cost": 0.0})
                        cur["tokens"] += int(vals.get("tokens") or 0)
                        cur["cost"] += float(vals.get("cost") or 0.0)
                        for mname, mvals in (vals.get("models") or {}).items():
                            mc = win_models.setdefault(mname, {"tokens": 0, "cost": 0.0, "agentCost": {}})
                            mtoks = int(mvals.get("tokens") or 0)
                            mcost = float(mvals.get("cost") or 0.0)
                            mc["tokens"] += mtoks
                            mc["cost"] += mcost
                            mc["agentCost"][prov] = mc["agentCost"].get(prov, 0.0) + (mcost if mcost > 0 else mtoks * 1e-9)
                for cur in win_by_prov.values():
                    cur["cost"] = round(cur["cost"], 2)
                sliced = dict(res["data"])
                sliced["daily"] = daily
                sliced["windowDays"] = days
                sliced["windowByProvider"] = win_by_prov
                sliced["windowTotal"] = {"tokens": win_tokens, "cost": round(win_cost, 2)}
                if win_models:
                    sliced["topModels"] = sorted(
                        [
                            {
                                "model": m,
                                "agent": max(v["agentCost"].items(), key=lambda kv: kv[1])[0] if v["agentCost"] else "unknown",
                                "tokens": v["tokens"],
                                "cost": round(v["cost"], 2),
                            }
                            for m, v in win_models.items()
                        ],
                        key=lambda x: (x["cost"], x["tokens"]),
                        reverse=True,
                    )[:8]
                res = dict(res, data=sliced)
            self._send_json(res)
            return

        if path == "/api/sessions":
            days = _parse_days(qs, default=30)
            res = CACHE.get(
                f"sessions:{days}",
                lambda: collect_sessions(days=days),
                ttl=TTL_SESSIONS,
                force_refresh=refresh,
                persist=False,
            )
            self._send_json(res)
            return

        if path == "/api/prs":
            days = _parse_days(qs, default=30)
            # Sync PRs using single shared cache key, then slice to requested window
            base = CACHE.get(
                "prs:all",
                lambda: collect_prs(days=0),
                ttl=TTL_PRS,
                force_refresh=refresh,
                persist=True,
            )
            if base["ok"] and base["data"] and days > 0:
                full_series = base["data"].get("series") or []
                sliced_series = full_series[-days:]
                sliced_data = dict(base["data"])
                sliced_data["series"] = sliced_series
                summary = dict(base["data"]["summary"])
                summary["windowCreated"] = sum(pt["created"] for pt in sliced_series)
                summary["windowMerged"] = sum(pt["merged"] for pt in sliced_series)
                summary["windowClosed"] = sum(pt["closed"] for pt in sliced_series)
                sliced_data["summary"] = summary
                base = dict(base, data=sliced_data)
            self._send_json(base)
            return

        if path.startswith("/api/"):
            self._send_json({"error": "Unknown endpoint"}, status=HTTPStatus.NOT_FOUND)
            return

        self._serve_static(path)


def run() -> None:
    server = ThreadingHTTPServer((HOST, PORT), DashboardHandler)
    server.daemon_threads = True

    def _shutdown(signum: int, _frame: Any) -> None:
        sys.stderr.write(f"[ccserver] received signal {signum}, shutting down...\n")
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _shutdown)
    signal.signal(signal.SIGINT, _shutdown)

    sys.stderr.write(f"[ccserver] listening on http://{HOST}:{PORT} (on-demand only, zero background polling)\n")
    try:
        server.serve_forever()
    finally:
        server.server_close()


if __name__ == "__main__":
    run()
