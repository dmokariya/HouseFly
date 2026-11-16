import { computeMetrics } from './metrics.js';

const MAX_GRID = 80;

/**
 * Cartesian product of parameter ranges, capped at MAX_GRID combinations.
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
  return combos.slice(0, MAX_GRID);
}

function countParams(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 1;
  return Object.values(value).reduce((sum, entry) => sum + countParams(entry), 0);
}

/** Two-sided normal p-value approximation (Abramowitz & Stegun 7.1.26). */
export function normalPValue(t) {
  const z = Math.abs(t);
  const p = 1 / (1 + z / 2);
  const erf = 1 - p * Math.exp(
    -z * z -
      1.26551223 +
      p * (1.00002368 + p * (0.37409196 + p * (0.09678418 + p * (-0.18628806 +
        p * (0.27886807 + p * (-1.13520398 + p * (1.48851587 + p * (-0.82215223 + p * 0.17087277)))))))),
  );
  return 1 - erf;
}

/**
 * Selection score = out-of-sample-safe in-sample expectancy minus a complexity penalty.
 * Multiple-testing adjustment multiplies the p-value by the number of parameter sets tried.
 */
export function selectBest({ candidates, gridSize, complexityPenalty = 0.01, alpha = 0.1 }) {
  if (!candidates.length) return null;
  const scored = candidates.map((candidate) => {
    const metrics = computeMetrics(candidate.isTrades, { allocatedCapital: candidate.capital || 10_000 });
    const validation = computeMetrics(candidate.valTrades, { allocatedCapital: candidate.capital || 10_000 });
    const paramCount = countParams(candidate.params || {});
    const score = (metrics.expectancy ?? -Infinity) - complexityPenalty * paramCount;
    const t = metrics.sharpe && metrics.trades > 1 ? metrics.sharpe * Math.sqrt(metrics.trades) : 0;
    const p = normalPValue(t);
    const adjustedP = Math.min(1, p * Math.max(1, gridSize));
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
  return { best, scored, stability, recommended, gridSize };
}
