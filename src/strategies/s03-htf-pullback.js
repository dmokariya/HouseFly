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
    const htf = ctx.candles['4h'];
    const ltf = ctx.candles['15m'];
    if (!htf || htf.length < 210 || !ltf || ltf.length < 60) return none('insufficient_history');

    const htfCloses = htf.map((candle) => candle.close);
    const htfFast = last(ema(htfCloses, 50));
    const htfSlow = last(ema(htfCloses, 200));
    const ltfCloses = ltf.map((candle) => candle.close);
    const ema20 = last(ema(ltfCloses, 20));
    const atrValue = last(atr(ltf, 14));
    if (![htfFast, htfSlow, ema20, atrValue].every(Number.isFinite)) return none('insufficient_history');

    const bar = ltf[ltf.length - 1];
    const prev = ltf[ltf.length - 2];
    const recent = ltf.slice(-4);
    const touchedUp = recent.some((candle) => candle.low <= ema20 + 0.5 * atrValue);
    const touchedDown = recent.some((candle) => candle.high >= ema20 - 0.5 * atrValue);

    if (htfFast > htfSlow && touchedUp && bar.close > prev.high) {
      const stop = swingLow(ltf, 10) - atrValue;
      return makeSignal('long', {
        entry: bar.close,
        stop,
        target: bar.close + (bar.close - stop) * 2,
        timeStopHours: 24,
        features: { htfFast, htfSlow, ema20, atr: atrValue },
      });
    }
    if (htfFast < htfSlow && touchedDown && bar.close < prev.low) {
      const stop = swingHigh(ltf, 10) + atrValue;
      return makeSignal('short', {
        entry: bar.close,
        stop,
        target: bar.close - (stop - bar.close) * 2,
        timeStopHours: 24,
        features: { htfFast, htfSlow, ema20, atr: atrValue },
      });
    }
    return none('no_setup');
  },
});
