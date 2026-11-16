import { defineStrategy } from './base.js';
import { makeSignal, median, none } from './lib.js';

export const s13 = defineStrategy({
  id: 'S13',
  name: 'Cross-Sectional Short-Term Reversal',
  version: '1.0.0',
  primary: '1h',
  context: '1d',
  regimes: ['SIDEWAYS', 'LOW_VOL'],
  marketTypes: ['perp'],
  params: { lookback_days: 5, hold_days: 3, decile: 0.1, stop_atr: 2.0, min_universe: 10 },
  evaluate(ctx) {
    const crossSection = ctx.crossSection;
    if (!crossSection || crossSection.length < 10) return none('min_universe_not_met');
    const now = new Date(ctx.now);
    if (now.getUTCHours() !== 0) return none('not_rebalance_window');
    const row = crossSection.find((entry) => entry.symbol === ctx.symbol);
    if (!row) return none('not_in_cross_section');
    const ranked = [...crossSection].sort((a, b) => a.return5 - b.return5);
    const size = Math.min(5, Math.max(1, Math.ceil(ranked.length * 0.1)));
    const rank = ranked.findIndex((entry) => entry.symbol === ctx.symbol);
    const isLong = rank >= 0 && rank < size;
    const isShort = rank >= ranked.length - size;
    if (!isLong && !isShort) return none('middle_of_ranking');
    const atrValue = row.atr;
    if (!Number.isFinite(atrValue)) return none('insufficient_history');
    const medianReturn = median(crossSection.map((entry) => entry.return5)) || 0;

    if (isLong) {
      const stop = row.close - 2 * atrValue;
      const target = medianReturn > 0 ? row.close * (1 + medianReturn / 100) : null;
      return makeSignal('long', {
        entry: row.close,
        stop,
        target,
        timeStopHours: 24 * 3,
        features: { rank: rank + 1, return5: row.return5, medianReturn },
      });
    }
    const stop = row.close + 2 * atrValue;
    const target = medianReturn < 0 ? row.close * (1 + medianReturn / 100) : null;
    return makeSignal('short', {
      entry: row.close,
      stop,
      target,
      timeStopHours: 24 * 3,
      features: { rank: rank + 1, return5: row.return5, medianReturn },
    });
  },
});
