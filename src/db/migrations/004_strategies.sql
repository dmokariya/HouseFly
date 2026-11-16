-- 004_strategies: strategy registry, shadow signals and decisions.

CREATE TABLE IF NOT EXISTS strategies (
  id                 TEXT PRIMARY KEY,
  name               TEXT NOT NULL,
  version            TEXT NOT NULL,
  state              TEXT NOT NULL DEFAULT 'shadow',
  regimes_json       TEXT,
  market_types_json  TEXT,
  params_json        TEXT,
  updated_at         INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS signals (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  ts                INTEGER NOT NULL,
  bar_ts            INTEGER NOT NULL,
  strategy_id       TEXT NOT NULL,
  version           TEXT NOT NULL,
  symbol            TEXT NOT NULL,
  market_type       TEXT NOT NULL,
  regime            TEXT,
  regime_confidence REAL,
  eligible          INTEGER NOT NULL DEFAULT 0,
  side              TEXT NOT NULL,
  entry             REAL,
  stop              REAL,
  target            REAL,
  rr                REAL,
  time_stop_hours   REAL,
  mode              TEXT NOT NULL DEFAULT 'shadow',
  status            TEXT NOT NULL,
  reasons_json      TEXT,
  features_json     TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_signals_unique
  ON signals(strategy_id, symbol, bar_ts, side);
CREATE INDEX IF NOT EXISTS idx_signals_ts ON signals(ts);
CREATE INDEX IF NOT EXISTS idx_signals_strategy ON signals(strategy_id, ts);

CREATE TABLE IF NOT EXISTS decisions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          INTEGER NOT NULL,
  strategy_id TEXT,
  symbol      TEXT,
  action      TEXT NOT NULL,
  reason      TEXT,
  detail_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_decisions_ts ON decisions(ts);
