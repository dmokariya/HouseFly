import { defineStrategy } from './base.js';
import {
  atr,
  last,
  lowerWickRatio,
  makeSignal,
  none,
  upperWickRatio,
  utcDayStart,
} from './lib.js';

export const s15 = defineStrategy({
  id: 'S15',
  name: 'Prior-Day Range Fade',
  version: '1.0.0',
  primary: '1h',
  context: '1d',
  regimes: ['SIDEWAYS', 'LOW_VOL'],
  marketTypes: ['perp', 'spot'],
  params: { wick_ratio: 0.5, stop_atr: 0.5, target: 'mid_range' },
  evaluate(ctx) {
    const { wick_ratio = 0.5, stop_atr = 0.5 } = ctx.params || {};
    const daily = ctx.candles['1d'];
    const hourly = ctx.candles['1h'];
    if (!daily || daily.length < 2 || !hourly || hourly.length < 20) {
      return none('insufficient_history');
    }
    const dayStart = utcDayStart(ctx.now);
    const completed = daily.filter((candle) => candle.ts < dayStart);
    const prior = last(completed);
    if (!prior) return none('insufficient_history');
    const bar = last(hourly);
    const atrValue = last(atr(hourly, 14));
    if (!Number.isFinite(atrValue)) return none('insufficient_history');
    const mid = (prior.high + prior.low) / 2;
    const features = { priorHigh: prior.high, priorLow: prior.low, midpoint: mid, atr: atrValue };

    if (bar.high > prior.high && upperWickRatio(bar) >= wick_ratio && bar.close < prior.high) {
      const stop = prior.high + stop_atr * atrValue;
      return makeSignal('short', {
        entry: bar.close,
        stop,
        target: mid,
        timeStopHours: 24,
        features,
      });
    }
    if (bar.low < prior.low && lowerWickRatio(bar) >= wick_ratio && bar.close > prior.low) {
      const stop = prior.low - stop_atr * atrValue;
      return makeSignal('long', {
        entry: bar.close,
        stop,
        target: mid,
        timeStopHours: 24,
        features,
      });
    }
    return none('no_setup');
  },
});
