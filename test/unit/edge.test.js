import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allocate,
  computeEdgeScore,
  evaluateCellGates,
  nextState,
  updateStreak,
} from '../../src/learning/edge.js';
import { getStrategy } from '../../src/strategies/registry.js';

const risk = {
  live_min_paper_trades_per_cell: 100,
  min_oos_trades_per_cell: 100,
  friction_multiple_min: 3,
  max_dd_for_live_pct: 20,
  max_capital_allocation_pct: 90,
  max_strategy_allocation_pct: 20,
};

const goodMetrics = {
  trades: 120,
  wins: 58,
  losses: 62,
  winRate: 0.48,
  netPnl: 4320,
  grossPnl: 5040,
  fees: 720,
  spreadCost: 0,
  slippageCost: 0,
  fundingCost: 0,
  profitFactor: 1.45,
  expectancy: 36,
  avgWin: 95,
  avgLoss: 62,
  payoff: 1.53,
  lcb: 15,
  maxDDPct: 6.2,
  consistency: 0.62,
  frictionMultiple: 7,
};

test('Edge Score reproduces the documented worked example', () => {
  const edge = computeEdgeScore(
    { ...goodMetrics, fees: 12 * 120, frictionMultiple: 48 / 12 },
    { ddLimit: 20 },
  );
  assert.ok(Math.abs(edge.score - 54.65) < 0.2, `score=${edge.score}`);
  assert.ok(edge.components.sEdge > 0.77 && edge.components.sEdge < 0.78);
});

test('gates require paper evidence and every threshold', () => {
  const strategy = getStrategy('S01');
  const backtest = evaluateCellGates({
    metrics: goodMetrics,
    stability: 0.8,
    strategy,
    regime: 'BULLISH',
    source: 'backtest',
    risk,
  });
  assert.equal(backtest.gated, true);
  assert.ok(backtest.reasons.includes('source_not_paper'));

  const paper = evaluateCellGates({
    metrics: goodMetrics,
    stability: 0.8,
    strategy,
    regime: 'BULLISH',
    source: 'paper',
    risk,
  });
  assert.equal(paper.gated, false);
  assert.deepEqual(paper.reasons, []);

  const bad = evaluateCellGates({
    metrics: { ...goodMetrics, trades: 1, expectancy: -1, lcb: -2, frictionMultiple: 1, maxDDPct: 30 },
    stability: 0.1,
    strategy,
    regime: 'SIDEWAYS',
    source: 'paper',
    risk,
  });
  assert.equal(bad.gated, true);
  for (const reason of [
    'insufficient_paper_trades',
    'expectancy_not_positive',
    'lcb_not_positive',
    'friction_multiple_below_min',
    'drawdown_above_limit',
    'stability_below_0.5',
    'regime_not_allowed_for_live',
  ]) {
    assert.ok(bad.reasons.includes(reason), reason);
  }
});

test('streaks advance once per day and reset on failure', () => {
  let streak = updateStreak(null, { pass: true, day: '2026-11-16' });
  assert.equal(streak.pass_streak, 1);
  const sameDay = updateStreak(streak, { pass: true, day: '2026-11-16' });
  assert.equal(sameDay.pass_streak, 1);
  assert.equal(sameDay.changed, false);
  streak = updateStreak(sameDay, { pass: true, day: '2026-11-17' });
  assert.equal(streak.pass_streak, 2);
  const failed = updateStreak(streak, { pass: false, day: '2026-11-18' });
  assert.equal(failed.pass_streak, 0);
  assert.equal(failed.fail_streak, 1);
});

test('three consecutive passes promote paper but a backtest never promotes', () => {
  assert.equal(
    nextState({ current: 'shadow', pass: true, passStreak: 3, failStreak: 0, source: 'paper' }).state,
    'live_candidate',
  );
  assert.equal(
    nextState({ current: 'live_candidate', pass: false, failStreak: 3, source: 'paper' }).state,
    'paper',
  );
  assert.equal(
    nextState({ current: 'shadow', pass: true, passStreak: 9, failStreak: 0, source: 'backtest' }).state,
    'shadow',
  );
  // A single trade can never produce a pass streak by itself.
  const singleTradeGates = evaluateCellGates({
    metrics: { ...goodMetrics, trades: 1 },
    stability: 0.9,
    strategy: getStrategy('S01'),
    regime: 'BULLISH',
    source: 'paper',
    risk,
  });
  assert.equal(singleTradeGates.gated, true);
});

test('allocation respects total and per-strategy caps and idles with no eligible cell', () => {
  const cells = [
    { strategy_id: 'S01', regime: 'BULLISH', market_type: 'perp', state: 'live_candidate', gated: false, score: 80 },
    { strategy_id: 'S02', regime: 'BULLISH', market_type: 'perp', state: 'live_candidate', gated: false, score: 60 },
  ];
  const result = allocate({ cells, equity: 10_000, risk, wallet: 'perp' });
  assert.equal(result.idle, false);
  const total = result.allocations.reduce((sum, row) => sum + row.budget, 0);
  assert.ok(total <= 10_000 * 0.9 + 1e-6);
  for (const row of result.allocations) {
    assert.ok(row.budget <= 10_000 * 0.2 + 1e-6);
  }
  const idle = allocate({
    cells: cells.map((cell) => ({ ...cell, gated: true })),
    equity: 10_000,
    risk,
    wallet: 'perp',
  });
  assert.equal(idle.idle, true);
  assert.equal(idle.total, 0);
});
