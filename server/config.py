from __future__ import annotations

import os
import subprocess
from datetime import timedelta, timezone
from functools import lru_cache
from pathlib import Path


@lru_cache(maxsize=1)
def get_github_author() -> str:
    env_val = os.environ.get("CCSERVER_GITHUB_AUTHOR", "").strip()
    if env_val:
        return env_val
    try:
        res = subprocess.run(
            ["gh", "api", "user", "--jq", ".login"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            return res.stdout.strip()
    except Exception:
        pass
    return ""

ROOT_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = ROOT_DIR / "web"
DATA_DIR = Path(os.environ.get("CCSERVER_DATA_DIR", ROOT_DIR / "data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)

HOST = os.environ.get("CCSERVER_HOST", "127.0.0.1")
PORT = int(os.environ.get("CCSERVER_PORT", "2300"))

HOME = Path.home()
AGY_BIN = os.environ.get("CCSERVER_AGY_BIN", "").strip()
T3_USERDATA_DIR = Path(os.environ.get("T3_USERDATA_DIR", HOME / ".t3" / "userdata"))
T3_SQLITE_PATH = T3_USERDATA_DIR / "statev2.sqlite"
CURSOR_AUTH_PATH = HOME / ".config" / "cursor" / "auth.json"
CURSOR_CLI_CONFIG_PATH = HOME / ".cursor" / "cli-config.json"
CLAUDE_CREDS_PATH = HOME / ".claude" / ".credentials.json"
CODEX_AUTH_PATH = HOME / ".codex" / "auth.json"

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
