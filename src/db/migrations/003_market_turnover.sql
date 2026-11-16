-- 003_market_turnover: spot turnover is INR-quoted; tickers expose a USD-equivalent only.
ALTER TABLE ticker_snapshots ADD COLUMN turnover_inr REAL;
