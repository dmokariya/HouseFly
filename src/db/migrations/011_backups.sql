-- 011_backups: database backup history and integrity records.

CREATE TABLE IF NOT EXISTS backups (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  ts            INTEGER NOT NULL,
  file          TEXT NOT NULL,
  path          TEXT NOT NULL,
  size_bytes    INTEGER,
  sha256        TEXT,
  integrity_ok  INTEGER,
  status        TEXT NOT NULL,
  trigger       TEXT,
  error         TEXT,
  manifest_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_backups_ts ON backups(ts);
