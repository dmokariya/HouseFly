import test from 'node:test';
import assert from 'node:assert/strict';
import { bootstrap } from '../../src/bootstrap.js';
import { makeTempRoot, removeTempRoot } from '../helpers/temp-root.js';
import { normalizeProduct, normalizeTicker } from '../../src/market/products.js';

function boot(t) {
  const root = makeTempRoot();
  const ctx = bootstrap({ rootDir: root, env: { NODE_ENV: 'test', HOUSEFLY_DISABLE_NETWORK: '1' } });
  t.after(async () => {
    ctx.scheduler.stop();
    ctx.db.close();
    await ctx.logger.close();
    removeTempRoot(root);
  });
  const product = normalizeProduct({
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
  });
  ctx.repos.market.upsertProducts([product]);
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
  ]);
  return ctx;
}

test('daily loss halts entries, blocks pre-trade and is cleared only by manual reset', (t) => {
  const ctx = boot(t);
  ctx.risk.refresh();
  let status = ctx.risk.status();
  const perp = status.wallets.find((wallet) => wallet.wallet === 'perp');
  const equity = perp.equity;

  const state = ctx.repos.risk.getState('perp');
  ctx.repos.risk.setState({ ...state, day_start: equity * 1.25, hwm: equity });
  status = ctx.risk.refresh();
  assert.equal(status.wallets.find((wallet) => wallet.wallet === 'perp').halted, true);
  assert.ok(ctx.repos.risk.unresolvedBreaches().some((breach) => breach.kind === 'daily_loss'));

  const blocked = ctx.risk.preTrade({
    wallet: 'perp',
    marketType: 'perp',
    symbol: 'BTCUSD',
    notional: 100,
    strategyId: 'S01',
    quote: { bid: 99.99, ask: 100.01, mid: 100 },
    mode: 'paper',
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'daily_loss_or_halt');

  ctx.risk.reset({ wallet: 'perp', typed: 'RESET', actor: 'test', reason: 'unit test' });
  const after = ctx.risk.status().wallets.find((wallet) => wallet.wallet === 'perp');
  assert.equal(after.halted, false);
  assert.equal(after.suspended, false);
  assert.equal(ctx.repos.risk.unresolvedBreaches().length, 0);
});

test('max drawdown suspends without flattening; reset restores trading', (t) => {
  const ctx = boot(t);
  ctx.risk.refresh();
  const equity = ctx.risk.status().wallets.find((wallet) => wallet.wallet === 'perp').equity;
  const state = ctx.repos.risk.getState('perp');
  ctx.repos.risk.setState({ ...state, hwm: equity * 2, day_start: equity });
  const status = ctx.risk.refresh();
  assert.equal(status.wallets.find((wallet) => wallet.wallet === 'perp').suspended, true);
  assert.ok(ctx.repos.risk.unresolvedBreaches().some((breach) => breach.kind === 'max_drawdown'));
  ctx.risk.reset({ wallet: 'perp', typed: 'RESET', actor: 'test' });
  assert.equal(ctx.risk.status().wallets.find((wallet) => wallet.wallet === 'perp').suspended, false);
});

test('notional caps are enforced before entry', (t) => {
  const ctx = boot(t);
  const blocked = ctx.risk.preTrade({
    wallet: 'perp',
    marketType: 'perp',
    symbol: 'BTCUSD',
    notional: 5000,
    strategyId: 'S01',
    quote: { bid: 99.99, ask: 100.01, mid: 100 },
    mode: 'paper',
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'notional_cap');
});

test('emergency stop halts entries; flatten is explicit and closes positions', (t) => {
  const ctx = boot(t);
  const opened = ctx.paperBroker.open({
    symbol: 'BTCUSD', side: 'long', qty: 100, strategyId: 'S01', signalId: 1, stop: 95, target: 110,
  });
  ctx.risk.emergencyStop({ typed: 'STOP', actor: 'test' });
  assert.equal(ctx.repos.positions.get(opened.position.id).status, 'open');
  assert.equal(ctx.risk.status().wallets.find((wallet) => wallet.wallet === 'perp').halted, true);

  ctx.risk.reset({ wallet: 'perp', typed: 'RESET', actor: 'test' });
  ctx.risk.reset({ wallet: 'spot', typed: 'RESET', actor: 'test' });
  ctx.risk.emergencyStop({ typed: 'FLATTEN', flatten: true, actor: 'test' });
  assert.equal(ctx.repos.positions.get(opened.position.id).status, 'closed');
});

test('stale quotes block entries', (t) => {
  const ctx = boot(t);
  const stale = ctx.risk.preTrade({
    wallet: 'perp',
    marketType: 'perp',
    symbol: 'BTCUSD',
    notional: 100,
    strategyId: 'S01',
    quote: { bid: 99.99, ask: 100.01, mid: 100, ts: Date.now() - 20 * 60_000 },
    mode: 'paper',
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, 'stale_quote');
});
