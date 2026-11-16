import { defineStrategy } from './base.js';
import {
  atr,
  candleRange,
  last,
  lowerWickRatio,
  makeSignal,
  median,
  none,
  swingHigh,
  swingLow,
  upperWickRatio,
} from './lib.js';

export const s08 = defineStrategy({
  id: 'S08',
  name: 'Liquidity Sweep Reversal',
  version: '1.0.0',
  primary: '15m',
  context: '1h',
  regimes: ['SIDEWAYS', 'HIGH_VOL'],
  marketTypes: ['perp', 'spot'],
  params: {
    swing_lookback: 20,
    sweep_atr: 0.25,
    volume_mult: 1.2,
    wick_ratio: 0.5,
    stop_atr: 0.5,
    rr: 2.0,
  },
  evaluate(ctx) {
    const {
      swing_lookback = 20,
      sweep_atr = 0.25,
      volume_mult = 1.2,
      wick_ratio = 0.5,
      stop_atr = 0.5,
      rr = 2,
    } = ctx.params || {};
    const candles = ctx.candles['15m'];
    if (!candles || candles.length < Math.max(30, swing_lookback + 10)) return none('insufficient_history');
    const bar = last(candles);
    const atrValue = last(atr(candles, 14));
    const volMedian = median(candles.slice(-21, -1).map((candle) => candle.volume || 0));
    if (!Number.isFinite(atrValue) || !volMedian) return none('insufficient_history');
    const volumeOk = (bar.volume || 0) > volume_mult * volMedian;
    const range = candleRange(bar);
    if (!range) return none('no_setup');

    const priorSwingLow = swingLow(candles, swing_lookback, 1);
    const priorSwingHigh = swingHigh(candles, swing_lookback, 1);

    if (
      bar.low < priorSwingLow - sweep_atr * atrValue &&
      bar.close > priorSwingLow &&
      volumeOk &&
      lowerWickRatio(bar) >= wick_ratio
    ) {
      const stop = bar.low - stop_atr * atrValue;
      return makeSignal('long', {
        entry: bar.close,
        stop,
        target: bar.close + (bar.close - stop) * rr,
        timeStopHours: 12,
        features: { priorSwingLow, sweepDepth: priorSwingLow - bar.low, atr: atrValue },
      });
    }
    if (
      bar.high > priorSwingHigh + sweep_atr * atrValue &&
      bar.close < priorSwingHigh &&
      volumeOk &&
      upperWickRatio(bar) >= wick_ratio
    ) {
      const stop = bar.high + stop_atr * atrValue;
      return makeSignal('short', {
        entry: bar.close,
        stop,
        target: bar.close - (stop - bar.close) * rr,
        timeStopHours: 12,
        features: { priorSwingHigh, sweepDepth: bar.high - priorSwingHigh, atr: atrValue },
      });
    }
    return none('no_setup');
  },
});
