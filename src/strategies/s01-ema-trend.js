import { defineStrategy } from './base.js';
import { adx, atr, ema, last, makeSignal, none, swingHigh, swingLow } from './lib.js';

export const s01 = defineStrategy({
  id: 'S01',
  name: 'EMA Trend Continuation',
  version: '1.0.0',
  primary: '1h',
  context: '4h',
  regimes: ['BULLISH', 'BEARISH'],
  marketTypes: ['perp', 'spot'],
  params: {
    ema_fast: 20,
    ema_slow: 50,
    ema_trend: 200,
    adx_min: 22,
    pullback_atr: 0.5,
    stop_atr: 1.5,
    rr: 2.0,
    trail_atr: 2.0,
  },
  evaluate(ctx) {
    const candles = ctx.candles['1h'];
    if (!candles || candles.length < 220) return none('insufficient_history');
    const closes = candles.map((candle) => candle.close);
    const fast = last(ema(closes, 20));
    const slow = last(ema(closes, 50));
    const trend = last(ema(closes, 200));
    const atrValue = last(atr(candles, 14));
    const adxValue = last(adx(candles, 14));
    if (![fast, slow, trend, atrValue, adxValue].every(Number.isFinite)) {
      return none('insufficient_history');
    }
    const bar = candles[candles.length - 1];
    const upStack = fast > slow && slow > trend && bar.close > trend;
    const downStack = fast < slow && slow < trend && bar.close < trend;
    const pulledUp = bar.low <= fast + 0.5 * atrValue && bar.close > fast && bar.close > bar.open;
    const pulledDown = bar.high >= fast - 0.5 * atrValue && bar.close < fast && bar.close < bar.open;

    if (upStack && adxValue >= 22 && pulledUp) {
      const stop = swingLow(candles, 10) - 1.5 * atrValue;
      const entry = bar.close;
      return makeSignal('long', {
        entry,
        stop,
        target: entry + (entry - stop) * 2,
        timeStopHours: 48,
        features: { ema20: fast, ema50: slow, ema200: trend, adx: adxValue, atr: atrValue },
      });
    }
    if (downStack && adxValue >= 22 && pulledDown) {
      const stop = swingHigh(candles, 10) + 1.5 * atrValue;
      const entry = bar.close;
      return makeSignal('short', {
        entry,
        stop,
        target: entry - (stop - entry) * 2,
        timeStopHours: 48,
        features: { ema20: fast, ema50: slow, ema200: trend, adx: adxValue, atr: atrValue },
      });
    }
    return none('no_setup');
  },
});
