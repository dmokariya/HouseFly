import { defineStrategy } from './base.js';
import { atr, last, makeSignal, none } from './lib.js';

export const s07 = defineStrategy({
  id: 'S07',
  name: 'Failed Breakout Reversal',
  version: '1.0.0',
  primary: '1h',
  context: '4h',
  regimes: ['SIDEWAYS', 'HIGH_VOL'],
  marketTypes: ['perp', 'spot'],
  params: { lookback: 20, close_back_atr: 0.1, stop_atr: 0.5, rr: 2.0 },
  evaluate(ctx) {
    const { lookback = 20, close_back_atr = 0.1, stop_atr = 0.5, rr = 2 } = ctx.params || {};
    const candles = ctx.candles['1h'];
    if (!candles || candles.length < lookback + 10) return none('insufficient_history');
    const atrValue = last(atr(candles, 14));
    if (!Number.isFinite(atrValue)) return none('insufficient_history');
    const failed = candles[candles.length - 2];
    const bar = candles[candles.length - 1];
    const prior = candles.slice(-(lookback + 2), -2);
    const priorHigh = Math.max(...prior.map((candle) => candle.high));
    const priorLow = Math.min(...prior.map((candle) => candle.low));
    const midpoint = (failed.high + failed.low) / 2;

    if (
      failed.high > priorHigh &&
      failed.close < priorHigh - close_back_atr * atrValue &&
      bar.close > midpoint
    ) {
      const stop = failed.low - stop_atr * atrValue;
      return makeSignal('long', {
        entry: bar.close,
        stop,
        target: bar.close + (bar.close - stop) * rr,
        timeStopHours: 24,
        features: { priorHigh, priorLow, failedHigh: failed.high, failedClose: failed.close },
      });
    }
    if (
      failed.low < priorLow &&
      failed.close > priorLow + close_back_atr * atrValue &&
      bar.close < midpoint
    ) {
      const stop = failed.high + stop_atr * atrValue;
      return makeSignal('short', {
        entry: bar.close,
        stop,
        target: bar.close - (stop - bar.close) * rr,
        timeStopHours: 24,
        features: { priorHigh, priorLow, failedLow: failed.low, failedClose: failed.close },
      });
    }
    return none('no_setup');
  },
});
