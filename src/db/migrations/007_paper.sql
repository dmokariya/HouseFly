-- 007_paper: multi-asset paper wallet, orders, fills, positions, Break sessions.

ALTER TABLE positions ADD COLUMN strategy_id TEXT;
ALTER TABLE positions ADD COLUMN signal_id INTEGER;
ALTER TABLE positions ADD COLUMN side TEXT;
ALTER TABLE positions ADD COLUMN qty REAL;
ALTER TABLE positions ADD COLUMN entry_price REAL;
ALTER TABLE positions ADD COLUMN notional REAL;
ALTER TABLE positions ADD COLUMN margin REAL;
ALTER TABLE positions ADD COLUMN leverage REAL;
ALTER TABLE positions ADD COLUMN stop REAL;
ALTER TABLE positions ADD COLUMN target REAL;
ALTER TABLE positions ADD COLUMN liquidation REAL;
ALTER TABLE positions ADD COLUMN mfe_pct REAL DEFAULT 0;
ALTER TABLE positions ADD COLUMN mae_pct REAL DEFAULT 0;
ALTER TABLE positions ADD COLUMN fees_entry REAL DEFAULT 0;
ALTER TABLE positions ADD COLUMN fees_exit REAL DEFAULT 0;
ALTER TABLE positions ADD COLUMN funding_paid REAL DEFAULT 0;
ALTER TABLE positions ADD COLUMN tds_estimate REAL DEFAULT 0;
ALTER TABLE positions ADD COLUMN regime TEXT;
ALTER TABLE positions ADD COLUMN exit_price REAL;
ALTER TABLE positions ADD COLUMN exit_reason TEXT;
ALTER TABLE positions ADD COLUMN gross_pnl REAL;
ALTER TABLE positions ADD COLUMN net_pnl REAL;
ALTER TABLE positions ADD COLUMN time_stop_hours REAL;
ALTER TABLE positions ADD COLUMN manual INTEGER DEFAULT 0;
ALTER TABLE positions ADD COLUMN break_session_id INTEGER;
ALTER TABLE positions ADD COLUMN last_price REAL;
ALTER TABLE positions ADD COLUMN updated_at INTEGER;

CREATE INDEX IF NOT EXISTS idx_positions_symbol ON positions(symbol, status);
CREATE INDEX IF NOT EXISTS idx_positions_strategy ON positions(strategy_id, status);

CREATE TABLE IF NOT EXISTS wallets (
  asset      TEXT PRIMARY KEY,
  available  REAL NOT NULL DEFAULT 0,
  reserved   REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ledger (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  ts            INTEGER NOT NULL,
  mode          TEXT NOT NULL DEFAULT 'paper',
  asset         TEXT NOT NULL,
  type          TEXT NOT NULL,
  amount        REAL NOT NULL,
  balance_after REAL NOT NULL,
  ref_type      TEXT,
  ref_id        INTEGER,
  note          TEXT
);

CREATE INDEX IF NOT EXISTS idx_ledger_ts ON ledger(ts);
CREATE INDEX IF NOT EXISTS idx_ledger_asset ON ledger(asset, ts);

CREATE TABLE IF NOT EXISTS orders (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  client_order_id TEXT NOT NULL UNIQUE,
  ts             INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  mode           TEXT NOT NULL DEFAULT 'paper',
  market_type    TEXT NOT NULL,
  symbol         TEXT NOT NULL,
  side           TEXT NOT NULL,
  order_type     TEXT NOT NULL DEFAULT 'market',
  qty            REAL NOT NULL,
  filled_qty     REAL NOT NULL DEFAULT 0,
  price          REAL,
  avg_fill_price REAL,
  state          TEXT NOT NULL,
  fee            REAL NOT NULL DEFAULT 0,
  reason         TEXT,
  strategy_id    TEXT,
  signal_id      INTEGER,
  intent_json    TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_signal
  ON orders(signal_id) WHERE signal_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_ts ON orders(ts);
CREATE INDEX IF NOT EXISTS idx_orders_state ON orders(state);

CREATE TABLE IF NOT EXISTS fills (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  ts       INTEGER NOT NULL,
  qty      REAL NOT NULL,
  price    REAL NOT NULL,
  fee      REAL NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_fills_order ON fills(order_id);

CREATE TABLE IF NOT EXISTS break_sessions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at INTEGER NOT NULL,
  ended_at   INTEGER,
  status     TEXT NOT NULL,
  note       TEXT
);

CREATE TABLE IF NOT EXISTS break_dispositions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  INTEGER NOT NULL,
  position_id INTEGER NOT NULL,
  action      TEXT NOT NULL,
  decided_at  INTEGER NOT NULL,
  note        TEXT,
  UNIQUE(session_id, position_id)
);
