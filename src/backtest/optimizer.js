import { computeMetrics } from './metrics.js';

const MAX_GRID = 80;

/**
 * Cartesian product of parameter ranges. A grid larger than MAX_GRID is a configuration
 * error: silently truncating it would hide which trials were never evaluated.
 * A nested object expands into a nested parameters object (e.g. `strategy`).
 */
export function generateGrid(ranges) {
  let combos = [{}];
  for (const [key, spec] of Object.entries(ranges || {})) {
    const next = [];
    if (spec && !Array.isArray(spec) && typeof spec === 'object') {
      const subCombos = generateGrid(spec);
      for (const combo of combos) {
        for (const sub of subCombos) next.push({ ...combo, [key]: sub });
      }
    } else {
      for (const combo of combos) {
        for (const value of spec) next.push({ ...combo, [key]: value });
      }
    }
    combos = next;
  }
  if (combos.length > MAX_GRID) {
    throw new Error(`parameter grid has ${combos.length} combinations; maximum is ${MAX_GRID}`);
  }
  return combos;
}

function countParams(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 1;
  return Object.values(value).reduce((sum, entry) => sum + countParams(entry), 0);
}

/**
 * Two-sided normal p-value. The Abramowitz & Stegun 7.1.26 approximation computes
 * erfc(z); the two-sided normal tail is erfc(z / sqrt(2)), not erfc(z).
 */
export function normalPValue(t) {
  const z = Math.abs(t) / Math.SQRT2;
  const p = 1 / (1 + z / 2);
  const erfc =
    p *
    Math.exp(
      -z * z -
        1.26551223 +
        p * (1.00002368 + p * (0.37409196 + p * (0.09678418 + p * (-0.18628806 +
          p * (0.27886807 + p * (-1.13520398 + p * (1.48851587 + p * (-0.82215223 + p * 0.17087277)))))))),
    );
  return Math.min(1, Math.max(0, erfc));
}

/**
 * Selection score = out-of-sample-safe in-sample expectancy minus a complexity penalty.
 * `trialCount` must be the total number of parameter sets searched for the family, not
 * just this strategy's grid. Pass the run-level count when available.
 */
export function selectBest({
  candidates,
  gridSize,
  trialCount = gridSize,
  complexityPenalty = 0.01,
  alpha = 0.1,
}) {
  if (!candidates.length) return null;
  const trials = Math.max(1, Number(trialCount) || 1);
  const scored = candidates.map((candidate) => {
    const metrics = computeMetrics(candidate.isTrades, { allocatedCapital: candidate.capital || 10_000 });
    const validation = computeMetrics(candidate.valTrades, { allocatedCapital: candidate.capital || 10_000 });
    const paramCount = countParams(candidate.params || {});
    const score = (metrics.expectancy ?? -Infinity) - complexityPenalty * paramCount;
    const t = metrics.sharpe && metrics.trades > 1 ? metrics.sharpe * Math.sqrt(metrics.trades) : 0;
    const p = normalPValue(t);
    const adjustedP = Math.min(1, p * trials);
    return {
      params: candidate.params,
      isTrades: metrics.trades,
      isExpectancy: metrics.expectancy,
      isNet: metrics.netPnl,
      validationTrades: validation.trades,
      validationExpectancy: validation.expectancy,
      validationNet: validation.netPnl,
      score,
      pValue: p,
      adjustedP,
    };
  });
  scored.sort((a, b) => b.score - a.score);
  const topCount = Math.max(1, Math.ceil(scored.length * 0.2));
  const top = scored.slice(0, topCount);
  const stability = top.filter((candidate) => (candidate.validationExpectancy ?? -1) > 0).length / top.length;
  const best = scored[0];
  const recommended = Boolean(
    best &&
      best.adjustedP < alpha &&
      stability >= 0.5 &&
      best.isTrades >= 30 &&
      (best.validationExpectancy ?? -1) > 0,
  );
  return { best, scored, stability, recommended, gridSize, trialCount: trials };
}
