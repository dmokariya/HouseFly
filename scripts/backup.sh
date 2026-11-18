#!/bin/bash
# HouseFly: publish a single zipped backup into ~/Dashboard/TradingBackups/HouseFly/
# Rules: ~/Dashboard/TradingBackups/BACKUP-RULES.md  (zip only, checksummed, no secrets)
#
# HouseFly's own backup service writes loose .db + .manifest.json files, so it
# stages them OUTSIDE the synced folder (~/Library/Application Support/HouseFly/backups)
# and this wrapper publishes one zip per run into Dashboard.
set -euo pipefail
PROJECT="HouseFly"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${BACKUP_DIR:-$HOME/Dashboard/TradingBackups/$PROJECT}"
STAGE="$HOME/Library/Application Support/HouseFly/backups"
STAMP="$(date '+%Y%m%d-%H%M%S')"
NAME="$PROJECT-backup-$STAMP.zip"
KEEP=10

mkdir -p "$DEST" "$STAGE"
( cd "$ROOT" && npm run backup-now >/dev/null )

LATEST="$(ls -1t "$STAGE"/*.db 2>/dev/null | head -1 || true)"
if [ -z "$LATEST" ]; then
  echo "HouseFly produced no backup file in $STAGE" >&2
  exit 1
fi
MANIFEST="$LATEST.manifest.json"

/usr/bin/zip -j -q -9 "$DEST/$NAME" "$LATEST"
[ -f "$MANIFEST" ] && /usr/bin/zip -j -q -9 "$DEST/$NAME" "$MANIFEST"

( cd "$DEST" && shasum -a 256 "$NAME" >> SHA256SUMS )
ls -1t "$DEST"/$PROJECT-backup-*.zip 2>/dev/null | tail -n +$((KEEP+1)) | while read -r old; do rm -f "$old"; done

echo "Backup written: $DEST/$NAME"
echo "Verify: unzip -t \"$DEST/$NAME\""
