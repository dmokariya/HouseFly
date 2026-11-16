-- 002_market: market data, universe scores and instrument regimes.

CREATE TABLE IF NOT EXISTS products (
  id                    INTEGER PRIMARY KEY,
  symbol                TEXT NOT NULL UNIQUE,
  description           TEXT,
  contract_type         TEXT NOT NULL,
  market_type           TEXT NOT NULL,
  state                 TEXT,
  trading_status        TEXT,
  underlying            TEXT,
  quote_asset           TEXT,
  tick_size             TEXT,
  contract_value        TEXT,
  contract_unit_currency TEXT,
  taker_fee             REAL,
  maker_fee             REAL,
  initial_margin        TEXT,
  maintenance_margin    TEXT,
  max_leverage          REAL,
  tags_json             TEXT,
  tradeable             INTEGER NOT NULL DEFAULT 0,
  updated_at            INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_products_market ON products(market_type, tradeable);

CREATE TABLE IF NOT EXISTS ticker_snapshots (
  symbol        TEXT PRIMARY KEY,
  ts            INTEGER NOT NULL,
  mark_price    REAL,
  price         REAL,
  open24h       REAL,
  high24h       REAL,
  low24h        REAL,
  volume        REAL,
  turnover_usd  REAL,
  oi            REAL,
  oi_value      REAL,
  funding_rate  REAL,
  best_bid      REAL,
  best_ask      REAL,
  bid_size      REAL,
  ask_size      REAL,
  spot_price    REAL,
  raw_json      TEXT
);

CREATE TABLE IF NOT EXISTS candles (
  symbol     TEXT NOT NULL,
  resolution TEXT NOT NULL,
  ts         INTEGER NOT NULL,
  open       REAL NOT NULL,
  high       REAL NOT NULL,
  low        REAL NOT NULL,
  close      REAL NOT NULL,
  volume     REAL,
  PRIMARY KEY (symbol, resolution, ts)
);

CREATE INDEX IF NOT EXISTS idx_candles_resolution_ts ON candles(resolution, ts);

CREATE TABLE IF NOT EXISTS universe_scores (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           INTEGER NOT NULL,
  symbol       TEXT NOT NULL,
  market_type  TEXT NOT NULL,
  score        REAL NOT NULL,
  eligible     INTEGER NOT NULL,
  reasons_json TEXT,
  metrics_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_universe_ts ON universe_scores(ts);
CREATE INDEX IF NOT EXISTS idx_universe_symbol_ts ON universe_scores(symbol, ts);

CREATE TABLE IF NOT EXISTS instrument_regimes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          INTEGER NOT NULL,
  symbol      TEXT NOT NULL,
  regime      TEXT NOT NULL,
  confidence  REAL NOT NULL,
  inputs_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_regime_symbol_ts ON instrument_regimes(symbol, ts);

CREATE TABLE IF NOT EXISTS sync_state (
  key        TEXT PRIMARY KEY,
  value_json TEXT,
  updated_at INTEGER NOT NULL
);
