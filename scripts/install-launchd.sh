#!/bin/bash
# Installs the HouseFly launchd agent. RunAtLoad=false and KeepAlive=true: launchd does
# NOT start the app at login, but it does restart it after a crash. PowerStation is
# the only on/off supervisor (bootstrap to start, bootout to stop).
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
echo "the agent is loaded (RunAtLoad=false, KeepAlive=true)."
echo "PowerStation is the only on/off supervisor; launchd restarts the app only after a crash."
