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
  params: { or_minutes: 30, buffer_atr: 0.25, rr: 2.0, volume_mult: 1.2, entry_window_bars: 16 },
  evaluate(ctx) {
    const {
      or_minutes = 30,
      buffer_atr = 0.25,
      rr = 2,
      volume_mult = 1.2,
      entry_window_bars = 16,
    } = ctx.params || {};
    const candles = ctx.candles['15m'];
    if (!candles || candles.length < 40) return none('insufficient_history');
    const bar = last(candles);
    const dayStart = utcDayStart(bar.ts);
    const today = candles.filter((candle) => candle.ts >= dayStart);
    const orBarsCount = Math.max(1, Math.round(or_minutes / 15));
    if (today.length < orBarsCount + 2) return none('opening_range_incomplete');
    const orBars = today.slice(0, orBarsCount);
    const orHigh = Math.max(...orBars.map((candle) => candle.high));
    const orLow = Math.min(...orBars.map((candle) => candle.low));
    if (bar.ts <= orBars[orBars.length - 1].ts) return none('opening_range_incomplete');
    const barIndexInDay = today.findIndex((candle) => candle.ts === bar.ts);
    if (barIndexInDay > orBarsCount + entry_window_bars) return none('opening_window_passed');

    const atrValue = last(atr(candles, 14));
    const volMedian = median(candles.slice(-21, -1).map((candle) => candle.volume || 0));
    if (!Number.isFinite(atrValue) || !volMedian) return none('insufficient_history');
    const volumeOk = (bar.volume || 0) > volume_mult * volMedian;
    const timeStopHours = Math.max(1, Math.min(24, Math.round((dayStart + 86_400_000 - bar.ts) / 3_600_000)));

    if (bar.close > orHigh + buffer_atr * atrValue && volumeOk) {
      const stop = orLow;
      return makeSignal('long', {
        entry: bar.close,
        stop,
        target: bar.close + (bar.close - stop) * rr,
        timeStopHours,
        features: { orHigh, orLow, atr: atrValue, volume: bar.volume, volMedian },
      });
    }
    if (bar.close < orLow - buffer_atr * atrValue && volumeOk) {
      const stop = orHigh;
      return makeSignal('short', {
        entry: bar.close,
        stop,
        target: bar.close - (stop - bar.close) * rr,
        timeStopHours,
        features: { orHigh, orLow, atr: atrValue, volume: bar.volume, volMedian },
      });
    }
    return none('no_setup');
  },
});
