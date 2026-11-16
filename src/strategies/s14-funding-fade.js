import { defineStrategy } from './base.js';
import { atr, ema, last, makeSignal, none, zScore } from './lib.js';

export const s14 = defineStrategy({
  id: 'S14',
  name: 'Funding Rate Extreme Fade',
  version: '1.0.0',
  primary: '1h',
  context: '4h',
  regimes: ['HIGH_VOL', 'BULLISH', 'BEARISH'],
  marketTypes: ['perp'],
  params: { z_entry: 2.0, z_exit: 0.0, extension_atr: 1.0, stop_atr: 2.0, max_funding_periods: 3, rr: 1.5 },
  evaluate(ctx) {
    const {
      z_entry = 2,
      extension_atr = 1,
      stop_atr = 2,
      max_funding_periods = 3,
      rr = 1.5,
    } = ctx.params || {};
    const funding = ctx.funding;
    if (!funding || funding.length < 30) return none('funding_unavailable');
    const candles = ctx.candles['1h'];
    if (!candles || candles.length < 60) return none('insufficient_history');
    const closes = candles.map((candle) => candle.close);
    const bar = candles[candles.length - 1];
    const ema20 = last(ema(closes, 20));
    const atrValue = last(atr(candles, 14));
    if (!Number.isFinite(ema20) || !Number.isFinite(atrValue)) return none('insufficient_history');
    const fundingValue = funding[funding.length - 1];
    const z = zScore(fundingValue, funding.slice(-30));
    if (z === null) return none('funding_unavailable');
    const features = {
      fundingZ: z,
      fundingLast: fundingValue,
      ema20,
      atr: atrValue,
      fundingUnit: 'percent_per_interval',
    };

    if (z >= z_entry && bar.close > ema20 + extension_atr * atrValue) {
      const stop = bar.close + stop_atr * atrValue;
      return makeSignal('short', {
        entry: bar.close,
        stop,
        target: bar.close - (stop - bar.close) * rr,
        timeStopHours: 8 * max_funding_periods,
        features,
      });
    }
    if (z <= -z_entry && bar.close < ema20 - extension_atr * atrValue) {
      const stop = bar.close - stop_atr * atrValue;
      return makeSignal('long', {
        entry: bar.close,
        stop,
        target: bar.close + (bar.close - stop) * rr,
        timeStopHours: 8 * max_funding_periods,
        features,
      });
    }
    return none('no_setup');
  },
});
