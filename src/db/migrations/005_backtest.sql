-- 005_backtest: backtest runs, per-cell results and trade journal.

CREATE TABLE IF NOT EXISTS backtest_runs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  status       TEXT NOT NULL,
  options_json TEXT,
  summary_json TEXT,
  report_md    TEXT,
  error        TEXT
);

CREATE TABLE IF NOT EXISTS backtest_cells (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id            INTEGER NOT NULL,
  strategy_id       TEXT NOT NULL,
  market_type       TEXT NOT NULL,
  regime            TEXT NOT NULL,
  trades            INTEGER NOT NULL,
  wins              INTEGER NOT NULL,
  losses            INTEGER NOT NULL,
  win_rate          REAL,
  gross_pnl         REAL,
  fees              REAL,
  spread_cost       REAL,
  slippage_cost     REAL,
  funding_cost      REAL,
  net_pnl           REAL,
  profit_factor     REAL,
  expectancy        REAL,
  avg_win           REAL,
  avg_loss          REAL,
  payoff            REAL,
  max_dd_pct        REAL,
  consistency       REAL,
  friction_multiple REAL,
  sharpe            REAL,
  lcb               REAL,
  stability         REAL,
  gated             INTEGER NOT NULL,
  gate_reasons_json TEXT,
  wf_json           TEXT,
  symbols_json      TEXT,
  funding_excluded  INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_backtest_cells_run ON backtest_cells(run_id);
CREATE INDEX IF NOT EXISTS idx_backtest_cells_strategy ON backtest_cells(run_id, strategy_id);

CREATE TABLE IF NOT EXISTS backtest_trades (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id         INTEGER NOT NULL,
  strategy_id    TEXT NOT NULL,
  symbol         TEXT NOT NULL,
  market_type    TEXT NOT NULL,
  regime         TEXT,
  side           TEXT,
  entry_ts       INTEGER,
  exit_ts        INTEGER,
  entry          REAL,
  exit           REAL,
  qty            REAL,
  gross_pnl      REAL,
  fees           REAL,
  spread_cost    REAL,
  slippage_cost  REAL,
  funding_cost   REAL,
  net_pnl        REAL,
  exit_reason    TEXT,
  mfe_pct        REAL,
  mae_pct        REAL,
  partial        INTEGER,
  liquidation    INTEGER
);

CREATE INDEX IF NOT EXISTS idx_backtest_trades_run ON backtest_trades(run_id);
CREATE INDEX IF NOT EXISTS idx_backtest_trades_strategy ON backtest_trades(run_id, strategy_id);
