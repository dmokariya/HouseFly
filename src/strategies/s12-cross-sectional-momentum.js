import { defineStrategy } from './base.js';
import { makeSignal, none } from './lib.js';

export const s12 = defineStrategy({
  id: 'S12',
  name: 'Cross-Sectional Momentum',
  version: '1.0.0',
  primary: '4h',
  context: '1d',
  regimes: ['BULLISH', 'BEARISH'],
  marketTypes: ['perp'],
  params: {
    lookback_days: 30,
    rebalance_days: 7,
    decile: 0.1,
    max_positions: 5,
    stop_atr: 3.0,
    trail_pct: 10,
  },
  evaluate(ctx) {
    const { decile = 0.1, max_positions = 5, stop_atr = 3 } = ctx.params || {};
    const crossSection = ctx.crossSection;
    if (!crossSection || crossSection.length < 10) return none('min_universe_not_met');
    const now = new Date(ctx.now);
    if (now.getUTCDay() !== 1 || now.getUTCHours() !== 0) return none('not_rebalance_window');
    const row = crossSection.find((entry) => entry.symbol === ctx.symbol);
    if (!row) return none('not_in_cross_section');
    const ranked = crossSection
      .filter((entry) => entry.vol30 > 0)
      .map((entry) => ({ ...entry, score: entry.return30 / entry.vol30 }))
      .sort((a, b) => b.score - a.score);
    if (ranked.length < 10) return none('min_universe_not_met');
    const size = Math.min(max_positions, Math.max(1, Math.ceil(ranked.length * decile)));
    const rank = ranked.findIndex((entry) => entry.symbol === ctx.symbol);
    const isLong = rank >= 0 && rank < size;
    const isShort = rank >= ranked.length - size;
    if (!isLong && !isShort) return none('middle_of_ranking');
    const atrValue = row.atr;
    if (!Number.isFinite(atrValue)) return none('insufficient_history');

    if (isLong) {
      const stop = row.close - stop_atr * atrValue;
      return makeSignal('long', {
        entry: row.close,
        stop,
        target: null,
        timeStopHours: 24 * 7,
        features: { rank: rank + 1, score: row.score, return30: row.return30, vol30: row.vol30 },
      });
    }
    const stop = row.close + stop_atr * atrValue;
    return makeSignal('short', {
      entry: row.close,
      stop,
      target: null,
      timeStopHours: 24 * 7,
      features: { rank: rank + 1, score: row.score, return30: row.return30, vol30: row.vol30 },
    });
  },
});
