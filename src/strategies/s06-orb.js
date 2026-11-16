import { defineStrategy } from './base.js';
import { atr, last, makeSignal, median, none, utcDayStart } from './lib.js';

export const s06 = defineStrategy({
  id: 'S06',
  name: 'Opening Range Breakout',
  version: '1.0.0',
  primary: '15m',
  context: '1h',
  regimes: ['HIGH_VOL', 'BULLISH', 'BEARISH'],
  marketTypes: ['perp', 'spot'],
  params: { or_minutes: 30, buffer_atr: 0.25, rr: 2.0, volume_mult: 1.2 },
  evaluate(ctx) {
    const candles = ctx.candles['15m'];
    if (!candles || candles.length < 40) return none('insufficient_history');
    const bar = last(candles);
    const dayStart = utcDayStart(bar.ts);
    const today = candles.filter((candle) => candle.ts >= dayStart);
    if (today.length < 4) return none('opening_range_incomplete');
    const orBars = today.slice(0, 2); // first 30 minutes
    const orHigh = Math.max(...orBars.map((candle) => candle.high));
    const orLow = Math.min(...orBars.map((candle) => candle.low));
    if (bar.ts <= orBars[orBars.length - 1].ts) return none('opening_range_incomplete');

    const atrValue = last(atr(candles, 14));
    const volMedian = median(candles.slice(-21, -1).map((candle) => candle.volume || 0));
    if (!Number.isFinite(atrValue) || !volMedian) return none('insufficient_history');
    const volumeOk = (bar.volume || 0) > 1.2 * volMedian;

    if (bar.close > orHigh + 0.25 * atrValue && volumeOk) {
      const stop = orLow;
      return makeSignal('long', {
        entry: bar.close,
        stop,
        target: bar.close + (bar.close - stop) * 2,
        timeStopHours: 24,
        features: { orHigh, orLow, atr: atrValue, volume: bar.volume, volMedian },
      });
    }
    if (bar.close < orLow - 0.25 * atrValue && volumeOk) {
      const stop = orHigh;
      return makeSignal('short', {
        entry: bar.close,
        stop,
        target: bar.close - (stop - bar.close) * 2,
        timeStopHours: 24,
        features: { orHigh, orLow, atr: atrValue, volume: bar.volume, volMedian },
      });
    }
    return none('no_setup');
  },
});
