import { defineStrategy } from './base.js';
import { adx, atr, bollinger, last, makeSignal, none, rsi } from './lib.js';

export const s10 = defineStrategy({
  id: 'S10',
  name: 'Bollinger Mean Reversion',
  version: '1.0.0',
  primary: '15m',
  context: '1h',
  regimes: ['SIDEWAYS', 'LOW_VOL'],
  marketTypes: ['perp', 'spot'],
  params: { bb_len: 20, bb_mult: 2.0, rsi_max: 30, adx_max: 20, stop_atr: 2.0 },
  evaluate(ctx) {
    const {
      bb_len = 20,
      bb_mult = 2,
      rsi_max = 30,
      adx_max = 20,
      stop_atr = 2,
    } = ctx.params || {};
    const candles = ctx.candles['15m'];
    if (!candles || candles.length < Math.max(60, bb_len + 40)) return none('insufficient_history');
    const closes = candles.map((candle) => candle.close);
    const bb = bollinger(closes, bb_len, bb_mult);
    const rsiValue = last(rsi(closes, 14));
    const adxValue = last(adx(candles, 14));
    const atrValue = last(atr(candles, 14));
    if (![rsiValue, adxValue, atrValue].every(Number.isFinite)) return none('insufficient_history');
    const i = candles.length - 1;
    const bar = candles[i];
    const prev = candles[i - 1];
    if (![bb.lower[i], bb.upper[i], bb.lower[i - 1], bb.upper[i - 1], bb.middle[i]].every(Number.isFinite)) {
      return none('insufficient_history');
    }

    const rsiHigh = 100 - rsi_max;
    if (prev.close < bb.lower[i - 1] && bar.close > bb.lower[i] && rsiValue < rsi_max && adxValue < adx_max) {
      const stop = Math.min(prev.low, bar.low) - stop_atr * atrValue;
      return makeSignal('long', {
        entry: bar.close,
        stop,
        target: bb.middle[i],
        timeStopHours: 24,
        features: { lower: bb.lower[i], middle: bb.middle[i], rsi: rsiValue, adx: adxValue },
      });
    }
    if (prev.close > bb.upper[i - 1] && bar.close < bb.upper[i] && rsiValue > rsiHigh && adxValue < adx_max) {
      const stop = Math.max(prev.high, bar.high) + stop_atr * atrValue;
      return makeSignal('short', {
        entry: bar.close,
        stop,
        target: bb.middle[i],
        timeStopHours: 24,
        features: { upper: bb.upper[i], middle: bb.middle[i], rsi: rsiValue, adx: adxValue },
      });
    }
    return none('no_setup');
  },
});
