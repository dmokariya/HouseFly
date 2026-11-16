import { defineStrategy } from './base.js';
import { atr, bollinger, last, makeSignal, median, none, percentileRank } from './lib.js';

export const s05 = defineStrategy({
  id: 'S05',
  name: 'Volatility Squeeze Expansion',
  version: '1.0.0',
  primary: '1h',
  context: '4h',
  regimes: ['LOW_VOL', 'SIDEWAYS', 'HIGH_VOL'],
  marketTypes: ['perp', 'spot'],
  params: { bb_len: 20, bb_mult: 2.0, squeeze_pct: 20, volume_mult: 1.5, stop_atr: 1.5, rr: 3.0 },
  evaluate(ctx) {
    const {
      bb_len = 20,
      bb_mult = 2,
      squeeze_pct = 20,
      volume_mult = 1.5,
      stop_atr = 1.5,
      rr = 3,
    } = ctx.params || {};
    const candles = ctx.candles['1h'];
    if (!candles || candles.length < Math.max(150, bb_len + 120)) return none('insufficient_history');
    const closes = candles.map((candle) => candle.close);
    const bb = bollinger(closes, bb_len, bb_mult);
    const atrSeries = atr(candles, 14);
    const widths = bb.middle.map((mid, i) =>
      mid && bb.upper[i] !== null ? ((bb.upper[i] - bb.lower[i]) / mid) * 100 : null,
    );
    const i = candles.length - 1;
    const history = widths.slice(i - 100, i).filter((value) => value !== null);
    const currentWidth = widths[i];
    if (!history.length || currentWidth === null) return none('insufficient_history');
    const percentile = percentileRank(history, currentWidth);
    const atrValue = atrSeries[i];
    const prevAtr = atrSeries[i - 1];
    const bar = candles[i];
    const volMedian = median(candles.slice(i - 20, i).map((candle) => candle.volume || 0));
    if (![atrValue, prevAtr].every(Number.isFinite) || !volMedian) return none('insufficient_history');

    const volumeOk = (bar.volume || 0) > volume_mult * volMedian;
    const expanding = atrValue > prevAtr;
    if (percentile <= squeeze_pct && volumeOk && expanding && bar.close > bb.upper[i]) {
      const stop = bar.close - stop_atr * atrValue;
      return makeSignal('long', {
        entry: bar.close,
        stop,
        target: bar.close + (bar.close - stop) * rr,
        timeStopHours: 48,
        features: { squeezePercentile: percentile, bbWidth: currentWidth, atr: atrValue },
      });
    }
    if (percentile <= squeeze_pct && volumeOk && expanding && bar.close < bb.lower[i]) {
      const stop = bar.close + stop_atr * atrValue;
      return makeSignal('short', {
        entry: bar.close,
        stop,
        target: bar.close - (stop - bar.close) * rr,
        timeStopHours: 48,
        features: { squeezePercentile: percentile, bbWidth: currentWidth, atr: atrValue },
      });
    }
    return none('no_setup');
  },
});
