import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeProduct, normalizeTicker } from '../../src/market/products.js';

const base = {
  id: 27,
  symbol: 'BTCUSD',
  description: 'Bitcoin perpetual',
  contract_type: 'perpetual_futures',
  state: 'live',
  trading_status: 'operational',
  underlying_asset: { symbol: 'BTC' },
  quoting_asset: { symbol: 'USD' },
  tick_size: '0.5',
  contract_value: '0.001',
  contract_unit_currency: 'BTC',
  taker_commission_rate: '0.0005',
  maker_commission_rate: '0.0002',
  product_specs: { tags: [] },
};

test('crypto perps are tradeable, xStock perps are not', () => {
  assert.equal(normalizeProduct(base).tradeable, 1);
  const xstock = normalizeProduct({
    ...base,
    symbol: 'AAPLXUSD',
    product_specs: { tags: ['xStock'] },
  });
  assert.equal(xstock.market_type, 'perp');
  assert.equal(xstock.tradeable, 0);
  const tradfi = normalizeProduct({ ...base, symbol: 'TSLAXUSD', top_tag: 'tradfi' });
  assert.equal(tradfi.tradeable, 0);
});

test('only INR spot pairs are tradeable spot', () => {
  const spot = normalizeProduct({
    ...base,
    id: 123,
    symbol: 'BTC_INR',
    contract_type: 'spot',
    quoting_asset: { symbol: 'INR' },
  });
  assert.equal(spot.market_type, 'spot');
  assert.equal(spot.tradeable, 1);
  const usdtSpot = normalizeProduct({ ...base, symbol: 'BTC_USDT', contract_type: 'spot' });
  assert.equal(usdtSpot.tradeable, 0);
});

test('options are not part of the trading universe', () => {
  const option = normalizeProduct({ ...base, symbol: 'BTC-310326-70000-C', contract_type: 'call_options' });
  assert.equal(option.market_type, 'other');
  assert.equal(option.tradeable, 0);
});

test('ticker normalisation keeps quotes and funding', () => {
  const row = normalizeTicker({
    symbol: 'BTCUSD',
    mark_price: '64600.1',
    close: '64601.5',
    open: '64000',
    high: '65000',
    low: '63800',
    volume: '1200',
    turnover_usd: '50000000',
    oi: '600',
    oi_value: '38760000',
    funding_rate: '0.01',
    quotes: { best_bid: '64600', best_ask: '64601', bid_size: '10', ask_size: '12' },
    spot_price: '64610',
  });
  assert.equal(row.price, 64601.5);
  assert.equal(row.best_bid, 64600);
  assert.equal(row.funding_rate, 0.01);
  assert.equal(row.oi_value, 38_760_000);
});
