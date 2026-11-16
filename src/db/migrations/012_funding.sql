-- 012_funding: per-product funding interval and clamp for backtests.

ALTER TABLE products ADD COLUMN funding_interval_seconds INTEGER;
ALTER TABLE products ADD COLUMN funding_clamp_value REAL;

ALTER TABLE positions ADD COLUMN last_funding_ts INTEGER;
