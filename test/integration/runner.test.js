import test from 'node:test';
import assert from 'node:assert/strict';
import { bootstrap } from '../../src/bootstrap.js';
import { normalizeProduct } from '../../src/market/products.js';
import { makeTempRoot, removeTempRoot } from '../helpers/temp-root.js';

const HOUR = 3_600_000;

test('runner evaluates all 15 strategies over seeded candles', (t) => {
  const root = makeTempRoot();
  const ctx = bootstrap({
    rootDir: root,
    env: { NODE_ENV: 'test', HOUSEFLY_DISABLE_NETWORK: '1' },
  });
  t.after(async () => {
    ctx.scheduler.stop();
    ctx.db.close();
    await ctx.logger.close();
    removeTempRoot(root);
  });

  const now = Date.now();
  const hourly = Array.from({ length: 320 }, (_, i) => {
    const close = 100 + i * 0.1;
    return {
      symbol: 'BTCUSD',
      resolution: '1h',
      ts: now - (320 - i) * HOUR,
      open: close - 0.05,
      high: close * 1.004,
      low: close * 0.996,
      close,
      volume: 100,
    };
  });
  const fifteen = Array.from({ length: 420 }, (_, i) => {
    const close = 130 + i * 0.02;
    return {
      symbol: 'BTCUSD',
      resolution: '15m',
      ts: now - (420 - i) * 900_000,
      open: close - 0.01,
      high: close * 1.003,
      low: close * 0.997,
      close,
      volume: 50,
    };
  });
  ctx.repos.market.upsertCandles([...hourly, ...fifteen]);
  ctx.repos.market.upsertProducts([
    normalizeProduct({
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
    }),
  ]);

  const summary = ctx.runner.runNow();
  assert.equal(summary.symbols, 1);
  assert.equal(summary.evaluated, 15);
  assert.equal(summary.errors, 0);
  assert.ok(summary.signals >= 0);
  assert.ok(ctx.repos.strategies.listStrategies().length === 15);
  assert.ok(ctx.repos.strategies.getSyncState('strategies:last_run'));
});
