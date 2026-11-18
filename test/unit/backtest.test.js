import test from 'node:test';
import assert from 'node:assert/strict';
import { simulateStrategy } from '../../src/backtest/engine.js';
import { createCostModel, entryFill, exitFill, liquidationPrice } from '../../src/backtest/costs.js';
import {
  attachWalkForward,
  buildFolds,
  computeMetrics,
  evaluateGates,
  tQuantile90,
} from '../../src/backtest/metrics.js';
import { getStrategy } from '../../src/strategies/registry.js';

const HOUR = 3_600_000;
const costsConfig = {
  perp: { spread_bps_fallback: 2, slippage_bps: 1, funding_included: false },
  spot: { spread_bps_fallback: 15, slippage_bps: 5, tds_modelled: false },
  stress: { spread_multiplier: 1.5, slippage_multiplier: 2 },
  latency_bars: 1,
  partial_fills: true,
};

function series({ n = 320, triggerAt = 300, highAt = 301, targetStopBar = null } = {}) {
  const candles = Array.from({ length: n }, (_, i) => ({
    ts: i * HOUR,
    open: 100,
    high: 100.4,
    low: 99.6,
    close: 100,
    volume: 100,
  }));
  if (targetStopBar) {
    candles[targetStopBar].low = 94;
    candles[targetStopBar].high = 121;
  }
  return {
    candles: {
      '15m': candles.map((candle) => ({ ...candle, ts: candle.ts })),
      '1h': candles,
      '4h': candles,
      '1d': candles,
    },
    funding: null,
    regimes: null,
    crossSections: [],
    triggerAt,
    highAt,
  };
}

function strategyFor(triggerTs, { stop = 96, target = 120 } = {}) {
  return {
    id: 'S01',
    primary: '1h',
    regimes: ['BULLISH'],
    marketTypes: ['perp', 'spot'],
    evaluate(ctx) {
      const bar = ctx.candles['1h'].at(-1);
      if (bar.ts !== triggerTs) return { action: 'none', reason: 'no_setup' };
      return { action: 'long', entry: 100, stop, target, rr: 2, timeStopHours: 48, features: {} };
    },
  };
}

function model(overrides = {}) {
  return {
    ...createCostModel({
      marketType: 'perp',
      product: { taker_fee: 0.0005, contract_value: '1' },
      ticker: { best_bid: 99.99, best_ask: 100.01, bid_size: 1000, ask_size: 1000, price: 100 },
      costs: costsConfig,
    }),
    ...overrides,
  };
}

const risk = {
  riskPct: 2,
  maxPositionNotionalPct: 20,
  maxLeverage: 10,
  maintenanceMarginRate: 0.005,
  perpEquity: 10_000,
  spotEquity: 100_000,
};

test('entry/exit fills apply spread and slippage in the right direction', () => {
  const costModel = model();
  const longEntry = entryFill({ price: 100, side: 'long', model: costModel });
  const shortEntry = entryFill({ price: 100, side: 'short', model: costModel });
  assert.ok(longEntry.fill > 100);
  assert.ok(shortEntry.fill < 100);
  const longExit = exitFill({ price: 100, side: 'long', model: costModel });
  assert.ok(longExit.fill < 100);
  assert.ok(longExit.spreadPerUnit > 0);
});

test('liquidation price respects leverage and maintenance margin', () => {
  assert.ok(liquidationPrice({ entry: 100, side: 'long', leverage: 10 }) < 100);
  assert.ok(liquidationPrice({ entry: 100, side: 'short', leverage: 10 }) > 100);
});

test('stop-first when a bar touches both stop and target', () => {
  const s = series({ targetStopBar: 301 });
  const trades = simulateStrategy({
    strategy: strategyFor(300 * HOUR),
    symbol: 'BTCUSD',
    marketType: 'perp',
    product: { contract_value: '1' },
    ticker: {},
    series: s,
    model: model(),
    risk,
    startTs: 0,
  });
  assert.equal(trades.trades.length, 1);
  const trade = trades.trades[0];
  assert.equal(trade.exit_reason, 'stop');
  assert.equal(trade.exit, 96);
  assert.ok(trade.gross_pnl < 0);
  assert.ok(trade.fees > 0);
  assert.ok(trade.spread_cost > 0);
  assert.ok(trade.slippage_cost > 0);
  assert.ok(trade.net_pnl < trade.gross_pnl);
});

test('a gap through the stop fills at the bar open, not the stop level', () => {
  const s = series({ n: 305 });
  s.candles['1h'][302].open = 92;
  s.candles['1h'][302].low = 91.5;
  s.candles['1h'][302].high = 100;
  s.candles['1h'][302].close = 95;
  const result = simulateStrategy({
    strategy: strategyFor(300 * HOUR),
    symbol: 'BTCUSD',
    marketType: 'perp',
    product: { contract_value: '1' },
    ticker: {},
    series: s,
    model: model(),
    risk,
    startTs: 0,
  });
  assert.equal(result.trades.length, 1);
  assert.equal(result.trades[0].exit_reason, 'stop');
  assert.equal(result.trades[0].exit, 92);
  assert.ok(result.trades[0].net_pnl < 0);
});

test('partial fills cap quantity at displayed depth', () => {
  const s = series({ targetStopBar: 301 });
  const trades = simulateStrategy({
    strategy: strategyFor(300 * HOUR),
    symbol: 'BTCUSD',
    marketType: 'perp',
    product: { contract_value: '1' },
    ticker: {},
    series: s,
    model: model({ depth: { bid: 3, ask: 3 } }),
    risk,
    startTs: 0,
  });
  assert.equal(trades.trades.length, 1);
  assert.equal(trades.trades[0].qty, 3);
  assert.equal(trades.trades[0].partial, 1);
});

test('rejects a trade whose stop sits inside the liquidation buffer', () => {
  const s = series({ targetStopBar: 301 });
  const trades = simulateStrategy({
    strategy: strategyFor(300 * HOUR, { stop: 90 }),
    symbol: 'BTCUSD',
    marketType: 'perp',
    product: { contract_value: '1' },
    ticker: {},
    series: s,
    model: model(),
    risk,
    startTs: 0,
  });
  assert.equal(trades.trades.length, 0);
  assert.equal(trades.rejections.liquidation_buffer, 1);
});

test('metrics compute PF, expectancy, LCB, drawdown and consistency', () => {
  const day = 86_400_000;
  const trades = [
    { entry_ts: 0, exit_ts: day, net_pnl: 10, gross_pnl: 15, fees: 2, spread_cost: 1, slippage_cost: 1, funding_cost: 0, exit_reason: 'target' },
    { entry_ts: day, exit_ts: 2 * day, net_pnl: -5, gross_pnl: -2, fees: 1, spread_cost: 1, slippage_cost: 1, funding_cost: 0, exit_reason: 'stop' },
    { entry_ts: 2 * day, exit_ts: 3 * day, net_pnl: 20, gross_pnl: 24, fees: 2, spread_cost: 1, slippage_cost: 1, funding_cost: 0, exit_reason: 'target' },
  ];
  const metrics = computeMetrics(trades, { allocatedCapital: 10_000 });
  assert.equal(metrics.trades, 3);
  assert.equal(metrics.wins, 2);
  assert.equal(metrics.profitFactor, 6);
  assert.ok(Math.abs(metrics.expectancy - 25 / 3) < 1e-9);
  assert.ok(metrics.lcb < metrics.expectancy);
  assert.ok(metrics.maxDDPct > 0);
  assert.ok(metrics.consistency > 0);
  assert.ok(metrics.frictionMultiple > 0);
});

test('walk-forward folds have purge gaps and sign-aware stability', () => {
  const day = 86_400_000;
  const start = Date.UTC(2026, 0, 1);
  const folds = buildFolds(start, start + 400 * day);
  assert.ok(folds.length >= 2);
  for (const fold of folds) {
    assert.ok(fold.valStart >= fold.isEnd + 7 * day);
    assert.ok(fold.oosStart >= fold.valEnd + 7 * day);
    assert.ok(fold.oosStart > fold.valStart);
  }
  const trades = folds.flatMap((fold) => [
    { entry_ts: fold.isStart + 5 * day, exit_ts: fold.isStart + 6 * day, net_pnl: 10, gross_pnl: 12, fees: 1, spread_cost: 0.5, slippage_cost: 0.5, funding_cost: 0, exit_reason: 'target' },
    { entry_ts: fold.oosStart + 5 * day, exit_ts: fold.oosStart + 6 * day, net_pnl: 8, gross_pnl: 10, fees: 1, spread_cost: 0.5, slippage_cost: 0.5, funding_cost: 0, exit_reason: 'target' },
  ]);
  const wf = attachWalkForward(trades, folds, 10_000);
  assert.ok(wf.folds.length === folds.length);
  assert.ok(wf.stability >= 0);

  // A consistently losing cell must not score perfect stability just because both
  // segments have similar negative expectancy.
  const losing = folds.flatMap((fold) => [
    { entry_ts: fold.isStart + 5 * day, exit_ts: fold.isStart + 6 * day, net_pnl: -10, gross_pnl: -8, fees: 1, spread_cost: 0.5, slippage_cost: 0.5, funding_cost: 0, exit_reason: 'stop' },
    { entry_ts: fold.oosStart + 5 * day, exit_ts: fold.oosStart + 6 * day, net_pnl: -10, gross_pnl: -8, fees: 1, spread_cost: 0.5, slippage_cost: 0.5, funding_cost: 0, exit_reason: 'stop' },
  ]);
  assert.equal(attachWalkForward(losing, folds, 10_000).stability, 0);
});

test('LCB uses a Student-t quantile and consistency uses the last eight qualifying weeks', () => {
  assert.ok(Math.abs(tQuantile90(29) - 1.311) < 0.01, `t(29)=${tQuantile90(29)}`);
  const day = 86_400_000;
  const trades = [];
  for (let week = 0; week < 10; week += 1) {
    for (let index = 0; index < 3; index += 1) {
      trades.push({
        entry_ts: (week * 7 + index) * day,
        exit_ts: (week * 7 + index) * day + day / 2,
        net_pnl: week < 2 ? -1 : 1,
        gross_pnl: week < 2 ? 0 : 2,
        fees: 0.5,
        spread_cost: 0.25,
        slippage_cost: 0.25,
        funding_cost: 0,
        exit_reason: 'target',
      });
    }
  }
  const metrics = computeMetrics(trades, { allocatedCapital: 10_000 });
  assert.equal(metrics.consistencyWeeks, 8);
  assert.equal(metrics.consistency, 1);
});

test('gates list every failing condition', () => {
  const metrics = {
    trades: 20,
    expectancy: -1,
    lcb: -2,
    frictionMultiple: 1,
    profitFactor: 0.8,
    maxDDPct: 30,
    consistency: 0.2,
  };
  const strategy = getStrategy('S01');
  const gates = evaluateGates({ metrics, stability: 0.2, strategy, regime: 'SIDEWAYS' });
  assert.equal(gates.gated, true);
  for (const reason of [
    'insufficient_trades',
    'expectancy_not_positive',
    'lcb_not_positive',
    'friction_multiple_below_3',
    'profit_factor_below_1.2',
    'drawdown_above_20pct',
    'consistency_below_0.5',
    'stability_below_0.5',
    'regime_not_allowed_for_live',
  ]) {
    assert.ok(gates.reasons.includes(reason), reason);
  }
});

test('funding is charged at each product funding interval with the correct sign', () => {
  const makeSeries = (funding) => {
    const s = series({ n: 330, triggerAt: 300 * HOUR, targetStopBar: 310 });
    s.funding = funding;
    return s;
  };
  const longTrades = simulateStrategy({
    strategy: strategyFor(300 * HOUR),
    symbol: 'BTCUSD',
    marketType: 'perp',
    product: { contract_value: '1', funding_interval_seconds: 28_800 },
    ticker: {},
    series: makeSeries([{ ts: 296 * HOUR, value: 1 }]),
    model: model(),
    risk,
    startTs: 0,
  });
  assert.equal(longTrades.trades.length, 1);
  const long = longTrades.trades[0];
  assert.ok(long.funding_cost > 0, `long pays positive funding, got ${long.funding_cost}`);
  const longNet =
    long.gross_pnl - long.fees - long.spread_cost - long.slippage_cost - long.funding_cost;
  assert.ok(Math.abs(long.net_pnl - longNet) < 1e-9);

  const shortStrategy = {
    ...strategyFor(300 * HOUR),
    evaluate(ctx) {
      const bar = ctx.candles['1h'].at(-1);
      if (bar.ts !== 300 * HOUR) return { action: 'none', reason: 'no_setup' };
      return { action: 'short', entry: 100, stop: 104, target: 80, rr: 2, features: {} };
    },
  };
  const shortTrades = simulateStrategy({
    strategy: shortStrategy,
    symbol: 'BTCUSD',
    marketType: 'perp',
    product: { contract_value: '1', funding_interval_seconds: 28_800 },
    ticker: {},
    series: makeSeries([{ ts: 296 * HOUR, value: 1 }]),
    model: model(),
    risk,
    startTs: 0,
  });
  assert.equal(shortTrades.trades.length, 1);
  assert.ok(shortTrades.trades[0].funding_cost < 0, 'short receives positive funding');
});

test('funding accrues nothing when the series has no funding history', () => {
  const s = series({ n: 330, triggerAt: 300 * HOUR, targetStopBar: 310 });
  const result = simulateStrategy({
    strategy: strategyFor(300 * HOUR),
    symbol: 'BTCUSD',
    marketType: 'perp',
    product: { contract_value: '1', funding_interval_seconds: 28_800 },
    ticker: {},
    series: s,
    model: model(),
    risk,
    startTs: 0,
  });
  assert.equal(result.trades.length, 1);
  assert.equal(result.trades[0].funding_cost, 0);
});

test('simulateStrategy merges strategy parameter overrides into the evaluate context', () => {
  const seen = [];
  const probe = {
    id: 'S01',
    primary: '1h',
    regimes: ['BULLISH'],
    marketTypes: ['perp'],
    params: { threshold: 5 },
    evaluate(ctx) {
      seen.push(ctx.params.threshold);
      return { action: 'none', reason: 'probe' };
    },
  };
  simulateStrategy({
    strategy: probe,
    symbol: 'BTCUSD',
    marketType: 'perp',
    product: { contract_value: '1' },
    ticker: {},
    series: series({ n: 320 }),
    model: model(),
    risk,
    tradeParams: { strategy: { threshold: 9 } },
    startTs: 0,
  });
  assert.ok(seen.length > 0);
  assert.ok(seen.every((value) => value === 9));
});
