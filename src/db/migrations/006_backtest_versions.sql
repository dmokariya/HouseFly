-- 006_backtest_versions: preserve the strategy version and parameter snapshot per cell.
ALTER TABLE backtest_cells ADD COLUMN version TEXT;
ALTER TABLE backtest_cells ADD COLUMN params_json TEXT;
