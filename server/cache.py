from __future__ import annotations

import json
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable


@dataclass
class CacheEntry:
    data: Any = None
    fetched_at: float = 0.0
    error: str | None = None
    error_at: float = 0.0
    consecutive_failures: int = 0
    backoff_until: float = 0.0


class OnDemandCache:
    """Strictly on-demand TTL + single-flight + backoff + disk-persisted cache.

    Never starts any background polling timer. Fetches only when requested.
    """

    def __init__(self, persist_path: Path | None = None) -> None:
        self._persist_path = persist_path
        self._lock = threading.Lock()
        self._entries: dict[str, CacheEntry] = {}
        self._inflight: dict[str, threading.Event] = {}
        self._load_persisted()

    def _load_persisted(self) -> None:
        if not self._persist_path or not self._persist_path.exists():
            return
        try:
            raw = json.loads(self._persist_path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                return
            for key, item in raw.items():
                if isinstance(item, dict) and "data" in item:
                    self._entries[key] = CacheEntry(
                        data=item["data"],
                        fetched_at=float(item.get("fetched_at", 0.0)),
                    )
        except Exception:
            pass

    def _save_persisted(self) -> None:
        if not self._persist_path:
            return
        try:
            with self._lock:
                payload = {
                    k: {"data": v.data, "fetched_at": v.fetched_at}
                    for k, v in self._entries.items()
                    if v.data is not None
                }
            tmp = self._persist_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(payload), encoding="utf-8")
            tmp.replace(self._persist_path)
        except Exception:
            pass

    def get(
        self,
        key: str,
        fetcher: Callable[[], Any],
        ttl: float,
        force_refresh: bool = False,
        persist: bool = True,
        min_backoff: float = 30.0,
        max_backoff: float = 600.0,
    ) -> dict[str, Any]:
        now = time.time()

        while True:
            with self._lock:
                entry = self._entries.get(key)
                if entry is None:
                    entry = CacheEntry()
                    self._entries[key] = entry

                age = now - entry.fetched_at if entry.fetched_at > 0 else float("inf")

                # Serve fresh cache immediately
                if not force_refresh and entry.data is not None and age < ttl:
                    return self._wrap(entry, cached=True, stale=False)

                # Respect failure backoff (even on force_refresh if rate-limited)
                if now < entry.backoff_until:
                    retry_in = max(1, int(entry.backoff_until - now))
                    if entry.data is not None:
                        return self._wrap(
                            entry,
                            cached=True,
                            stale=True,
                            warning=f"{entry.error} (retrying in {retry_in}s)",
                        )
                    return {
                        "ok": False,
                        "data": None,
                        "error": f"{entry.error} (retrying in {retry_in}s)",
                        "cached": False,
                        "stale": False,
                        "fetchedAt": None,
                        "ageSeconds": None,
                    }

                # Single-flight deduplication
                inflight = self._inflight.get(key)
                if inflight is None:
                    inflight = threading.Event()
                    self._inflight[key] = inflight
                    owner = True
                else:
                    owner = False

            if not owner:
                inflight.wait(timeout=30.0)
                now = time.time()
                force_refresh = False
                continue

            # We own the fetch
            try:
                result = fetcher()
                fetched_at = time.time()
                with self._lock:
                    entry.data = result
                    entry.fetched_at = fetched_at
                    entry.error = None
                    entry.error_at = 0.0
                    entry.consecutive_failures = 0
                    entry.backoff_until = 0.0
                if persist:
                    self._save_persisted()
                return self._wrap(entry, cached=False, stale=False)
            except Exception as exc:
                err_msg = str(exc)
                err_now = time.time()
                # Check if exception carries a retry_after hint (e.g. HTTP 429)
                retry_after = getattr(exc, "retry_after", None)
                with self._lock:
                    entry.error = err_msg
                    entry.error_at = err_now
                    entry.consecutive_failures += 1
                    if retry_after and isinstance(retry_after, (int, float)):
                        delay = min(max_backoff, max(min_backoff, float(retry_after)))
                    else:
                        delay = min(
                            max_backoff,
                            min_backoff * (2 ** (entry.consecutive_failures - 1)),
                        )
                    entry.backoff_until = err_now + delay

                    if entry.data is not None:
                        return self._wrap(
                            entry,
                            cached=True,
                            stale=True,
                            warning=f"Refresh failed: {err_msg}",
                        )
                    return {
                        "ok": False,
                        "data": None,
                        "error": err_msg,
                        "cached": False,
                        "stale": False,
                        "fetchedAt": None,
                        "ageSeconds": None,
                    }
            finally:
                with self._lock:
                    ev = self._inflight.pop(key, None)
                    if ev is not None:
                        ev.set()

    @staticmethod
    def _wrap(
        entry: CacheEntry,
        cached: bool,
        stale: bool,
        warning: str | None = None,
    ) -> dict[str, Any]:
        now = time.time()
        age = max(0, int(now - entry.fetched_at)) if entry.fetched_at else None
        return {
            "ok": True,
            "data": entry.data,
            "error": None,
            "warning": warning,
            "cached": cached,
            "stale": stale,
            "fetchedAt": entry.fetched_at,
            "ageSeconds": age,
        }
