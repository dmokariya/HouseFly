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
    const {
      ema_fast = 20,
      ema_slow = 50,
      ema_trend = 200,
      adx_min = 22,
      pullback_atr = 0.5,
      stop_atr = 1.5,
      rr = 2,
    } = ctx.params || {};
    const candles = ctx.candles['1h'];
    if (!candles || candles.length < Math.max(220, ema_trend + 20)) return none('insufficient_history');
    const closes = candles.map((candle) => candle.close);
    const fast = last(ema(closes, ema_fast));
    const slow = last(ema(closes, ema_slow));
    const trend = last(ema(closes, ema_trend));
    const atrValue = last(atr(candles, 14));
    const adxValue = last(adx(candles, 14));
    if (![fast, slow, trend, atrValue, adxValue].every(Number.isFinite)) {
      return none('insufficient_history');
    }
    const bar = candles[candles.length - 1];
    const upStack = fast > slow && slow > trend && bar.close > trend;
    const downStack = fast < slow && slow < trend && bar.close < trend;
    const pulledUp = bar.low <= fast + pullback_atr * atrValue && bar.close > fast && bar.close > bar.open;
    const pulledDown = bar.high >= fast - pullback_atr * atrValue && bar.close < fast && bar.close < bar.open;

    if (upStack && adxValue >= adx_min && pulledUp) {
      const stop = swingLow(candles, 10) - stop_atr * atrValue;
      const entry = bar.close;
      return makeSignal('long', {
        entry,
        stop,
        target: entry + (entry - stop) * rr,
        timeStopHours: 48,
        features: { emaFast: fast, emaSlow: slow, emaTrend: trend, adx: adxValue, atr: atrValue },
      });
    }
    if (downStack && adxValue >= adx_min && pulledDown) {
      const stop = swingHigh(candles, 10) + stop_atr * atrValue;
      const entry = bar.close;
      return makeSignal('short', {
        entry,
        stop,
        target: entry - (stop - entry) * rr,
        timeStopHours: 48,
        features: { emaFast: fast, emaSlow: slow, emaTrend: trend, adx: adxValue, atr: atrValue },
      });
    }
    return none('no_setup');
  },
});
