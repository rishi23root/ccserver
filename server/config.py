from __future__ import annotations

import os
from datetime import timedelta, timezone
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = ROOT_DIR / "web"
DATA_DIR = Path(os.environ.get("CCSERVER_DATA_DIR", ROOT_DIR / "data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)

HOST = os.environ.get("CCSERVER_HOST", "127.0.0.1")
PORT = int(os.environ.get("CCSERVER_PORT", "7777"))

HOME = Path.home()
T3_USERDATA_DIR = Path(os.environ.get("T3_USERDATA_DIR", HOME / ".t3" / "userdata"))
T3_SQLITE_PATH = T3_USERDATA_DIR / "statev2.sqlite"
CURSOR_CACHE_PATH = T3_USERDATA_DIR / "usage-cursor-account-cache-v2.json"
CURSOR_CLI_CONFIG_PATH = HOME / ".cursor" / "cli-config.json"
CLAUDE_CREDS_PATH = HOME / ".claude" / ".credentials.json"
CODEX_AUTH_PATH = HOME / ".codex" / "auth.json"

GITHUB_AUTHOR = os.environ.get("CCSERVER_GITHUB_AUTHOR", "rishi23root")

IST = timezone(timedelta(hours=5, minutes=30))

# Cache TTLs in seconds (strictly on-demand, zero background polling)
TTL_SYSTEM = 10
TTL_SESSIONS = 60
TTL_LIMITS_AGY = 300
TTL_LIMITS_CODEX = 300
TTL_LIMITS_CLAUDE = 600
TTL_LIMITS_CURSOR = 120
TTL_CCUSAGE = 300
TTL_PRS = 300

SNAPSHOT_CACHE_PATH = DATA_DIR / "snapshots.json"
PR_CACHE_DB_PATH = DATA_DIR / "pr_cache.sqlite"
