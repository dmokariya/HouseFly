#!/bin/bash
# Installs the HouseFly launchd agent. RunAtLoad=false and KeepAlive=false: launchd does
# NOT start the app at login and does NOT restart it after a crash. PowerStation is the
# only on/off supervisor (bootstrap to start, bootout to stop).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$ROOT/launchd/com.housefly.server.plist"
DEST="$HOME/Library/LaunchAgents/com.housefly.server.plist"
UID_NUM="$(id -u)"
NODE_BIN="$(command -v node || echo "/opt/homebrew/bin/node")"

if [[ ! -f "$SRC" ]]; then
  echo "missing plist: $SRC" >&2
  exit 1
fi

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"

# Generate destination plist dynamically with current user and node paths
sed -e "s|/opt/homebrew/bin/node|$NODE_BIN|g" \
    -e "s|/Users/dinesh/Documents/GitHub/HouseFly|$ROOT|g" \
    -e "s|/Users/dinesh/Library/Logs|$HOME/Library/Logs|g" \
    "$SRC" > "$DEST"

launchctl bootout "gui/$UID_NUM/com.housefly.server" 2>/dev/null || true
launchctl bootstrap "gui/$UID_NUM" "$DEST"

echo "installed $DEST"
echo "the agent is loaded (RunAtLoad=false, KeepAlive=false)."
echo "PowerStation is the only supervisor; nothing starts or restarts the app by itself."
