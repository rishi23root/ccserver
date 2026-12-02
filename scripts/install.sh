#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${CCSERVER_PORT:-2300}"
HOST="${CCSERVER_HOST:-127.0.0.1}"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT_PATH="$UNIT_DIR/ccserver.service"

# Build a clean PATH that includes ~/.local/bin and any active Node/nvm bin dir
EXTRA_PATHS=("$HOME/.local/bin")
if command -v ccusage >/dev/null 2>&1; then
  EXTRA_PATHS+=("$(dirname "$(command -v ccusage)")")
fi
if command -v node >/dev/null 2>&1; then
  EXTRA_PATHS+=("$(dirname "$(command -v node)")")
fi
SERVICE_PATH="$(IFS=:; echo "${EXTRA_PATHS[*]}"):/usr/local/bin:/usr/bin:/bin"

mkdir -p "$UNIT_DIR"
cat > "$UNIT_PATH" <<EOF
[Unit]
Description=ccserver — On-demand machine, provider limits, orchestration & PR dashboard
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$REPO_DIR
Environment=CCSERVER_HOST=$HOST
Environment=CCSERVER_PORT=$PORT
Environment=PATH=$SERVICE_PATH
ExecStart=$(command -v python3) -m server.app
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now ccserver.service
systemctl --user restart ccserver.service

echo "ccserver.service installed and running at http://$HOST:$PORT"
if command -v tailscale >/dev/null 2>&1; then
  echo "To expose over your tailnet with HTTPS:"
  echo "  tailscale serve --bg --https=$PORT http://$HOST:$PORT"
fi
