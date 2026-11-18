# HouseFly

## Backups

Follow `~/Dashboard/TradingBackups/BACKUP-RULES.md`. This project: `cd ~/Documents/Apps/HouseFly && bash scripts/backup.sh` → `~/Dashboard/TradingBackups/HouseFly/`. (`npm run backup-now` only stages loose DBs in `~/Library/Application Support/HouseFly/backups`; the wrapper publishes the zip.)
One zip per run, checksummed, never loose files, never secrets. Restore steps: `BACKUP.md`.
