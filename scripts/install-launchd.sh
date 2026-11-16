#!/bin/bash
# Installs the HouseFly launchd agent. RunAtLoad=false: launchd does NOT start the app
# at login; PowerStation starts it on demand (launchctl kickstart com.housefly.server).
set -euo pipefail

ROOT="/Users/dinesh/Documents/GitHub/HouseFly"
SRC="$ROOT/launchd/com.housefly.server.plist"
DEST="$HOME/Library/LaunchAgents/com.housefly.server.plist"
UID_NUM="$(id -u)"

if [[ ! -f "$SRC" ]]; then
  echo "missing plist: $SRC" >&2
  exit 1
fi

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cp "$SRC" "$DEST"

launchctl bootout "gui/$UID_NUM/com.housefly.server" 2>/dev/null || true
launchctl bootstrap "gui/$UID_NUM" "$DEST"

echo "installed $DEST"
echo "the agent is loaded but not running (RunAtLoad=false)."
echo "PowerStation starts it with: launchctl kickstart gui/$UID_NUM/com.housefly.server"
