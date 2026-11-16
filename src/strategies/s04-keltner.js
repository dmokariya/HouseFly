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
    const {
      kc_ema = 20,
      kc_atr_mult = 2,
      adx_min = 18,
      stop_atr = 1.5,
      rr = 2.5,
    } = ctx.params || {};
    const candles = ctx.candles['1h'];
    if (!candles || candles.length < Math.max(220, kc_ema + 20)) return none('insufficient_history');
    const closes = candles.map((candle) => candle.close);
    const ema20Series = ema(closes, kc_ema);
    const ema50 = last(ema(closes, 50));
    const ema200 = last(ema(closes, 200));
    const atrSeries = atr(candles, 20);
    const adxValue = last(adx(candles, 14));
    if (![ema50, ema200, adxValue].every(Number.isFinite)) return none('insufficient_history');

    const i = candles.length - 1;
    const upper = ema20Series[i] + kc_atr_mult * atrSeries[i];
    const lower = ema20Series[i] - kc_atr_mult * atrSeries[i];
    const prevUpper = ema20Series[i - 1] + kc_atr_mult * atrSeries[i - 1];
    const prevLower = ema20Series[i - 1] - kc_atr_mult * atrSeries[i - 1];
    const atrValue = atrSeries[i];
    if (![upper, lower, prevUpper, prevLower, atrValue].every(Number.isFinite)) {
      return none('insufficient_history');
    }
    const bar = candles[i];
    const prev = candles[i - 1];

    if (prev.close <= prevUpper && bar.close > upper && ema50 > ema200 && adxValue >= adx_min) {
      const stop = bar.close - stop_atr * atrValue;
      return makeSignal('long', {
        entry: bar.close,
        stop,
        target: bar.close + (bar.close - stop) * rr,
        timeStopHours: 48,
        features: { upper, lower, ema50, ema200, adx: adxValue, atr: atrValue },
      });
    }
    if (prev.close >= prevLower && bar.close < lower && ema50 < ema200 && adxValue >= adx_min) {
      const stop = bar.close + stop_atr * atrValue;
      return makeSignal('short', {
        entry: bar.close,
        stop,
        target: bar.close - (stop - bar.close) * rr,
        timeStopHours: 48,
        features: { upper, lower, ema50, ema200, adx: adxValue, atr: atrValue },
      });
    }
    return none('no_setup');
  },
});
