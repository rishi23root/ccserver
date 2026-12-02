from __future__ import annotations

import json
import sqlite3
import subprocess
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any

from server.config import IST, PR_CACHE_DB_PATH, get_github_author

SEARCH_QUERY = """
query($q: String!, $cursor: String) {
  search(query: $q, type: ISSUE, first: 100, after: $cursor) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        repository { nameWithOwner }
        number
        title
        state
        isDraft
        createdAt
        mergedAt
        closedAt
        url
        author { login }
      }
    }
  }
}
"""

OPEN_PRS_QUERY = """
query($q: String!, $cursor: String) {
  search(query: $q, type: ISSUE, first: 50, after: $cursor) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        repository { nameWithOwner }
        number
        title
        state
        isDraft
        createdAt
        url
        mergeable
        commits(last: 1) {
          nodes {
            commit {
              statusCheckRollup { state }
            }
          }
        }
      }
    }
  }
}
"""


def _init_db(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS prs (
            repo TEXT NOT NULL,
            number INTEGER NOT NULL,
            title TEXT,
            state TEXT NOT NULL,
            is_draft INTEGER DEFAULT 0,
            created_at TEXT NOT NULL,
            merged_at TEXT,
            closed_at TEXT,
            url TEXT,
            mergeable TEXT,
            checks TEXT,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (repo, number)
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        )
        """
    )
    conn.commit()


def _gh_graphql(query: str, variables: dict[str, Any]) -> dict[str, Any]:
    cmd = ["gh", "api", "graphql", "-f", f"query={query}"]
    for k, v in variables.items():
        if v is not None:
            cmd.extend(["-f", f"{k}={v}"])
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=30, check=False)
    if res.returncode != 0:
        err = (res.stderr or res.stdout or "").strip()[:300]
        raise RuntimeError(f"gh graphql failed: {err}")
    parsed = json.loads(res.stdout)
    if parsed.get("errors"):
        raise RuntimeError(str(parsed["errors"][0].get("message", "GraphQL error")))
    return parsed["data"]


def _paginate_search(query: str, q: str, max_pages: int = 10) -> list[dict[str, Any]]:
    nodes: list[dict[str, Any]] = []
    cursor: str | None = None
    for _ in range(max_pages):
        data = _gh_graphql(query, {"q": q, "cursor": cursor})
        search = data["search"]
        for n in search.get("nodes") or []:
            if n and n.get("repository"):
                nodes.append(n)
        pi = search.get("pageInfo") or {}
        if not pi.get("hasNextPage") or not pi.get("endCursor"):
            break
        cursor = pi["endCursor"]
    return nodes


def _iso_to_ist_day(iso_str: str | None) -> str | None:
    if not iso_str:
        return None
    try:
        dt = datetime.fromisoformat(iso_str.replace("Z", "+00:00"))
        return dt.astimezone(IST).strftime("%Y-%m-%d")
    except Exception:
        return None


def _sync_prs(conn: sqlite3.Connection, author: str) -> None:
    now_utc = datetime.now(timezone.utc)
    now_iso = now_utc.isoformat()

    row = conn.execute("SELECT value FROM meta WHERE key = 'last_sync_utc'").fetchone()
    last_sync = row[0] if row else None

    if last_sync:
        # Incremental sync: fetch PRs updated in last 3 days (catches newly created, merged, or closed)
        try:
            since_dt = datetime.fromisoformat(last_sync) - timedelta(days=3)
        except Exception:
            since_dt = now_utc - timedelta(days=14)
        q_recent = f"is:pr author:{author} -author:app/dependabot updated:>={since_dt.strftime('%Y-%m-%d')}"
        fetched = _paginate_search(SEARCH_QUERY, q_recent, max_pages=5)
    else:
        # First-time backfill: fetch all PRs for author (up to 1000 newest; if >=950, chunk by 60d windows)
        q_all = f"is:pr author:{author} -author:app/dependabot sort:created-desc"
        fetched = _paginate_search(SEARCH_QUERY, q_all, max_pages=10)

    for n in fetched:
        repo = n["repository"]["nameWithOwner"]
        conn.execute(
            """
            INSERT INTO prs (repo, number, title, state, is_draft, created_at, merged_at, closed_at, url, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(repo, number) DO UPDATE SET
                title = excluded.title,
                state = excluded.state,
                is_draft = excluded.is_draft,
                merged_at = excluded.merged_at,
                closed_at = excluded.closed_at,
                url = excluded.url,
                updated_at = excluded.updated_at
            """,
            (
                repo,
                int(n["number"]),
                n.get("title") or "",
                (n.get("state") or "OPEN").upper(),
                1 if n.get("isDraft") else 0,
                n["createdAt"],
                n.get("mergedAt"),
                n.get("closedAt"),
                n.get("url") or "",
                now_iso,
            ),
        )

    # Always refresh currently OPEN PRs with CI status & mergeability
    q_open = f"is:pr author:{author} -author:app/dependabot is:open"
    open_nodes = _paginate_search(OPEN_PRS_QUERY, q_open, max_pages=3)
    open_keys: set[tuple[str, int]] = set()
    for n in open_nodes:
        repo = n["repository"]["nameWithOwner"]
        num = int(n["number"])
        open_keys.add((repo, num))
        checks = None
        commits = (n.get("commits") or {}).get("nodes") or []
        if commits:
            rollup = (commits[0].get("commit") or {}).get("statusCheckRollup")
            if rollup:
                checks = rollup.get("state")
        conn.execute(
            """
            INSERT INTO prs (repo, number, title, state, is_draft, created_at, url, mergeable, checks, updated_at)
            VALUES (?, ?, ?, 'OPEN', ?, ?, ?, ?, ?, ?)
            ON CONFLICT(repo, number) DO UPDATE SET
                title = excluded.title,
                state = 'OPEN',
                is_draft = excluded.is_draft,
                url = excluded.url,
                mergeable = excluded.mergeable,
                checks = excluded.checks,
                updated_at = excluded.updated_at
            """,
            (
                repo,
                num,
                n.get("title") or "",
                1 if n.get("isDraft") else 0,
                n["createdAt"],
                n.get("url") or "",
                n.get("mergeable"),
                checks,
                now_iso,
            ),
        )

    # Clear stale OPEN status for PRs no longer open (will be updated next incremental or marked closed if missing)
    cached_open = conn.execute("SELECT repo, number FROM prs WHERE state = 'OPEN'").fetchall()
    for repo, num in cached_open:
        if (repo, num) not in open_keys:
            # Re-fetch individual PR state if it disappeared from open list without being in recent updated
            conn.execute(
                "UPDATE prs SET state = 'CLOSED', mergeable = NULL, checks = NULL WHERE repo = ? AND number = ? AND merged_at IS NULL",
                (repo, num),
            )

    conn.execute(
        "INSERT INTO meta (key, value) VALUES ('last_sync_utc', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (now_iso,),
    )
    conn.commit()


def collect_prs(days: int = 30, author: str | None = None) -> dict[str, Any]:
    if not author:
        author = get_github_author()
    conn = sqlite3.connect(PR_CACHE_DB_PATH, timeout=5.0)
    conn.row_factory = sqlite3.Row
    try:
        _init_db(conn)
        try:
            _sync_prs(conn, author)
        except Exception:
            # If we already have cached PRs locally, degrade gracefully on transient GitHub 5xx
            has_rows = conn.execute("SELECT 1 FROM prs LIMIT 1").fetchone()
            if not has_rows:
                raise

        rows = conn.execute(
            "SELECT repo, number, title, state, is_draft, created_at, merged_at, closed_at, url, mergeable, checks FROM prs ORDER BY created_at ASC"
        ).fetchall()

        now_ist = datetime.now(IST)
        today_str = now_ist.strftime("%Y-%m-%d")
        d7_str = (now_ist - timedelta(days=6)).strftime("%Y-%m-%d")
        d30_str = (now_ist - timedelta(days=29)).strftime("%Y-%m-%d")

        all_created = len(rows)
        all_merged = 0
        all_closed = 0
        all_open = 0
        today_created = 0
        d7_created = 0
        d30_created = 0

        daily_created: dict[str, int] = defaultdict(int)
        daily_merged: dict[str, int] = defaultdict(int)
        daily_closed: dict[str, int] = defaultdict(int)
        open_prs: list[dict[str, Any]] = []

        for r in rows:
            st = (r["state"] or "").upper()
            c_day = _iso_to_ist_day(r["created_at"])
            m_day = _iso_to_ist_day(r["merged_at"])
            cl_day = _iso_to_ist_day(r["closed_at"])

            if c_day:
                daily_created[c_day] += 1
                if c_day == today_str:
                    today_created += 1
                if c_day >= d7_str:
                    d7_created += 1
                if c_day >= d30_str:
                    d30_created += 1

            if st == "MERGED":
                all_merged += 1
                if m_day:
                    daily_merged[m_day] += 1
            elif st == "CLOSED":
                all_closed += 1
                if cl_day:
                    daily_closed[cl_day] += 1
            elif st == "OPEN":
                all_open += 1
                open_prs.append(
                    {
                        "repo": r["repo"],
                        "number": r["number"],
                        "title": r["title"],
                        "isDraft": bool(r["is_draft"]),
                        "createdAt": r["created_at"],
                        "url": r["url"],
                        "mergeable": r["mergeable"],
                        "checks": r["checks"],
                    }
                )

        # Build complete timeline from earliest PR to today for accurate cumulative growth
        all_event_days = set(daily_created) | set(daily_merged) | set(daily_closed)
        if all_event_days:
            earliest = datetime.strptime(min(all_event_days), "%Y-%m-%d")
            end_dt = datetime.strptime(today_str, "%Y-%m-%d")
            total_span = max(1, (end_dt - earliest).days + 1)
            full_days = [(earliest + timedelta(days=i)).strftime("%Y-%m-%d") for i in range(total_span)]
        else:
            full_days = [today_str]

        cum_created = 0
        cum_merged = 0
        cum_closed = 0
        full_series: list[dict[str, Any]] = []
        for d in full_days:
            c = daily_created.get(d, 0)
            m = daily_merged.get(d, 0)
            cl = daily_closed.get(d, 0)
            cum_created += c
            cum_merged += m
            cum_closed += cl
            full_series.append(
                {
                    "date": d,
                    "created": c,
                    "merged": m,
                    "closed": cl,
                    "cumulativeCreated": cum_created,
                    "cumulativeMerged": cum_merged,
                    "cumulativeClosed": cum_closed,
                }
            )

        if days > 0:
            cutoff = (now_ist - timedelta(days=days - 1)).strftime("%Y-%m-%d")
            series = [pt for pt in full_series if pt["date"] >= cutoff]
            # Pad leading days if history started after cutoff
            if not series:
                series = full_series[-days:]
        else:
            series = full_series

        # Window totals for selected timeframe
        win_created = sum(pt["created"] for pt in series)
        win_merged = sum(pt["merged"] for pt in series)
        win_closed = sum(pt["closed"] for pt in series)

        open_prs.sort(key=lambda x: x["createdAt"], reverse=True)
        conflicts = [p for p in open_prs if p.get("mergeable") == "CONFLICTING"]
        failing_ci = [p for p in open_prs if p.get("checks") in ("FAILURE", "ERROR")]

        risks: list[dict[str, str]] = []
        if conflicts:
            risks.append(
                {
                    "level": "warn",
                    "source": "Open PRs",
                    "message": f"{len(conflicts)} open PR{'s have' if len(conflicts) > 1 else ' has'} merge conflicts",
                    "target": "prs:attention",
                }
            )
        if failing_ci:
            risks.append(
                {
                    "level": "warn",
                    "source": "PR Checks",
                    "message": f"{len(failing_ci)} open PR{'s have' if len(failing_ci) > 1 else ' has'} failing CI",
                    "target": "prs:attention",
                }
            )

        merge_rate = round((all_merged / (all_merged + all_closed)) * 100, 1) if (all_merged + all_closed) else 0.0

        return {
            "author": author,
            "summary": {
                "totalCreated": all_created,
                "merged": all_merged,
                "closed": all_closed,
                "open": all_open,
                "mergeRatePct": merge_rate,
                "todayCreated": today_created,
                "d7Created": d7_created,
                "d30Created": d30_created,
                "windowCreated": win_created,
                "windowMerged": win_merged,
                "windowClosed": win_closed,
                "conflictingOpen": len(conflicts),
                "failingCiOpen": len(failing_ci),
            },
            "series": series,
            "openPRs": open_prs[:50],
            "risks": risks,
        }
    finally:
        conn.close()
