import { defineStrategy } from './base.js';
import { adx, atr, bollinger, ema, last, makeSignal, none } from './lib.js';

export const s04 = defineStrategy({
  id: 'S04',
  name: 'Keltner Continuation',
  version: '1.0.0',
  primary: '1h',
  context: '4h',
  regimes: ['BULLISH', 'BEARISH', 'HIGH_VOL'],
  marketTypes: ['perp', 'spot'],
  params: {
    kc_ema: 20,
    kc_atr_mult: 2.0,
    adx_min: 18,
    stop_atr: 1.5,
    trail_atr: 2.0,
  },
  evaluate(ctx) {
    const candles = ctx.candles['1h'];
    if (!candles || candles.length < 220) return none('insufficient_history');
    const closes = candles.map((candle) => candle.close);
    const ema20Series = ema(closes, 20);
    const ema50 = last(ema(closes, 50));
    const ema200 = last(ema(closes, 200));
    const atrSeries = atr(candles, 20);
    const adxValue = last(adx(candles, 14));
    if (![ema50, ema200, adxValue].every(Number.isFinite)) return none('insufficient_history');

    const i = candles.length - 1;
    const upper = ema20Series[i] + 2 * atrSeries[i];
    const lower = ema20Series[i] - 2 * atrSeries[i];
    const prevUpper = ema20Series[i - 1] + 2 * atrSeries[i - 1];
    const prevLower = ema20Series[i - 1] - 2 * atrSeries[i - 1];
    const atrValue = atrSeries[i];
    if (![upper, lower, prevUpper, prevLower, atrValue].every(Number.isFinite)) {
      return none('insufficient_history');
    }
    const bar = candles[i];
    const prev = candles[i - 1];

    if (prev.close <= prevUpper && bar.close > upper && ema50 > ema200 && adxValue >= 18) {
      const stop = bar.close - 1.5 * atrValue;
      return makeSignal('long', {
        entry: bar.close,
        stop,
        target: bar.close + (bar.close - stop) * 2.5,
        timeStopHours: 48,
        features: { upper, lower, ema50, ema200, adx: adxValue, atr: atrValue },
      });
    }
    if (prev.close >= prevLower && bar.close < lower && ema50 < ema200 && adxValue >= 18) {
      const stop = bar.close + 1.5 * atrValue;
      return makeSignal('short', {
        entry: bar.close,
        stop,
        target: bar.close - (stop - bar.close) * 2.5,
        timeStopHours: 48,
        features: { upper, lower, ema50, ema200, adx: adxValue, atr: atrValue },
      });
    }
    return none('no_setup');
  },
});
