# ccserver

[![License: MIT](https://img.shields.io/badge/License-MIT-d97757.svg)](LICENSE)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-3d7a5e.svg)](#requirements)
[![Zero Dependencies](https://img.shields.io/badge/Backend-Zero%20Dependencies-4a6b8a.svg)](#architecture)
[![PRs Welcome](https://img.shields.io/badge/PRs-Welcome-10a37f.svg)](#contributing)

A lightweight, **strictly on-demand** telemetry dashboard for self-hosted AI coding workstations. Designed for a single two-second glance over Tailscale: host health, provider usage limits, GitHub PR velocity, T3 Code orchestration activity, and `ccusage` token/spend analytics — without launching agents or polling in the background.

<p align="center">
  <img src="./docs/screenshots/hero-dark.png" width="100%" alt="ccserver running in a desktop browser over Tailscale alongside the mobile view, showing hero KPIs, host health, provider usage limits, T3 Code orchestration trends, and GitHub PR growth" />
</p>

| Dark mode | Light mode |
| :---: | :---: |
| <img src="./docs/screenshots/dashboard-dark.png" alt="ccserver full dashboard in dark mode" width="100%" /> | <img src="./docs/screenshots/dashboard-light.png" alt="ccserver full dashboard in light mode" width="100%" /> |

<p align="center"><sub>Screenshots use synthetic sample data. Press <code>t</code> in the app to switch between light and dark themes.</sub></p>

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
| **Provider Limits** | • **Antigravity**: one card per Antigravity instance in T3 Code's `settings.json` (`providerInstances`), each read with T3's bundled `antigravity` CLI under that instance's `usage-home`. With no T3 instances, or `CCSERVER_AGY_BIN` set, one card from: `CCSERVER_AGY_BIN` override → standalone `agy` (`PATH` & standard bin dirs) → T3 Code's bundled CLI across `usage-home` profiles<br>• **Claude**: `~/.claude/.credentials.json` (`oauth/usage`)<br>• **Codex**: `~/.codex/auth.json` (`wham/usage`)<br>• **Cursor**: `~/.config/cursor/auth.json` (`GetCurrentPeriodUsage`) | Dedicated card per provider with health badge (`Healthy` / `Watch` / `Low` / `Depleted`), remaining capacity bars, reset countdowns, and vertical pace ticks. Claude also shows weekly limits for models when the API reports them. |
| **Machine & Services** | `/proc/uptime`, `/proc/meminfo`, `df`, `systemctl --user` | Full-width 4-tile host strip: uptime & load averages, RAM usage, NVMe & projects storage, and `systemd --user` service status |
| **PR Growth** | `gh api graphql` + local SQLite cache (`data/pr_cache.sqlite`) | Cross-repo Created / Merged / Closed / Open PRs, Cumulative vs Daily chart, and an Open PR triage list with **Needs Attention** filter (merge conflicts & failing CI) |
| **Orchestration** | Read-only SQLite (`~/.t3/userdata/statev2.sqlite?mode=ro`) | Daily Bars / Trend chart (auto-trimming empty leading days), 4-stat summary strip, active runs, and provider thread share bar |
| **Spend, Models & $/PR** | `ccusage daily --json --by-agent` (requires [`ccusage`](#external-tools)) | Stacked daily Cost/Tokens chart, dedicated **Top Models** breakdown, and switchable **Providers** / **$/PR** efficiency panel |

### Shortcuts & Interactions

- **Clickable Notifications**: Open the top-bar notification bell popover (right of the theme toggle on desktop and mobile) and click any alert (low quota, merge conflicts, failing CI) to scroll to and highlight the exact card or PR list.
- **Keyboard Shortcuts**: `r` refreshes all panels, `t` toggles light/dark theme, `Esc` closes the notification popover and clears an active highlight.

---

## Requirements

- **Python 3.10+** (standard library only). The server needs no other tool to start.
- **Linux** with `/proc`, `df` and `systemctl --user` for the Machine & Services panel and the service installer.

### External tools

A missing tool only affects its own panels; the server still starts and the rest keep working.

| Tool | Needed | Panels it powers |
|---|---|---|
| [`ccusage`](https://github.com/ryoppippi/ccusage) | **Required** for the spend panels | API-Eq Spend, Cost / Merged PR, Spend & Tokens, Top Models, Breakdown. Cursor spend needs it too, although that data comes from T3 Code's cache |
| [`gh`](https://cli.github.com/), signed in | For pull request data | PRs Merged, PR Growth, Cost / Merged PR |
| [T3 Code](https://github.com/pingdotgg/t3code) | Optional | Sub-agents, Orchestration, Cursor spend in the spend panels |
| [`agy`](https://antigravity.google/docs/getting-started?tab=cli) 1.1.11 or newer | Optional | Antigravity card in Provider Limits (not needed if T3 Code already has Antigravity set up) |
| [Claude Code](https://code.claude.com/docs/en/setup), signed in | Optional | Claude card in Provider Limits |
| [Codex CLI](https://github.com/openai/codex), signed in | Optional | Codex card in Provider Limits |
| [Cursor CLI](https://cursor.com/cli), signed in | Optional | Cursor card in Provider Limits |
| [Tailscale](https://tailscale.com/download/linux) | Optional | No panel; private HTTPS access from your other devices |

Install and check each one you want:

```bash
# Python: install 3.10 or newer from your distribution
python3 --version

# ccusage (needs Node.js and npm: https://nodejs.org/)
npm install -g ccusage
ccusage --version
ccusage daily --json --by-agent          # prints your usage data

# GitHub CLI: install from https://github.com/cli/cli#installation
gh auth login
gh auth status

# T3 Code: run `t3` once so it creates its database
curl -fsSL https://t3.codes/install.sh | sh
t3
test -f ~/.t3/userdata/statev2.sqlite && echo found

# Antigravity CLI: run `agy` once and sign in
curl -fsSL https://antigravity.google/cli/install.sh | bash
agy --version

# Claude Code: run `claude` once and sign in
curl -fsSL https://claude.ai/install.sh | bash
test -f ~/.claude/.credentials.json && echo found

# Codex CLI
npm install -g @openai/codex
codex login
test -f ~/.codex/auth.json && echo found

# Cursor CLI
curl https://cursor.com/install -fsS | bash
cursor-agent login
test -f ~/.config/cursor/auth.json && echo found

# Tailscale
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
tailscale status
```

---

## Quick Start

Setting up with a coding agent, or want a check after every step? Follow [AGENTS.md](AGENTS.md).

```bash
git clone https://github.com/rishi23root/ccserver.git
cd ccserver
python3 -m server.app
```

Open `http://127.0.0.1:2300` in your browser.

### Install as a `systemd --user` Service + Tailscale HTTPS

```bash
chmod +x scripts/install.sh
./scripts/install.sh                     # or: ./scripts/install.sh --with-ccusage

# Expose privately on your tailnet (HTTPS, tailnet-only)
tailscale serve --bg --https=2300 http://127.0.0.1:2300
```

If `ccusage` is not on `PATH`, the script says how to install it and carries on. With `--with-ccusage` it runs `npm install -g ccusage` first. If you install `ccusage` later, run the script again so the service `PATH` includes it.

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
| `CCSERVER_AGY_BIN` | Auto-discovered | Explicit path or command name for the Antigravity CLI. Setting it turns off the per-instance T3 cards. Unset: one card per T3 Antigravity instance, else it falls back to standalone `agy` on `PATH`/standard bin dirs, then T3 Code's bundled `antigravity` across available `usage-home` profiles |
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
├── AGENTS.md                   # Ordered setup steps with checks
└── LICENSE                     # MIT
```

---

## Contributing

Pull requests and issues are welcome! Whether it's a new provider collector, UI polish, bug fix, or documentation improvement, feel free to open a PR.

---

## License

Free and open source under the [MIT License](LICENSE).
