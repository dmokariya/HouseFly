import test from 'node:test';
import assert from 'node:assert/strict';
import { bootstrap } from '../../src/bootstrap.js';
import { normalizeProduct, normalizeTicker } from '../../src/market/products.js';
import { BrokerError } from '../../src/execution/paper-broker.js';
import { makeTempRoot, removeTempRoot } from '../helpers/temp-root.js';

function seedMarket(ctx) {
  const perp = normalizeProduct({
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
  const spot = normalizeProduct({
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
  });
  ctx.repos.market.upsertProducts([perp, spot]);
  const tickerPerp = normalizeTicker({
    symbol: 'BTCUSD',
    mark_price: '100',
    close: '100',
    open: '100',
    high: '101',
    low: '99',
    volume: '1000',
    turnover_usd: '50000000',
    oi: '100',
    funding_rate: '0.01',
    quotes: { best_bid: '99.9', best_ask: '100.1', bid_size: '100000', ask_size: '100000' },
  });
  const tickerSpot = normalizeTicker({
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
  tickerSpot.best_bid = 5_000_000;
  tickerSpot.best_ask = 5_000_100;
  tickerSpot.bid_size = 10;
  tickerSpot.ask_size = 10;
  ctx.repos.market.upsertTickers([tickerPerp, tickerSpot]);
}

function bootPaper(t, envOverrides = {}) {
  const root = makeTempRoot();
  const ctx = bootstrap({
    rootDir: root,
    env: { NODE_ENV: 'test', HOUSEFLY_DISABLE_NETWORK: '1', ...envOverrides },
  });
  t.after(async () => {
    await ctx.close();
    removeTempRoot(root);
  });
  seedMarket(ctx);
  return { ctx, root };
}

function seedBacktestCell(ctx, overrides = {}) {
  const runId = ctx.repos.backtest.createRun({ test: true });
  ctx.repos.backtest.insertCells([
    {
      run_id: runId,
      strategy_id: 'S01',
      version: '1.0.0',
      params_json: '{}',
      market_type: 'perp',
      regime: 'BULLISH',
      trades: 150,
      wins: 80,
      losses: 70,
      win_rate: 0.53,
      gross_pnl: 1000,
      fees: 10,
      spread_cost: 5,
      slippage_cost: 5,
      funding_cost: 2,
      net_pnl: 900,
      profit_factor: 1.6,
      expectancy: 6,
      avg_win: 20,
      avg_loss: 10,
      payoff: 2,
      max_dd_pct: 5,
      consistency: 0.7,
      friction_multiple: 4,
      sharpe: 1,
      lcb: 1.5,
      stability: 0.8,
      gated: 0,
      gate_reasons_json: '[]',
      wf_json: '{}',
      symbols_json: '{}',
      funding_excluded: 0,
      ...overrides,
    },
  ]);
  ctx.repos.backtest.finishRun(runId, { status: 'complete', summary: {}, report: 'test' });
  return runId;
}

function insertShadowSignal(ctx, overrides = {}) {
  const ts = Date.now();
  const inserted = ctx.repos.strategies.insertSignal({
    ts,
    bar_ts: ts,
    strategy_id: 'S01',
    version: '1.0.0',
    symbol: 'BTCUSD',
    market_type: 'perp',
    regime: 'BULLISH',
    regime_confidence: 0.6,
    eligible: 1,
    side: 'long',
    entry: 100,
    stop: 95,
    target: 110,
    rr: 2,
    time_stop_hours: 48,
    mode: 'shadow',
    status: 'shadow',
    reasons_json: '[]',
    features_json: '{}',
    ...overrides,
  });
  return Number(inserted.lastInsertRowid);
}

test('wallet seeds USD perps margin and INR spot cash once', (t) => {
  const { ctx, root } = bootPaper(t);
  assert.equal(ctx.repos.wallet.get('USD').available, 10_000);
  assert.equal(ctx.repos.wallet.get('INR').available, 100_000);
  // Re-boot the same root: no duplicate seeding.
  const second = bootstrap({ rootDir: root, env: { NODE_ENV: 'test', HOUSEFLY_DISABLE_NETWORK: '1' } });
  t.after(async () => {
    await second.close();
  });
  assert.equal(second.repos.wallet.get('USD').available, 10_000);
  assert.equal(second.repos.wallet.get('INR').available, 100_000);
});

test('perp paper trade reserves margin, fills, closes and updates the ledger', (t) => {
  const { ctx } = bootPaper(t);
  const opened = ctx.broker.open({
    symbol: 'BTCUSD',
    side: 'long',
    qty: 1000,
    strategyId: 'S01',
    signalId: 1,
    stop: 95,
    target: 110,
    regime: 'BULLISH',
    timeStopHours: 48,
  });
  assert.ok(opened.position.id);
  assert.equal(opened.position.status, 'open');
  assert.equal(opened.order.state, 'filled');
  const usd = ctx.repos.wallet.get('USD');
  assert.ok(usd.reserved > 30);
  assert.ok(usd.available < 10_000);

  const closed = ctx.broker.close(opened.position.id, { reason: 'manual' });
  assert.equal(closed.status, 'closed');
  assert.equal(closed.exit_reason, 'manual');
  assert.ok(Number.isFinite(closed.net_pnl));
  assert.equal(ctx.repos.positions.openCount(), 0);
  assert.equal(ctx.repos.wallet.get('USD').reserved, 0);
  const ledgerTypes = ctx.repos.wallet.ledgerRows(20).map((row) => row.type);
  assert.ok(ledgerTypes.includes('margin_reserve'));
  assert.ok(ledgerTypes.includes('margin_release'));
});

test('spot paper trade moves INR and coin balances and rejects shorts', (t) => {
  const { ctx } = bootPaper(t);
  const opened = ctx.broker.open({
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
  assert.equal(opened.position.market_type, 'spot');
  const inrAfterBuy = ctx.repos.wallet.get('INR').available;
  assert.ok(inrAfterBuy < 100_000 && inrAfterBuy > 94_000, `inrAfterBuy=${inrAfterBuy}`);
  assert.equal(ctx.repos.wallet.get('BTC').available, 0.001);

  const closed = ctx.broker.close(opened.position.id, { reason: 'target' });
  assert.equal(closed.status, 'closed');
  assert.equal(ctx.repos.wallet.get('BTC').available, 0);
  assert.ok(ctx.repos.wallet.get('INR').available > 99_000);

  assert.throws(
    () =>
      ctx.broker.open({
        symbol: 'BTC_INR',
        side: 'short',
        qty: 0.001,
        strategyId: 'S01',
        signalId: 3,
        stop: 5_200_000,
      }),
    (err) => err instanceof BrokerError && err.code === 'spot_long_only',
  );
});

test('sizing respects risk per trade and the notional cap', (t) => {
  const { ctx } = bootPaper(t);
  const perp = ctx.execution.sizeSignal({ symbol: 'BTCUSD', side: 'long', stop: 95, target: 110 });
  assert.equal(perp.ok, true);
  assert.ok(perp.notional <= 10_000 * 0.2 + 1e-6);
  assert.ok(perp.qty > 0);

  const spot = ctx.execution.sizeSignal({ symbol: 'BTC_INR', side: 'long', stop: 4_500_000, target: 5_500_000 });
  assert.equal(spot.ok, true);
  assert.ok(spot.notional <= 100_000 * 0.2 + 1e-6);
});

test('Break requires a disposition for every position and enforces close-only Manual', (t) => {
  const { ctx } = bootPaper(t);
  const first = ctx.broker.open({
    symbol: 'BTCUSD', side: 'long', qty: 100, strategyId: 'S01', signalId: 10, stop: 95, target: 110,
  });
  const second = ctx.broker.open({
    symbol: 'BTCUSD', side: 'short', qty: 100, strategyId: 'S02', signalId: 11, stop: 105, target: 90,
  });

  assert.throws(
    () => ctx.breakEngine.start({ dispositions: [{ positionId: first.position.id, action: 'exit' }] }),
    (err) => err.code === 'DISPOSITIONS_REQUIRED',
  );
  assert.equal(ctx.breakEngine.active(), null);

  const started = ctx.breakEngine.start({
    dispositions: [
      { positionId: first.position.id, action: 'exit' },
      { positionId: second.position.id, action: 'continue' },
    ],
  });
  assert.equal(started.active, true);
  assert.equal(started.positions.length, 1);
  assert.equal(ctx.repos.positions.get(first.position.id).status, 'closed');
  assert.equal(ctx.breakEngine.resume().active, false);
  ctx.execution.closePosition(second.position.id, 'manual');

  const third = ctx.broker.open({
    symbol: 'BTCUSD', side: 'long', qty: 100, strategyId: 'S03', signalId: 12, stop: 95, target: 110,
  });
  const manual = ctx.breakEngine.start({
    dispositions: [{ positionId: third.position.id, action: 'manual' }],
  });
  assert.equal(manual.active, true);
  assert.equal(ctx.repos.positions.get(third.position.id).manual, 1);
  assert.throws(() => ctx.breakEngine.resume(), (err) => err.code === 'MANUAL_POSITIONS_OPEN');
  ctx.execution.closePosition(third.position.id, 'manual');
  assert.equal(ctx.breakEngine.resume().active, false);
});

test('Power OFF is blocked while a paper position is open', (t) => {
  const { ctx } = bootPaper(t);
  ctx.power.on({ actor: 'test' });
  ctx.broker.open({
    symbol: 'BTCUSD', side: 'long', qty: 100, strategyId: 'S01', signalId: 20, stop: 95, target: 110,
  });
  assert.throws(() => ctx.power.off({ actor: 'test' }), (err) => err.code === 'POSITIONS_OPEN');
  const snapshot = ctx.power.off({ actor: 'test', acknowledgeProtectiveOrders: true });
  assert.equal(snapshot.power, 'off');
});

test('AutoTrader refuses to start while Power is OFF or Break is active', (t) => {
  const { ctx } = bootPaper(t);
  ctx.power.off({ actor: 'test' });
  assert.throws(() => ctx.autoTrader.start(), (err) => err.code === 'POWER_OFF');
  ctx.power.on({ actor: 'test' });
  assert.equal(ctx.autoTrader.start().autoTrader, 'on');
  ctx.autoTrader.stop();
  const position = ctx.broker.open({
    symbol: 'BTCUSD', side: 'long', qty: 100, strategyId: 'S01', signalId: 30, stop: 95, target: 110,
  });
  ctx.breakEngine.start({ dispositions: [{ positionId: position.position.id, action: 'continue' }] });
  assert.throws(() => ctx.autoTrader.start(), (err) => err.code === 'BREAK_ACTIVE');
});

test('Break does not turn AutoTrader off', (t) => {
  const { ctx } = bootPaper(t);
  ctx.autoTrader.start({ actor: 'test' });
  const position = ctx.broker.open({
    symbol: 'BTCUSD', side: 'long', qty: 100, strategyId: 'S01', signalId: 31, stop: 95, target: 110,
  });
  ctx.breakEngine.start({
    dispositions: [{ positionId: position.position.id, action: 'continue' }],
  });
  assert.equal(ctx.autoTrader.isOn(), true);
  assert.equal(ctx.autoTrader.run().skipped, 'break');
});

test('position manager closes on stop, target and time', (t) => {
  const { ctx } = bootPaper(t);
  const long = ctx.broker.open({
    symbol: 'BTCUSD', side: 'long', qty: 100, strategyId: 'S01', signalId: 40, stop: 99, target: 110,
  });
  const ticker = ctx.repos.market.getTicker('BTCUSD');
  ticker.price = 98;
  ticker.mark_price = 98;
  ticker.best_bid = 97.9;
  ticker.best_ask = 98.1;
  ctx.repos.market.upsertTickers([ticker]);
  ctx.execution.manage();
  assert.equal(ctx.repos.positions.get(long.position.id).exit_reason, 'stop');

  const target = ctx.broker.open({
    symbol: 'BTCUSD', side: 'long', qty: 100, strategyId: 'S02', signalId: 41, stop: 90, target: 105,
  });
  ticker.price = 106;
  ticker.mark_price = 106;
  ticker.best_bid = 105.9;
  ticker.best_ask = 106.1;
  ctx.repos.market.upsertTickers([ticker]);
  ctx.execution.manage();
  assert.equal(ctx.repos.positions.get(target.position.id).exit_reason, 'target');

  const timed = ctx.broker.open({
    symbol: 'BTCUSD', side: 'long', qty: 100, strategyId: 'S03', signalId: 42, stop: 50, target: 200,
  });
  ctx.repos.positions.close(timed.position.id, {
    exitPrice: 100,
    exitReason: 'test_seed',
    feesExit: 0,
    grossPnl: 0,
    netPnl: 0,
  });
  const fresh = ctx.broker.open({
    symbol: 'BTCUSD', side: 'long', qty: 100, strategyId: 'S04', signalId: 43, stop: 50, target: 200,
  });
  ctx.db.prepare('UPDATE positions SET time_stop_hours = 0.001, opened_at = ? WHERE id = ?').run(Date.now() - 10_000, fresh.position.id);
  ctx.execution.manage();
  assert.equal(ctx.repos.positions.get(fresh.position.id).exit_reason, 'time');
});

test('AutoTrader opens one paper position per signal and never duplicates it', (t) => {
  const { ctx } = bootPaper(t);
  seedBacktestCell(ctx);
  ctx.power.on({ actor: 'test' });
  ctx.autoTrader.start({ actor: 'test' });
  const signalId = insertShadowSignal(ctx);

  const first = ctx.autoTrader.run();
  assert.equal(first.opened, 1);
  assert.equal(ctx.repos.positions.openCount(), 1);
  assert.ok(ctx.repos.orders.bySignal(signalId));
  // The signal is inserted with snake_case `time_stop_hours`; AutoTrader passes the
  // repository row straight into execution, so the position must still inherit 48h.
  assert.equal(ctx.repos.positions.open()[0].time_stop_hours, 48);

  const second = ctx.autoTrader.run();
  assert.equal(second.opened, 0);
  assert.equal(ctx.repos.positions.openCount(), 1);
});

test('AutoTrader blocks paper entries until the exact backtest cell passes', (t) => {
  // Gate tests force the exact-cell path even though paper forward-testing bypasses it
  // by default in config/app.json.
  const { ctx } = bootPaper(t, { HOUSEFLY_ALLOW_GATED_PAPER: '0' });
  ctx.power.on({ actor: 'test' });
  ctx.autoTrader.start({ actor: 'test' });
  insertShadowSignal(ctx);

  // No completed backtest run at all: a missing gate is not an eligible gate.
  const blocked = ctx.autoTrader.run();
  assert.equal(blocked.opened, 0);
  assert.equal(ctx.repos.positions.openCount(), 0);
  const missing = blocked.rejected.find((row) => row.reason === 'backtest_gate_not_passed');
  assert.ok(missing, 'expected a backtest gate rejection');
  assert.deepEqual(missing.gateReasons, ['no_backtest_cell']);
  assert.equal(missing.backtestRun, null);

  // A passing cell for (S01, BULLISH, perp) unlocks only that cell.
  seedBacktestCell(ctx);
  const opened = ctx.autoTrader.run();
  assert.equal(opened.opened, 1);
  assert.equal(ctx.repos.positions.openCount(), 1);
});

test('AutoTrader reports the failing backtest gates', (t) => {
  const { ctx } = bootPaper(t, { HOUSEFLY_ALLOW_GATED_PAPER: '0' });
  seedBacktestCell(ctx, { lcb: -0.5, profit_factor: 1.1, friction_multiple: 1.2 });
  ctx.power.on({ actor: 'test' });
  ctx.autoTrader.start({ actor: 'test' });
  insertShadowSignal(ctx);

  const result = ctx.autoTrader.run();
  assert.equal(result.opened, 0);
  assert.equal(ctx.repos.positions.openCount(), 0);
  const rejection = result.rejected.find((row) => row.reason === 'backtest_gate_not_passed');
  assert.ok(rejection, 'expected a backtest gate rejection');
  assert.ok(rejection.gateReasons.includes('backtest_lcb_not_positive'));
  assert.ok(rejection.gateReasons.includes('backtest_profit_factor_below_1.2'));
  assert.ok(rejection.gateReasons.includes('backtest_friction_multiple_below_min'));
});

test('Debug override allows gated paper entries explicitly', (t) => {
  const { ctx } = bootPaper(t, { HOUSEFLY_ALLOW_GATED_PAPER: '1' });
  ctx.power.on({ actor: 'test' });
  ctx.autoTrader.start({ actor: 'test' });
  insertShadowSignal(ctx);

  const result = ctx.autoTrader.run();
  assert.equal(result.opened, 1);
  assert.equal(result.rejected.length, 0);
  assert.equal(ctx.repos.positions.openCount(), 1);
});

test('paper funding accrues at interval boundaries and settles to the wallet', (t) => {
  const { ctx } = bootPaper(t);
  const opened = ctx.broker.open({
    symbol: 'BTCUSD',
    side: 'long',
    qty: 1000,
    strategyId: 'S01',
    signalId: 90,
    stop: 95,
    target: 110,
  });
  const intervalMs = 28_800_000;
  const boundary = Math.floor(Date.now() / intervalMs) * intervalMs;
  ctx.db
    .prepare('UPDATE positions SET last_funding_ts = ? WHERE id = ?')
    .run(boundary - 1_000, opened.position.id);
  ctx.repos.market.upsertCandles([
    {
      symbol: 'FUNDING:BTCUSD',
      resolution: '1h',
      ts: boundary - 3_600_000,
      open: 0.01,
      high: 0.01,
      low: 0.01,
      close: 0.01,
      volume: 0,
    },
  ]);
  const before = ctx.repos.wallet.get('USD').available;
  ctx.execution.manage();
  const position = ctx.repos.positions.get(opened.position.id);
  assert.ok(position.funding_paid > 0, `funding_paid=${position.funding_paid}`);
  assert.ok(ctx.repos.wallet.get('USD').available < before);
  assert.ok(position.last_funding_ts >= boundary);

  const closed = ctx.broker.close(opened.position.id, { reason: 'test_close' });
  assert.ok(closed.funding_paid > 0, 'closed trade keeps its funding record');
  assert.ok(closed.net_pnl <= closed.gross_pnl);
});

test('AutoTrader ignores signals from instruments outside the eligible universe', (t) => {
  const { ctx } = bootPaper(t);
  ctx.autoTrader.start({ actor: 'test' });
  ctx.repos.strategies.insertSignal({
    ts: Date.now(),
    bar_ts: Date.now(),
    strategy_id: 'S11',
    version: '1.0.0',
    symbol: 'GATEDUSD',
    market_type: 'perp',
    regime: 'SIDEWAYS',
    regime_confidence: 0.5,
    eligible: 0,
    side: 'short',
    entry: 1,
    stop: 1.1,
    target: 0.8,
    rr: 2,
    time_stop_hours: 24,
    mode: 'shadow',
    status: 'shadow',
    reasons_json: '[]',
    features_json: '{}',
  });
  const result = ctx.autoTrader.run();
  assert.equal(result.opened, 0);
  assert.equal(ctx.repos.positions.openCount(), 0);
  assert.ok(result.rejected.some((row) => row.reason === 'not_universe_eligible'));
});
