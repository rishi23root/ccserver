# ccserver

A lightweight, strictly on-demand telemetry dashboard for `backroom`, designed in a clean Claude-style editorial UI and served over Tailscale.

**Zero background polling**: the server stays idle in memory and only fetches metrics when you open or refresh the dashboard, backed by per-collector TTL caching, single-flight deduplication, and exponential backoff.

## What It Shows

1. **Machine & Services** — Uptime, 1/5/15m load average, RAM, NVMe & `/mnt/projects` disk usage, `systemd --user` status (`t3code.service`, `ccserver.service`), and automatic risk alerts.
2. **Provider Usage Limits** — On-demand 5-hour & weekly remaining quotas with pace markers and reset timers for:
   - **Antigravity** (`agy --print /usage --output-format json`)
   - **Codex** (`chatgpt.com/backend-api/wham/usage`)
   - **Claude** (`api.anthropic.com/api/oauth/usage`, cached with 429 backoff)
   - **Cursor** (local T3 Cursor usage cache)
3. **PR Growth** — Cross-repo GitHub PR analytics (`author:rishi23root`, excluding `dependabot[bot]`) with local SQLite history caching, Cumulative Growth vs Daily Throughput charts, and open PR CI/conflict flags.
4. **Orchestration & Sessions** — Read-only SQLite metrics from `~/.t3/userdata/statev2.sqlite`: threads generated, provider sessions, sub-agents called, active runs, and orchestration leverage ratio.
5. **Token & Spend Overview (`ccusage`)** — Stacked daily provider cost/token chart and Today / 7d / All-Time summary table.

## Running Locally

```bash
python3 -m server.app
# Listening on http://127.0.0.1:7777
```

## Deploying on `backroom` (systemd + Tailscale Serve)

```bash
mkdir -p ~/.config/systemd/user
cp deploy/ccserver.service ~/.config/systemd/user/ccserver.service
systemctl --user daemon-reload
systemctl --user enable --now ccserver.service

# Expose on tailnet-only HTTPS port 7777 (note: 6666 is blocked by browsers as IRC ERR_UNSAFE_PORT)
tailscale serve --bg --https=7777 http://127.0.0.1:7777
```

Access from any device on your tailnet at:
`https://backroom.angelfish-teeth.ts.net:7777`

## API Endpoints

All endpoints accept `?refresh=1` to bypass the TTL cache (while still respecting single-flight and rate-limit backoff):

- `GET /api/health`
- `GET /api/system`
- `GET /api/limits`
- `GET /api/prs?days=30` (`14`, `30`, `90`, `all`)
- `GET /api/sessions?days=30`
- `GET /api/ccusage?days=30`
