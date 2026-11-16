import { computeMetrics } from '../backtest/metrics.js';

const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));

/**
 * Edge Score from doc 03 §4.3.
 *   s_edge = sigmoid(LCB / friction)
 *   Q = geometric mean of PF, payoff, win rate, drawdown and consistency scores
 *   C_n = N / (N + 30)
 *   Score = 100 × C_n × (0.60 × s_edge + 0.40 × Q)
 */
export function computeEdgeScore(metrics, { ddLimit = 20 } = {}) {
  if (!metrics || !metrics.trades) return null;
  const totalFriction =
    (metrics.fees || 0) + (metrics.spreadCost || 0) + (metrics.slippageCost || 0) + (metrics.fundingCost || 0);
  const friction = Math.max(totalFriction / Math.max(1, metrics.trades), 1e-9);
  const lcb = metrics.lcb ?? 0;
  const sEdge = 1 / (1 + Math.exp(-(lcb / friction)));
  const sPf = clamp(((metrics.profitFactor ?? 0) - 1) / 1);
  const sPayoff = clamp(((metrics.payoff ?? 0) - 1) / 1);
  const sWin = clamp(((metrics.winRate ?? 0) - 0.4) / 0.2);
  const sDd = clamp(1 - (metrics.maxDDPct ?? 100) / ddLimit);
  const sCons = clamp(metrics.consistency ?? 0);
  const q =
    Math.pow(sPf, 0.25) *
    Math.pow(sPayoff, 0.2) *
    Math.pow(sWin, 0.1) *
    Math.pow(sDd, 0.2) *
    Math.pow(sCons, 0.25);
  const cN = metrics.trades / (metrics.trades + 30);
  return {
    score: 100 * cN * (0.6 * sEdge + 0.4 * q),
    components: { sEdge, sPf, sPayoff, sWin, sDd, sCons, q, cN },
  };
}

export function evaluateCellGates({ metrics, stability, strategy, regime, source, risk, paperDays = null }) {
  const reasons = [];
  if (source !== 'paper') reasons.push('source_not_paper');
  if (source === 'paper' && metrics.trades < risk.live_min_paper_trades_per_cell) {
    reasons.push('insufficient_paper_trades');
  }
  if (source === 'paper' && paperDays !== null && paperDays < risk.live_min_paper_days) {
    reasons.push('paper_days_below_min');
  }
  if (source !== 'paper' && metrics.trades < risk.min_oos_trades_per_cell) {
    reasons.push('insufficient_oos_trades');
  }
  if (!(metrics.expectancy > 0)) reasons.push('expectancy_not_positive');
  if (!(metrics.lcb > 0)) reasons.push('lcb_not_positive');
  if (!(metrics.frictionMultiple >= risk.friction_multiple_min)) reasons.push('friction_multiple_below_min');
  if (!(metrics.profitFactor >= 1.2)) reasons.push('profit_factor_below_1.2');
  if (metrics.maxDDPct === null || metrics.maxDDPct > risk.max_dd_for_live_pct) reasons.push('drawdown_above_limit');
  if (metrics.consistency === null || metrics.consistency < 0.5) reasons.push('consistency_below_0.5');
  if (stability === null || stability < 0.5) reasons.push('stability_below_0.5');
  if (!strategy.regimes.includes(regime)) reasons.push('regime_not_allowed_for_live');
  return { gated: reasons.length > 0, reasons };
}

export function updateStreak(previous, { pass, day }) {
  const streak = previous || { pass_streak: 0, fail_streak: 0, last_day: null };
  if (streak.last_day === day) return { ...streak, changed: false };
  return {
    pass_streak: pass ? streak.pass_streak + 1 : 0,
    fail_streak: pass ? 0 : streak.fail_streak + 1,
    last_day: day,
    changed: true,
  };
}

export function nextState({ current = 'shadow', pass, passStreak, failStreak, source }) {
  if (source !== 'paper') return { state: 'shadow', changed: current !== 'shadow' };
  if (pass && passStreak >= 3 && ['shadow', 'paper'].includes(current)) {
    return { state: 'live_candidate', changed: true };
  }
  if (!pass && failStreak >= 3 && ['live_candidate', 'live'].includes(current)) {
    return { state: 'paper', changed: true };
  }
  return { state: current, changed: false };
}

/**
 * Capital allocation per wallet. Budgets are margin/notional commitments (notional per the
 * approved interpretation) and never exceed the 90% cap; per-strategy cap is 20%.
 */
export function allocate({ cells, equity, risk, wallet, factor = 1 }) {
  const eligible = cells.filter(
    (cell) =>
      cell.market_type === wallet &&
      (cell.state === 'live' || cell.state === 'live_candidate') &&
      !cell.gated &&
      (cell.score ?? 0) > 40,
  );
  if (!eligible.length) {
    return { wallet, equity, total: 0, idle: true, allocations: [], reason: 'no_live_eligible_cells' };
  }
  const totalCap = equity * (risk.max_capital_allocation_pct / 100) * factor;
  const strategyCap = equity * (risk.max_strategy_allocation_pct / 100) * factor;
  const raw = eligible.map((cell) => Math.max(0, (cell.score ?? 0) - 40));
  const sum = raw.reduce((acc, value) => acc + value, 0);
  const allocations = eligible.map((cell, index) => {
    let budget = sum > 0 ? (totalCap * raw[index]) / sum : 0;
    budget = Math.min(budget, strategyCap);
    return {
      strategy_id: cell.strategy_id,
      regime: cell.regime,
      market_type: cell.market_type,
      wallet,
      equity,
      budget,
      weight: equity > 0 ? budget / equity : 0,
      edge_score: cell.score,
      reason: 'edge_weighted',
    };
  });
  const total = allocations.reduce((acc, row) => acc + row.budget, 0);
  return { wallet, equity, total, idle: false, allocations, reason: 'allocated' };
}
