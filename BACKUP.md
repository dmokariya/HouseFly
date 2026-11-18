# HouseFly — backup & restore

Canonical rules: `~/Dashboard/TradingBackups/BACKUP-RULES.md`. All archives go to `~/Dashboard/TradingBackups/HouseFly/`.

## What is backed up
SQLite database, config, state

Archive: `HouseFly-backup-YYYYMMDD-HHMMSS.zip` in `~/Dashboard/TradingBackups/HouseFly/` (one zip per run, checksummed in `SHA256SUMS`). HouseFly's own service stages loose `.db` files in `~/Library/Application Support/HouseFly/backups`; `scripts/backup.sh` publishes the zip.

## Backup
```bash
cd ~/Documents/Apps/HouseFly && bash scripts/backup.sh
```
Then verify:
```bash
unzip -t ~/Dashboard/TradingBackups/HouseFly/HouseFly-backup-*.zip
```

## Restore
Use HouseFly's restore procedure from its docs (`docs/06-SECURITY-BACKUP-OPS.md`); stop the service, restore DB, restart.

## Notes
- Never include `.env`, keys, tokens or cookies.
- Do not write backups inside this repo; `backups/` in-repo is legacy and must not be committed.
- If a backup is missed, the next scheduled run recreates it — nothing is restored from the archives deleted on 2026-11-18.
