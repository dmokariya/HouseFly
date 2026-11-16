-- 008_edge: Edge Score history, streaks, promotions, allocation and idle regime.

ALTER TABLE positions ADD COLUMN spread_cost REAL DEFAULT 0;
ALTER TABLE positions ADD COLUMN slippage_cost REAL DEFAULT 0;

CREATE TABLE IF NOT EXISTS edge_scores (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  ts                  INTEGER NOT NULL,
  strategy_id         TEXT NOT NULL,
  regime              TEXT NOT NULL,
  market_type         TEXT NOT NULL,
  source              TEXT NOT NULL,
  trades              INTEGER NOT NULL,
  wins                INTEGER NOT NULL,
  losses              INTEGER NOT NULL,
  win_rate            REAL,
  gross_pnl           REAL,
  fees                REAL,
  funding_cost        REAL,
  spread_cost         REAL,
  slippage_cost       REAL,
  net_pnl             REAL,
  profit_factor       REAL,
  expectancy          REAL,
  avg_win             REAL,
  avg_loss            REAL,
  payoff              REAL,
  lcb                 REAL,
  max_dd_pct          REAL,
  consistency         REAL,
  friction_multiple   REAL,
  stability           REAL,
  score               REAL,
  rank_pct            REAL,
  state               TEXT NOT NULL,
  gate_reasons_json   TEXT,
  metrics_json        TEXT
);

CREATE INDEX IF NOT EXISTS idx_edge_ts ON edge_scores(ts);
CREATE INDEX IF NOT EXISTS idx_edge_cell ON edge_scores(strategy_id, regime, market_type, source, ts);

CREATE TABLE IF NOT EXISTS edge_streaks (
  strategy_id  TEXT NOT NULL,
  regime       TEXT NOT NULL,
  market_type  TEXT NOT NULL,
  source       TEXT NOT NULL,
  pass_streak  INTEGER NOT NULL DEFAULT 0,
  fail_streak  INTEGER NOT NULL DEFAULT 0,
  last_day     TEXT,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (strategy_id, regime, market_type, source)
);

CREATE TABLE IF NOT EXISTS strategy_promotions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           INTEGER NOT NULL,
  strategy_id  TEXT NOT NULL,
  regime       TEXT NOT NULL,
  market_type  TEXT NOT NULL,
  from_state   TEXT NOT NULL,
  to_state     TEXT NOT NULL,
  score        REAL,
  rank_pct     REAL,
  reasons_json TEXT,
  actor        TEXT
);

CREATE INDEX IF NOT EXISTS idx_promotions_ts ON strategy_promotions(ts);

CREATE TABLE IF NOT EXISTS allocations (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           INTEGER NOT NULL,
  strategy_id  TEXT NOT NULL,
  regime       TEXT NOT NULL,
  market_type  TEXT NOT NULL,
  wallet       TEXT NOT NULL,
  equity       REAL NOT NULL,
  budget       REAL NOT NULL,
  weight       REAL NOT NULL,
  edge_score   REAL,
  caps_json    TEXT,
  reason       TEXT
);

CREATE INDEX IF NOT EXISTS idx_allocations_ts ON allocations(ts);

CREATE TABLE IF NOT EXISTS idle_regime (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           INTEGER NOT NULL,
  wallet       TEXT NOT NULL,
  active       INTEGER NOT NULL,
  reason       TEXT,
  details_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_idle_ts ON idle_regime(ts);
