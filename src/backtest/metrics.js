const DAY = 86_400_000;

export function mean(values) {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function stdev(values) {
  if (values.length < 2) return null;
  const avg = mean(values);
  const variance = values.reduce((sum, value) => sum + (value - avg) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

export function median(values) {
  const clean = [...values].filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!clean.length) return null;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
}

export function computeMetrics(trades, { allocatedCapital = 10_000 } = {}) {
  const n = trades.length;
  if (!n) {
    return {
      trades: 0,
      wins: 0,
      losses: 0,
      winRate: null,
      grossPnl: null,
      fees: null,
      spreadCost: null,
      slippageCost: null,
      fundingCost: null,
      netPnl: null,
      profitFactor: null,
      expectancy: null,
      avgWin: null,
      avgLoss: null,
      payoff: null,
      maxDDPct: null,
      consistency: null,
      frictionMultiple: null,
      sharpe: null,
      sortino: null,
      lcb: null,
      stopRate: null,
      quickStopRate: null,
    };
  }

  const net = trades.map((trade) => trade.net_pnl);
  const wins = trades.filter((trade) => trade.net_pnl > 0);
  const losses = trades.filter((trade) => trade.net_pnl <= 0);
  const gross = trades.reduce((sum, trade) => sum + trade.gross_pnl, 0);
  const fees = trades.reduce((sum, trade) => sum + trade.fees, 0);
  const spreadCost = trades.reduce((sum, trade) => sum + trade.spread_cost, 0);
  const slippageCost = trades.reduce((sum, trade) => sum + trade.slippage_cost, 0);
  const fundingCost = trades.reduce((sum, trade) => sum + trade.funding_cost, 0);
  const netPnl = trades.reduce((sum, trade) => sum + trade.net_pnl, 0);
  const friction = fees + spreadCost + slippageCost + fundingCost;
  const avg = mean(net);
  const sd = stdev(net);
  const se = n > 1 ? sd / Math.sqrt(n) : null;
  const downside = stdev(net.filter((value) => value < 0));
  const winSum = wins.reduce((sum, trade) => sum + trade.net_pnl, 0);
  const lossSum = Math.abs(losses.reduce((sum, trade) => sum + trade.net_pnl, 0));

  let cumulative = 0;
  let peak = 0;
  let maxDd = 0;
  for (const trade of trades) {
    cumulative += trade.net_pnl;
    peak = Math.max(peak, cumulative);
    maxDd = Math.max(maxDd, peak - cumulative);
  }

  const weeks = new Map();
  for (const trade of trades) {
    const key = Math.floor(trade.entry_ts / (7 * DAY));
    weeks.set(key, (weeks.get(key) || 0) + trade.net_pnl);
  }
  const weekValues = [...weeks.values()];
  const positiveWeeks = weekValues.filter((value) => value > 0).length;
  const stopTrades = trades.filter((trade) => trade.exit_reason === 'stop');
  const quickStops = stopTrades.filter((trade) => (trade.exit_ts - trade.entry_ts) <= 3 * 3_600_000);

  return {
    trades: n,
    wins: wins.length,
    losses: losses.length,
    winRate: wins.length / n,
    grossPnl: gross,
    fees,
    spreadCost,
    slippageCost,
    fundingCost,
    netPnl,
    profitFactor: losses.length ? winSum / lossSum : wins.length ? 99 : null,
    expectancy: avg,
    avgWin: wins.length ? winSum / wins.length : null,
    avgLoss: losses.length ? lossSum / losses.length : null,
    payoff: wins.length && losses.length ? winSum / wins.length / (lossSum / losses.length) : null,
    maxDDPct: allocatedCapital ? (maxDd / allocatedCapital) * 100 : null,
    consistency: weekValues.length ? positiveWeeks / weekValues.length : null,
    frictionMultiple: friction > 0 ? gross / friction : null,
    sharpe: sd ? avg / sd : null,
    sortino: downside ? avg / downside : null,
    lcb: se === null ? null : avg - 1.2816 * se,
    stopRate: stopTrades.length / n,
    quickStopRate: stopTrades.length ? quickStops.length / stopTrades.length : null,
  };
}

/** IS/validation/OOS folds with a one-day purge between segments. */
export function buildFolds(startMs, endMs) {
  const isDays = 120;
  const valDays = 30;
  const oosDays = 30;
  const purgeDays = 1;
  const stepDays = 60;
  const folds = [];
  let cursor = startMs;
  while (cursor + (isDays + valDays + purgeDays + oosDays) * DAY <= endMs) {
    const isStart = cursor;
    const isEnd = isStart + isDays * DAY;
    const valStart = isEnd;
    const valEnd = valStart + valDays * DAY;
    const oosStart = valEnd + purgeDays * DAY;
    const oosEnd = oosStart + oosDays * DAY;
    folds.push({ isStart, isEnd, valStart, valEnd, oosStart, oosEnd });
    cursor += stepDays * DAY;
  }
  return folds;
}

export function attachWalkForward(trades, folds, allocatedCapital) {
  const foldResults = [];
  for (const fold of folds) {
    const isTrades = trades.filter(
      (trade) => trade.entry_ts >= fold.isStart && trade.entry_ts < fold.isEnd,
    );
    const valTrades = trades.filter(
      (trade) => trade.entry_ts >= fold.valStart && trade.entry_ts < fold.valEnd,
    );
    const oosTrades = trades.filter(
      (trade) => trade.entry_ts >= fold.oosStart && trade.entry_ts < fold.oosEnd,
    );
    const isMetrics = computeMetrics(isTrades, { allocatedCapital });
    const valMetrics = computeMetrics(valTrades, { allocatedCapital });
    const oosMetrics = computeMetrics(oosTrades, { allocatedCapital });
    let stability = null;
    if (
      Number.isFinite(isMetrics.expectancy) &&
      Number.isFinite(oosMetrics.expectancy) &&
      isMetrics.trades > 0 &&
      oosMetrics.trades > 0
    ) {
      const denom = Math.abs(isMetrics.expectancy) + Math.abs(oosMetrics.expectancy) + 1e-9;
      stability = 1 - Math.abs(isMetrics.expectancy - oosMetrics.expectancy) / denom;
    }
    foldResults.push({
      fold: {
        isStart: fold.isStart,
        isEnd: fold.isEnd,
        valStart: fold.valStart,
        valEnd: fold.valEnd,
        oosStart: fold.oosStart,
        oosEnd: fold.oosEnd,
      },
      is: { trades: isMetrics.trades, expectancy: isMetrics.expectancy },
      validation: { trades: valMetrics.trades, expectancy: valMetrics.expectancy },
      oos: { trades: oosMetrics.trades, expectancy: oosMetrics.expectancy },
      stability,
    });
  }
  const stabilities = foldResults.map((fold) => fold.stability).filter((value) => value !== null);
  return { folds: foldResults, stability: stabilities.length ? median(stabilities) : null };
}

export function evaluateGates({ metrics, stability, strategy, regime }) {
  const reasons = [];
  if (metrics.trades < 100) reasons.push('insufficient_trades');
  if (!(metrics.expectancy > 0)) reasons.push('expectancy_not_positive');
  if (!(metrics.lcb > 0)) reasons.push('lcb_not_positive');
  if (!(metrics.frictionMultiple >= 3)) reasons.push('friction_multiple_below_3');
  if (!(metrics.profitFactor >= 1.2)) reasons.push('profit_factor_below_1.2');
  if (metrics.maxDDPct === null || metrics.maxDDPct > 20) reasons.push('drawdown_above_20pct');
  if (metrics.consistency === null || metrics.consistency < 0.5) reasons.push('consistency_below_0.5');
  if (stability === null || stability < 0.5) reasons.push('stability_below_0.5');
  if (!strategy.regimes.includes(regime)) reasons.push('regime_not_allowed_for_live');
  return { gated: reasons.length > 0, reasons };
}
