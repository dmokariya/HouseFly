-- 013: persist the spot zero-commission-on-buy flag so the backtest does not charge
-- a fee that the exchange does not.
ALTER TABLE products ADD COLUMN zero_commission_on_buy INTEGER NOT NULL DEFAULT 0;
