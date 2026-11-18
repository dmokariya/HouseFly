/**
 * Backtest eligibility for paper entries.
 *
 * The latest completed backtest run must show, for the exact
 * (strategy, regime, market type) cell, a positive lower confidence bound, a profit
 * factor of at least 1.2 and a friction multiple of at least the configured minimum
 * (3× by default). A missing run or cell is not eligible.
 *
 * Edge scores are not used here: backtest-sourced edge rows are always "gated" by the
 * paper-only promotion gates, so the raw cell metrics are the correct source for this
 * execution guard.
 */
export function cellKey(strategyId, regime, marketType) {
  return `${strategyId}|${regime || 'UNKNOWN'}|${marketType}`;
}

export function buildBacktestGateMap(repos, risk = {}) {
  const run = repos.backtest.latestCompleted();
  const cells = new Map();
  if (!run) return { runId: null, cells };
  const minFriction = Number(risk.friction_multiple_min ?? 3);
  for (const cell of repos.backtest.listCells(run.id)) {
    const reasons = [];
    if (!(cell.lcb > 0)) reasons.push('backtest_lcb_not_positive');
    if (!(cell.profit_factor >= 1.2)) reasons.push('backtest_profit_factor_below_1.2');
    if (!(cell.friction_multiple >= minFriction)) {
      reasons.push('backtest_friction_multiple_below_min');
    }
    cells.set(cellKey(cell.strategy_id, cell.regime, cell.market_type), {
      eligible: reasons.length === 0,
      reasons,
      runId: run.id,
      trades: cell.trades,
      lcb: cell.lcb,
      profitFactor: cell.profit_factor,
      frictionMultiple: cell.friction_multiple,
    });
  }
  return { runId: run.id, cells };
}
