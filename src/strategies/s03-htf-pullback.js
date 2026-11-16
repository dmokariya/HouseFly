import { defineStrategy } from './base.js';
import { atr, ema, last, makeSignal, none, swingHigh, swingLow } from './lib.js';

export const s03 = defineStrategy({
  id: 'S03',
  name: 'HTF Pullback Continuation',
  version: '1.0.0',
  primary: '15m',
  context: '4h',
  regimes: ['BULLISH', 'BEARISH'],
  marketTypes: ['perp', 'spot'],
  params: {
    htf_fast: 50,
    htf_slow: 200,
    pullback_zone_atr: 0.5,
    stop_atr: 1.0,
    rr: 2.0,
  },
  evaluate(ctx) {
    const {
      htf_fast = 50,
      htf_slow = 200,
      pullback_zone_atr = 0.5,
      stop_atr = 1,
      rr = 2,
    } = ctx.params || {};
    const htf = ctx.candles['4h'];
    const ltf = ctx.candles['15m'];
    if (!htf || htf.length < Math.max(60, htf_slow + 10) || !ltf || ltf.length < 60) {
      return none('insufficient_history');
    }

    const htfCloses = htf.map((candle) => candle.close);
    const htfFastValue = last(ema(htfCloses, htf_fast));
    const htfSlowValue = last(ema(htfCloses, htf_slow));
    const ltfCloses = ltf.map((candle) => candle.close);
    const ema20 = last(ema(ltfCloses, 20));
    const atrValue = last(atr(ltf, 14));
    if (![htfFastValue, htfSlowValue, ema20, atrValue].every(Number.isFinite)) {
      return none('insufficient_history');
    }

    const bar = ltf[ltf.length - 1];
    const prev = ltf[ltf.length - 2];
    const recent = ltf.slice(-4);
    const touchedUp = recent.some((candle) => candle.low <= ema20 + pullback_zone_atr * atrValue);
    const touchedDown = recent.some((candle) => candle.high >= ema20 - pullback_zone_atr * atrValue);

    if (htfFastValue > htfSlowValue && touchedUp && bar.close > prev.high) {
      const stop = swingLow(ltf, 10) - stop_atr * atrValue;
      return makeSignal('long', {
        entry: bar.close,
        stop,
        target: bar.close + (bar.close - stop) * rr,
        timeStopHours: 24,
        features: { htfFast: htfFastValue, htfSlow: htfSlowValue, ema20, atr: atrValue },
      });
    }
    if (htfFastValue < htfSlowValue && touchedDown && bar.close < prev.low) {
      const stop = swingHigh(ltf, 10) + stop_atr * atrValue;
      return makeSignal('short', {
        entry: bar.close,
        stop,
        target: bar.close - (stop - bar.close) * rr,
        timeStopHours: 24,
        features: { htfFast: htfFastValue, htfSlow: htfSlowValue, ema20, atr: atrValue },
      });
    }
    return none('no_setup');
  },
});
