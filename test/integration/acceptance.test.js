import test from 'node:test';
import assert from 'node:assert/strict';
import { bootstrap } from '../../src/bootstrap.js';
import { normalizeProduct, normalizeTicker } from '../../src/market/products.js';
import { makeTempRoot, removeTempRoot } from '../helpers/temp-root.js';

function seed(ctx) {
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
    normalizeProduct({
      id: 123,
      symbol: 'BTC_INR',
      description: 'BTC INR spot',
      contract_type: 'spot',
      state: 'live',
      trading_status: 'operational',
      underlying_asset: { symbol: 'BTC' },
      quoting_asset: { symbol: 'INR' },
      tick_size: '0.01',
      contract_value: '1',
      contract_unit_currency: 'BTC',
      taker_commission_rate: '0.001',
      maker_commission_rate: '0.001',
      product_specs: { tags: [] },
    }),
  ]);
  ctx.repos.market.upsertTickers([
    normalizeTicker({
      symbol: 'BTCUSD',
      mark_price: '100',
      close: '100',
      open: '100',
      high: '101',
      low: '99',
      volume: '1000',
      turnover_usd: '50000000',
      quotes: { best_bid: '99.99', best_ask: '100.01', bid_size: '100000', ask_size: '100000' },
    }),
    (() => {
      const ticker = normalizeTicker({
        symbol: 'BTC_INR',
        close: '5000000',
        open: '5000000',
        high: '5010000',
        low: '4990000',
        volume: '1',
        turnover_usd: '60000',
        contract_type: 'spot',
        quotes: {},
      });
      ticker.best_bid = 5_000_000;
      ticker.best_ask = 5_000_100;
      ticker.bid_size = 10;
      ticker.ask_size = 10;
      return ticker;
    })(),
  ]);
}

function bootAt(root) {
  return bootstrap({ rootDir: root, env: { NODE_ENV: 'test', HOUSEFLY_DISABLE_NETWORK: '1' } });
}

test('acceptance: paper day, breach, Break, backup/drill and crash recovery', async (t) => {
  const root = makeTempRoot();
  const ctx = bootAt(root);
  seed(ctx);
  ctx.power.on({ actor: 'acceptance' });

  const perp = ctx.broker.open({
    symbol: 'BTCUSD',
    side: 'long',
    qty: 100,
    strategyId: 'S01',
    signalId: 1,
    stop: 95,
    target: 110,
    regime: 'BULLISH',
    timeStopHours: 48,
  });
  const spot = ctx.broker.open({
    symbol: 'BTC_INR',
    side: 'long',
    qty: 0.001,
    strategyId: 'S01',
    signalId: 2,
    stop: 4_900_000,
    target: 5_200_000,
    regime: 'SIDEWAYS',
    timeStopHours: 24,
  });
  assert.equal(ctx.repos.positions.openCount(), 2);
  assert.ok((ctx.repos.wallet.get('USD')?.reserved || 0) > 0);

  ctx.risk.refresh();
  const equity = ctx.risk.status().wallets.find((wallet) => wallet.wallet === 'perp').equity;
  const state = ctx.repos.risk.getState('perp');
  ctx.repos.risk.setState({ ...state, day_start: equity * 1.25, hwm: equity });
  const breach = ctx.risk.refresh();
  assert.equal(breach.wallets.find((wallet) => wallet.wallet === 'perp').halted, true);
  ctx.risk.reset({ wallet: 'perp', typed: 'RESET', actor: 'acceptance' });
  ctx.risk.reset({ wallet: 'spot', typed: 'RESET', actor: 'acceptance' });

  const breakStatus = ctx.breakEngine.start({
    dispositions: [
      { positionId: perp.position.id, action: 'exit' },
      { positionId: spot.position.id, action: 'manual' },
    ],
    actor: 'acceptance',
  });
  assert.equal(breakStatus.active, true);
  assert.equal(ctx.repos.positions.get(perp.position.id).status, 'closed');
  assert.equal(ctx.repos.positions.get(spot.position.id).manual, 1);
  assert.throws(() => ctx.breakEngine.resume(), (err) => err.code === 'MANUAL_POSITIONS_OPEN');
  ctx.execution.closePosition(spot.position.id, 'manual', 'acceptance');
  assert.equal(ctx.breakEngine.resume().active, false);

  const backup = await ctx.backups.runBackup({ trigger: 'acceptance' });
  assert.equal(backup.ok, true);
  assert.equal(ctx.backups.verify().ok, true);
  const drill = ctx.backups.drill();
  assert.equal(drill.ok, true);

  const survivor = ctx.broker.open({
    symbol: 'BTCUSD',
    side: 'short',
    qty: 50,
    strategyId: 'S02',
    signalId: 3,
    stop: 105,
    target: 90,
    regime: 'BEARISH',
  });

  // Simulated crash: stop timers and close the DB without a graceful shutdown audit.
  ctx.scheduler.stop();
  ctx.db.close();

  const recovered = bootAt(root);
  t.after(async () => {
    recovered.scheduler.stop();
    recovered.db.close();
    await recovered.logger.close();
    await ctx.logger.close();
    removeTempRoot(root);
  });
  assert.equal(recovered.power.snapshot().power, 'off');
  assert.equal(recovered.repos.positions.openCount(), 1);
  const recoveredPosition = recovered.repos.positions.get(survivor.position.id);
  assert.equal(recoveredPosition.status, 'open');
  assert.equal(recoveredPosition.side, 'short');
  assert.ok((recovered.repos.wallet.get('USD')?.reserved || 0) > 0);

  recovered.power.on({ actor: 'acceptance' });
  recovered.execution.closePosition(survivor.position.id, 'manual', 'acceptance');
  assert.equal(recovered.repos.positions.openCount(), 0);
  recovered.power.off({ actor: 'acceptance' });
});
