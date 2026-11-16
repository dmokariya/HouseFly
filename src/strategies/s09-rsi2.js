import { defineStrategy } from './base.js';
import { adx, atr, ema, last, makeSignal, none, rsi } from './lib.js';

export const s09 = defineStrategy({
  id: 'S09',
  name: 'RSI-2 Mean Reversion',
  version: '1.0.0',
  primary: '15m',
  context: '1h',
  regimes: ['SIDEWAYS', 'BULLISH', 'BEARISH'],
  marketTypes: ['perp', 'spot'],
  params: { rsi_len: 2, rsi_low: 10, rsi_high: 90, stop_atr: 2.0, target: 'ema20' },
  evaluate(ctx) {
    const { rsi_len = 2, rsi_low = 10, rsi_high = 90, stop_atr = 2 } = ctx.params || {};
    const candles = ctx.candles['15m'];
    if (!candles || candles.length < 220) return none('insufficient_history');
    const closes = candles.map((candle) => candle.close);
    const rsiSeries = rsi(closes, rsi_len);
    const rsiValue = last(rsiSeries);
    const ema20 = last(ema(closes, 20));
    const ema200 = last(ema(closes, 200));
    const atrValue = last(atr(candles, 14));
    const adxValue = last(adx(candles, 14));
    if (![rsiValue, ema20, ema200, atrValue, adxValue].every(Number.isFinite)) {
      return none('insufficient_history');
    }
    const bar = candles[candles.length - 1];
    const longContext = bar.close > ema200 || adxValue < 20;
    const shortContext = bar.close < ema200 || adxValue < 20;

    if (rsiValue < rsi_low && longContext) {
      const stop = bar.close - stop_atr * atrValue;
      const oneR = bar.close + (bar.close - stop);
      const target = ema20 > bar.close ? Math.min(ema20, oneR) : oneR;
      return makeSignal('long', {
        entry: bar.close,
        stop,
        target,
        timeStopHours: 24,
        features: { rsi2: rsiValue, ema20, ema200, adx: adxValue, atr: atrValue },
      });
    }
    if (rsiValue > rsi_high && shortContext) {
      const stop = bar.close + stop_atr * atrValue;
      const oneR = bar.close - (stop - bar.close);
      const target = ema20 < bar.close ? Math.max(ema20, oneR) : oneR;
      return makeSignal('short', {
        entry: bar.close,
        stop,
        target,
        timeStopHours: 24,
        features: { rsi2: rsiValue, ema20, ema200, adx: adxValue, atr: atrValue },
      });
    }
    return none('no_setup');
  },
});
