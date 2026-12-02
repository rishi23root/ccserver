# ccserver

[![License: MIT](https://img.shields.io/badge/License-MIT-d97757.svg)](LICENSE)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-3d7a5e.svg)](#requirements)
[![Zero Dependencies](https://img.shields.io/badge/Backend-Zero%20Dependencies-4a6b8a.svg)](#architecture)

A lightweight, **strictly on-demand** telemetry dashboard for self-hosted AI coding workstations. Designed for a single two-second glance over Tailscale: host health, provider usage limits, GitHub PR velocity, T3 Code orchestration activity, and `ccusage` token/spend analytics — without launching agents or polling in the background.

---

## Philosophy

- **Zero background polling.** `ccserver` idles at ~16 MB RAM and does nothing until you open the page or click **Refresh**.
- **Zero Python dependencies.** Pure Python 3 standard library backend (`ThreadingHTTPServer` + `sqlite3`) and zero-build vanilla ES modules + custom SVG charts on the frontend.
- **Resilient by default.** Per-collector TTL caching, single-flight deduplication, exponential backoff on HTTP 429s, and disk-persisted snapshots so warm loads return in ~1 ms.

---

## What It Tracks

| Panel | Data Source | Details |
|---|---|---|
| **Hero KPIs** | Cross-collector rollup | Merged PRs & merge rate, Sub-agents & orchestration leverage, API-equivalent spend & tokens, and correlated Cost / Merged PR |
| **Provider Limits** | • **Antigravity**: `agy --print /usage --output-format json`<br>• **Claude**: `~/.claude/.credentials.json` (`oauth/usage`)<br>• **Codex**: `~/.codex/auth.json` (`wham/usage`)<br>• **Cursor**: `~/.config/cursor/auth.json` (`GetCurrentPeriodUsage`) | Dedicated card per provider with health badge (`Healthy` / `Watch` / `Low` / `Depleted`), remaining capacity bars, reset countdowns, and vertical pace ticks. Claude also shows weekly limits for models when the API reports them. |
| **Machine & Services** | `/proc/uptime`, `/proc/meminfo`, `df`, `systemctl --user` | Full-width 4-tile host strip: uptime & load averages, RAM usage, NVMe & projects storage, and `systemd --user` service status |
| **PR Growth** | `gh api graphql` + local SQLite cache (`data/pr_cache.sqlite`) | Cross-repo Created / Merged / Closed / Open PRs, Cumulative vs Daily chart, and an Open PR triage list with **Needs Attention** filter (merge conflicts & failing CI) |
| **Orchestration** | Read-only SQLite (`~/.t3/userdata/statev2.sqlite?mode=ro`) | Daily Bars / Trend chart (auto-trimming empty leading days), 4-stat summary strip, active runs, and provider thread share bar |
| **Spend, Models & $/PR** | `ccusage daily --json --by-agent` | Stacked daily Cost/Tokens chart, dedicated **Top Models** breakdown, and switchable **Providers** / **$/PR** efficiency panel |

### Shortcuts & Interactions

- **Clickable Alert Pills**: Click any top alert (low quota, merge conflicts, failing CI) to scroll to and highlight the exact card or PR list.
- **Keyboard Shortcuts**: `r` refreshes all panels, `t` toggles light/dark theme, `Esc` clears an active highlight.

---

## Requirements

- **Python 3.10+** (standard library only)
- Optional collectors activate automatically when their tools/credentials exist on the host:
  - [`gh`](https://cli.github.com/) (authenticated) for PR Growth
  - [`ccusage`](https://github.com/ryoppippi/ccusage) for Token & Spend analytics
  - `agy` CLI (`>= 1.1.11`) for Antigravity quotas
  - T3 Code (`~/.t3/userdata/statev2.sqlite`) for Orchestration metrics
  - Tailscale (optional, for private HTTPS access across devices)

---

## Quick Start

```bash
git clone https://github.com/rishi23root/ccserver.git
cd ccserver
python3 -m server.app
```

Open `http://127.0.0.1:2300` in your browser.

### Install as a `systemd --user` Service + Tailscale HTTPS

```bash
chmod +x scripts/install.sh
./scripts/install.sh

# Expose privately on your tailnet (HTTPS, tailnet-only)
tailscale serve --bg --https=2300 http://127.0.0.1:2300
```

> **Port tip:** Avoid ports `6665–6669` (blocked by Chrome/Safari as `ERR_UNSAFE_PORT` for IRC). Port `2300` (default) works across all desktop and mobile browsers.

---

## Configuration

All settings are optional environment variables:

| Variable | Default | Description |
|---|---|---|
| `CCSERVER_HOST` | `127.0.0.1` | Bind address |
| `CCSERVER_PORT` | `2300` | Listen port |
| `CCSERVER_GITHUB_AUTHOR` | Auto-detected via `gh api user` | GitHub username for cross-repo PR metrics |
| `CCSERVER_DATA_DIR` | `./data` | Directory for cached snapshots and PR SQLite cache |
| `T3_USERDATA_DIR` | `~/.t3/userdata` | Path to T3 Code userdata directory |

---

## API Endpoints

Every endpoint accepts `?refresh=1` to bypass the TTL cache (while still respecting single-flight locking and rate-limit backoff):

- `GET /api/health`
- `GET /api/system`
- `GET /api/limits`
- `GET /api/prs?days=30` (`7`, `14`, `30`, `90`, `all`)
- `GET /api/sessions?days=30`
- `GET /api/ccusage?days=30`

---

## Architecture

```text
ccserver/
├── server/
│   ├── app.py                  # ThreadingHTTPServer + static serving + API routes
│   ├── cache.py                # On-demand TTL + single-flight + backoff + disk cache
│   ├── config.py               # Environment & auto-detected paths
│   └── collectors/
│       ├── system.py           # Uptime, load, RAM, disks, systemd services
│       ├── limits.py           # Antigravity, Codex, Claude & Cursor quotas
│       ├── github_prs.py       # GraphQL PR collector + local SQLite history cache
│       ├── t3_sessions.py      # Read-only T3 Code SQLite metrics
│       └── ccusage.py          # ccusage daily --json --by-agent wrapper
├── web/                        # Zero-build frontend (HTML, CSS, ES modules, SVG charts)
├── deploy/ccserver.service     # Example systemd --user unit
├── scripts/install.sh          # One-step systemd installer
└── LICENSE                     # MIT
```

---

## License

Free and open source under the [MIT License](LICENSE).
