#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${CCSERVER_PORT:-2300}"
HOST="${CCSERVER_HOST:-127.0.0.1}"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT_PATH="$UNIT_DIR/ccserver.service"

WITH_CCUSAGE=0
for arg in "$@"; do
  case "$arg" in
    --with-ccusage) WITH_CCUSAGE=1 ;;
    *)
      echo "Unknown option: $arg (the only option is --with-ccusage)" >&2
      exit 2
      ;;
  esac
done

# ccusage powers the spend panels. Install it only on request, before the service PATH is built.
CCUSAGE_ERROR=""
if ! command -v ccusage >/dev/null 2>&1; then
  CCUSAGE_IMPACT="Without it these panels do not work: API-Eq Spend, Cost / Merged PR, Spend & Tokens, Top Models and Breakdown."
  if [ "$WITH_CCUSAGE" -eq 0 ]; then
    echo "ccusage was not found on PATH. $CCUSAGE_IMPACT"
    echo "Install it with: npm install -g ccusage"
    echo "Then run this script again. Or let it install ccusage: ./scripts/install.sh --with-ccusage"
  elif ! command -v npm >/dev/null 2>&1; then
    CCUSAGE_ERROR="npm was not found on PATH. Install Node.js (it includes npm), then run this script again with --with-ccusage."
  elif ! npm install -g ccusage; then
    CCUSAGE_ERROR="'npm install -g ccusage' failed. Fix the npm error above (often a global directory you cannot write to), then run this script again with --with-ccusage."
  elif ! command -v ccusage >/dev/null 2>&1; then
    CCUSAGE_ERROR="npm finished, but ccusage is not on PATH. Add the bin directory under 'npm prefix -g' to PATH, then run this script again."
  else
    echo "ccusage installed: $(command -v ccusage)"
  fi
  if [ -n "$CCUSAGE_ERROR" ]; then
    echo "ccusage setup failed: $CCUSAGE_ERROR" >&2
    echo "$CCUSAGE_IMPACT" >&2
  fi
fi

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
if [ -n "$CCUSAGE_ERROR" ]; then
  echo "The service is installed, but --with-ccusage failed (see above)." >&2
  exit 1
fi
