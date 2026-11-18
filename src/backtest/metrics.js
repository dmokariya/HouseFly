const DAY = 86_400_000;
const WEEK = 7 * DAY;
const CONSISTENCY_WEEKS = 8;
const CONSISTENCY_MIN_TRADES = 3;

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

/**
 * One-sided 90% Student-t quantile (df). Cornish-Fisher expansion around the normal
 * quantile; accurate to well under 1% for df >= 10 and exact enough for the LCB gate.
 */
export function tQuantile90(df) {
  const z = 1.2815515655446004;
  if (!Number.isFinite(df) || df <= 0) return z;
  const z3 = z ** 3;
  const z5 = z ** 5;
  return (
    z +
    (z3 + z) / (4 * df) +
    (5 * z5 + 16 * z3 + 3 * z) / (96 * df ** 2)
  );
}

/**
 * Metrics for a set of closed trades.
 *
 * `stress` scales spread and slippage costs only. Fees and funding are unchanged; a
 * value of 1 must reproduce each trade's stored net_pnl. Metrics used for gates are
 * always computed at stress 1; stress variants are reporting-only.
 */
export function computeMetrics(trades, { allocatedCapital = 10_000, stress = 1 } = {}) {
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
      ruin: false,
      consistency: null,
      frictionMultiple: null,
      sharpe: null,
      sortino: null,
      lcb: null,
      stopRate: null,
      quickStopRate: null,
      endOfData: 0,
      costStress: stress,
    };
  }

  const spreadMultiplier = Number.isFinite(stress) && stress > 0 ? stress : 1;
  const net = trades.map((trade) => {
    if (spreadMultiplier === 1) return trade.net_pnl;
    return (
      trade.gross_pnl -
      trade.fees -
      trade.spread_cost * spreadMultiplier -
      trade.slippage_cost * spreadMultiplier -
      (trade.funding_cost || 0)
    );
  });
  const wins = net.filter((value) => value > 0);
  const losses = net.filter((value) => value <= 0);
  const gross = trades.reduce((sum, trade) => sum + trade.gross_pnl, 0);
  const fees = trades.reduce((sum, trade) => sum + trade.fees, 0);
  const spreadCost = trades.reduce((sum, trade) => sum + trade.spread_cost, 0) * spreadMultiplier;
  const slippageCost =
    trades.reduce((sum, trade) => sum + trade.slippage_cost, 0) * spreadMultiplier;
  const fundingCost = trades.reduce((sum, trade) => sum + (trade.funding_cost || 0), 0);
  const netPnl = net.reduce((sum, value) => sum + value, 0);
  const friction = fees + spreadCost + slippageCost + fundingCost;
  // A funding credit must not make the cost denominator smaller than the fees, spread
  // and slippage that were actually paid.
  const frictionForMultiple = fees + spreadCost + slippageCost + Math.max(0, fundingCost);
  const avg = mean(net);
  const sd = stdev(net);
  const se = n > 1 ? sd / Math.sqrt(n) : null;
  const downside = stdev(net.filter((value) => value < 0));
  const winSum = wins.reduce((sum, value) => sum + value, 0);
  const lossSum = Math.abs(losses.reduce((sum, value) => sum + value, 0));

  let cumulative = 0;
  let peak = 0;
  let maxDd = 0;
  for (const value of net) {
    cumulative += value;
    peak = Math.max(peak, cumulative);
    maxDd = Math.max(maxDd, peak - cumulative);
  }

  const weeks = new Map();
  for (let index = 0; index < trades.length; index += 1) {
    const trade = trades[index];
    const key = Math.floor(trade.entry_ts / WEEK);
    const bucket = weeks.get(key) || { pnl: 0, trades: 0 };
    bucket.pnl += net[index];
    bucket.trades += 1;
    weeks.set(key, bucket);
  }
  const qualifyingWeeks = [...weeks.entries()]
    .filter(([, bucket]) => bucket.trades >= CONSISTENCY_MIN_TRADES)
    .sort(([a], [b]) => a - b)
    .slice(-CONSISTENCY_WEEKS)
    .map(([, bucket]) => bucket.pnl);
  const positiveWeeks = qualifyingWeeks.filter((value) => value > 0).length;
  const stopTrades = trades.filter((trade) => trade.exit_reason === 'stop');
  const quickStops = stopTrades.filter((trade) => (trade.exit_ts - trade.entry_ts) <= 3 * 3_600_000);
  const endOfData = trades.filter((trade) => trade.exit_reason === 'end_of_data').length;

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
    maxDDPct: allocatedCapital ? Math.min(100, (maxDd / allocatedCapital) * 100) : null,
    ruin: Boolean(allocatedCapital && maxDd > allocatedCapital),
    consistency: qualifyingWeeks.length ? positiveWeeks / qualifyingWeeks.length : null,
    consistencyWeeks: qualifyingWeeks.length,
    frictionMultiple: frictionForMultiple > 0 ? gross / frictionForMultiple : null,
    sharpe: sd ? avg / sd : null,
    sortino: downside ? avg / downside : null,
    lcb: se === null ? null : avg - tQuantile90(n - 1) * se,
    stopRate: stopTrades.length / n,
    quickStopRate: stopTrades.length ? quickStops.length / stopTrades.length : null,
    endOfData,
    costStress: spreadMultiplier,
  };
}

/**
 * IS/validation/OOS folds. The purge is 7 days on both boundaries so a position opened
 * near a boundary cannot have its outcome counted in the following segment; HouseFly's
 * longest time stop is 168 hours.
 */
export const FOLD_PURGE_DAYS = 7;

export function buildFolds(startMs, endMs) {
  const isDays = 120;
  const valDays = 30;
  const oosDays = 30;
  const purgeDays = FOLD_PURGE_DAYS;
  const stepDays = 60;
  const folds = [];
  let cursor = startMs;
  while (cursor + (isDays + valDays + oosDays + 2 * purgeDays) * DAY <= endMs) {
    const isStart = cursor;
    const isEnd = isStart + isDays * DAY;
    const valStart = isEnd + purgeDays * DAY;
    const valEnd = valStart + valDays * DAY;
    const oosStart = valEnd + purgeDays * DAY;
    const oosEnd = oosStart + oosDays * DAY;
    folds.push({ isStart, isEnd, valStart, valEnd, oosStart, oosEnd, purgeDays });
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
    if (isMetrics.trades > 0 && oosMetrics.trades > 0) {
      // Stability is only meaningful when both segments made money. A consistently
      // losing cell must not score 1.0 just because its two losses are similar.
      if (Number.isFinite(isMetrics.expectancy) && Number.isFinite(oosMetrics.expectancy)) {
        if (isMetrics.expectancy > 0 && oosMetrics.expectancy > 0) {
          const denom = Math.abs(isMetrics.expectancy) + Math.abs(oosMetrics.expectancy) + 1e-9;
          stability = 1 - Math.abs(isMetrics.expectancy - oosMetrics.expectancy) / denom;
        } else {
          stability = 0;
        }
      }
    }
    foldResults.push({
      fold: {
        isStart: fold.isStart,
        isEnd: fold.isEnd,
        valStart: fold.valStart,
        valEnd: fold.valEnd,
        oosStart: fold.oosStart,
        oosEnd: fold.oosEnd,
        purgeDays: fold.purgeDays,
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
