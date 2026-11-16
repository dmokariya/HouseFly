-- 009_risk: daily loss, drawdown, breach/reset audit.

CREATE TABLE IF NOT EXISTS risk_state (
  wallet      TEXT PRIMARY KEY,
  hwm         REAL,
  day_start   REAL,
  day         TEXT,
  halted      INTEGER NOT NULL DEFAULT 0,
  suspended   INTEGER NOT NULL DEFAULT 0,
  reason      TEXT,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS risk_daily (
  day          TEXT NOT NULL,
  wallet       TEXT NOT NULL,
  equity_start REAL NOT NULL,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (day, wallet)
);

CREATE TABLE IF NOT EXISTS risk_breaches (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           INTEGER NOT NULL,
  wallet       TEXT NOT NULL,
  kind         TEXT NOT NULL,
  value        REAL,
  limit_value  REAL,
  details_json TEXT,
  resolved_at  INTEGER,
  resolved_by  TEXT
);

CREATE INDEX IF NOT EXISTS idx_risk_breaches_ts ON risk_breaches(ts);

CREATE TABLE IF NOT EXISTS risk_resets (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  ts     INTEGER NOT NULL,
  wallet TEXT NOT NULL,
  actor  TEXT,
  reason TEXT
);
